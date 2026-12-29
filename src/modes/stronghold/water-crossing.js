'use strict'

const { air, center, dir, distance, flat } = require('../dragon-stronghold-navigation')
const { observedScope } = require('../../movement/server-position-verifier')
const { terrainHazard } = require('../../common/terrain-hazards')
const { supportIssue } = require('../../quarry/storage/storage-site-terrain')
const { waterguardKeep } = require('../house/waterguard-carry')
const { PUT_FIRST } = require('../player-scaffold-ports')
const { receipt } = require('./stand-receipt')

const RESERVE = 64, LIMIT = 64
const WATER = /^minecraft:(?:flowing_)?water$/
const ICE = /^minecraft:(?:packed_ice|blue_ice|ice)$/
const safe = b => b?.known === true && !b.protected && !b.protectionSource &&
  !terrainHazard(b, { dripstone: true, cobweb: true }) && !b.extra?.length
const headroom = (get, { x, y, z }) => [0, 1].every(dy => {
  const b = get(x, y + dy, z)
  return safe(b) && air(b)
})
function bank (get, p) {
  const b = get(p.x, p.y - 1, p.z)
  return safe(b) && headroom(get, p) && b.boundingBox === 'block' &&
    (ICE.test(b.name) || !supportIssue(at => get(at.x, at.y, at.z), p))
}

// Ice shelves can rise two blocks above the water. Only walk across
// received air over water, retaining the same height between the banks.
function overWater (get, { x, y, z }) {
  for (let depth = 1; depth <= 3; depth++) {
    const b = get(x, y - depth, z)
    if (!safe(b)) return false
    if (WATER.test(b.name)) return true
    if (!air(b)) return false
  }
  return false
}

function gap (get, p) {
  if (!headroom(get, p) || !overWater(get, p)) return false
  const y = p.y - 1
  const below = get(p.x, y - 1, p.z)
  if (!safe(below)) return false
  return dir.every(([dx, dz]) => [y, y + 1, y + 2].every(level => {
    const near = get(p.x + dx, level, p.z + dz)
    return near?.known === true && !terrainHazard(near, { dripstone: true, cobweb: true }) &&
      !(near.extra ?? []).some(layer => terrainHazard(layer))
  }))
}

function stock (ctx) {
  const bag = ctx.runtime.inventory()
  if (ctx.shared.inventoryUncertain || bag?.known !== true || bag.uncertain) return null
  const fill = new Map()
  let total = 0
  for (const row of bag.items ?? []) {
    if (row?.known === false) return null
    if (!PUT_FIRST.includes(row?.name) || !(row.count > 0 && row.slot >= 0 && row.slot < 36)) continue
    fill.set(row.name, (fill.get(row.name) ?? 0) + row.count)
    total += row.count
  }
  const keep = waterguardKeep(ctx.memory?.early?.waterguard)
  // The scaffold uses the first carried material, so it can spend dirt
  // before a reserved cobblestone stack but cannot skip over a reservation.
  let available = 0, first = null
  for (const name of PUT_FIRST) {
    if (!fill.has(name)) continue
    if (keep[name.slice(10)]) break
    first ??= name
    available += fill.get(name)
  }
  return { fill, total, first, available }
}

function crossing (ctx, goal) {
  const get = ctx.getBlock, feet = ctx.getFeet(), carried = stock(ctx)
  if (!feet || !carried || !ctx.cells || !ctx.hands?.fill) return null
  const budget = Math.min(LIMIT, carried.available, carried.total - RESERVE, ctx.hands.fill() - RESERVE)
  if (!(budget >= 1)) return null
  const left = flat(feet, goal)
  const directions = dir.filter(([dx, dz]) => ((goal.x - feet.x) * dx + (goal.z - feet.z) * dz) > 0.3 * left)
  let best = null
  for (const start of ctx.cells()?.values() ?? []) {
    const approach = distance(feet, center(start))
    if (approach > 22 || Math.abs(start.y - feet.y) > 5) continue
    for (const [dx, dz] of directions) {
      const step = i => ({ x: start.x + i * dx, y: start.y, z: start.z + i * dz })
      if (!overWater(get, step(1)) || !bank(get, start)) continue
      let n = 0
      while (n < budget && gap(get, step(n + 1))) n++
      if (!n) continue
      const edge = step(n + 1)
      const end = [0, 1, -1].map(dy => ({ ...edge, y: edge.y + dy })).find(p => bank(get, p))
      if (!end) continue
      const gain = left - flat(center(end), goal)
      // The walk up to the water is not a reason to fill a one-cell
      // inlet on the same bank. The crossing itself must gain ground.
      if (gain < 6 || flat(center(start), goal) - flat(center(end), goal) < 6) continue
      const cost = approach + n + 1 - gain * 0.75
      if (!best || cost < best.cost) best = { start, end, count: n, cost, step }
    }
  }
  return best
}

function refusal (ctx, scope, covered = null) {
  if (ctx.cancelled() || ctx.shared.dragonSurfaceTrip !== true) return '移動の担当が変わりました'
  if (ctx.shared.inventoryUncertain) return '持ち物を再確認します'
  if (ctx.runtime.combatOwns?.() || ctx.operations.quarry.travelStatus().busy) return '戦闘または移動が継続中です'
  const raw = ctx.runtime.raw(), feet = ctx.getFeet(), enemies = ctx.runtime.hostiles?.()
  if (raw?.phase !== 'spawned' || raw.dimension !== 'overworld' || raw.dead || raw.spawnPending ||
      !scope || observedScope(ctx.runtime.mineState()) !== scope || !feet) return '現在の位置と接続を確認できません'
  if (!(raw.health >= 14 && ctx.operations.food?.snapshot?.()?.hunger >= 14)) return '体力か満腹度が不足しています'
  if (!Array.isArray(enemies) || !enemies.every(e => e.alive === false || e.positionKnown !== false && e.position && (distance(feet, e.position) > 12 || covered?.(feet, e) === true))) return '近くの敵を警戒しています'
  return null
}

const clear = (ctx, scope) => refusal(ctx, scope) === null

async function crossWater (ctx, goal, scope) {
  if (!ctx.hands?.bridge || !ctx.hands.walk) return false
  const skip = reason => {
    if (ctx.shared.lastShoreReason !== reason && !ctx.cancelled()) {
      ctx.shared.lastShoreReason = reason
      ctx.log?.('要塞遠征: 水辺の足場を見送ります。' + reason)
    }
    return false
  }
  const reason = refusal(ctx, scope)
  if (reason) return skip(reason)
  const path = crossing(ctx, goal)
  if (!path) return skip(`現在地から対岸まで連続して置ける経路がありません（使用可能な資材${stock(ctx)?.available ?? '?'}個）。`)
  delete ctx.shared.lastShoreReason
  const { start, count, step, end } = path
  const aligned = p => ctx.getFeet() && distance(ctx.getFeet(), center(p)) <= 0.26 && bank(ctx.getBlock, p)
  async function stand (p) {
    if (!clear(ctx, scope) || !bank(ctx.getBlock, p)) return false
    if (distance(ctx.getFeet(), center(p)) > 15 && ctx.hands.approach) {
      try { await ctx.hands.approach(center(p), 9) } catch { return false }
      if (!clear(ctx, scope) || !bank(ctx.getBlock, p)) return false
    }
    if (!aligned(p)) { try { await ctx.hands.walk(center(p)) } catch { return false } }
    if (!aligned(p) || !clear(ctx, scope)) return false
    const proof = await receipt(ctx, scope, { radius: 0.16, operationId: 'stronghold_crossing' })
    return !!proof && proof.valid() && aligned(p) && clear(ctx, scope)
  }

  ctx.log?.(`要塞遠征: 両岸と水面を確認しました。(${start.x}, ${start.y}, ${start.z}) から (${end.x}, ${end.y}, ${end.z}) へ足場を最大${count}個使って渡ります。`)
  let built = 0
  for (let i = 0; i < count; i++) {
    const from = step(i), to = step(i + 1), position = { ...to, y: to.y - 1 }
    if (!await stand(from) || !bank(ctx.getBlock, end) || !gap(ctx.getBlock, to)) break
    const before = stock(ctx)
    if (!before || before.available < count - i || before.total < RESERVE + count - i) break
    try { await ctx.hands.bridge(position, from) } catch { break }
    // A block packet can precede the slot debit. Both are mandatory,
    // and a changed session cannot confirm the previous session's action.
    let received = false
    for (let wait = 0; wait < 15 && clear(ctx, scope); wait++) {
      const placed = ctx.getBlock(position.x, position.y, position.z), after = stock(ctx)
      if (after && placed?.name === before.first && bank(ctx.getBlock, to) &&
          before.total === after.total + 1 && before.fill.get(placed.name) === (after.fill.get(placed.name) ?? 0) + 1) {
        received = true
        break
      }
      await (ctx.sleep ? ctx.sleep(100) : new Promise(resolve => setTimeout(resolve, 100)))
    }
    if (!received) break
    built++
  }
  if (built === count && await stand(step(count)) && await stand(end)) {
    ctx.log?.(`要塞遠征: 足場${built}個の設置と消費、対岸での位置を確認しました。`)
    return true
  }
  ctx.log?.(`要塞遠征: 水辺の足場は${built}/${count}個を確認。対岸への到着は未確認です（${String(ctx.hands.why?.() ?? '位置・足場・周囲を再確認').slice(0, 72)}）。`)
  return false
}

module.exports = { crossing, crossWater, refusal }
