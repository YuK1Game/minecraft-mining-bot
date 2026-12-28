'use strict'

// The dry traveller can end on an isolated ice floe. Enter the water
// from a received level bank, then swim only as far as the next checked
// patch of open surface. The normal exit takes over near a forward bank.
const { air, cell, center, dir, distance, flat } = require('../dragon-stronghold-navigation')
const { observedScope } = require('../../movement/server-position-verifier')
const { surface, ledges } = require('../../movement/water-ledges')
const { shoreStand } = require('../shore-stand')
const { receipt } = require('./stand-receipt')
const { createBuildWalk } = require('../player-build-walk')

const ICE = /^minecraft:(?:ice|packed_ice|blue_ice)$/
const BANK = /^minecraft:(?:sand|red_sand|grass_block|dirt|stone|sandstone|cobblestone)$/
const LEG = 7
const notices = new WeakMap()
const blockedEntries = new WeakMap()
function skipped (ctx, reason) {
  const last = notices.get(ctx.shared), now = Date.now()
  if (!ctx.cancelled() && (last?.reason !== reason || now - last.at > 30000)) {
    notices.set(ctx.shared, { reason, at: now })
    ctx.log?.('要塞遠征: 水面の前進を見送ります（' + reason + '）。')
  }
  return false
}
const point = (p, dx, dz, n) => ({ x: p.x + dx * n, y: p.y, z: p.z + dz * n })
const delay = (ctx, ms) => ctx.sleep ? ctx.sleep(ms) : new Promise(resolve => setTimeout(resolve, ms))

function eligible (ctx, goal, scope, to) {
  const s = ctx.memory?.stronghold
  if (!s?.kitReady || !require('./stronghold-seed').travelGoal(s, goal) || !to ||
      !scope || !ctx.shared?.dragonSurfaceTrip || ctx.cancelled() || ctx.runtime.combatOwns?.() ||
      ctx.operations.quarry.travelStatus().busy ||
      !ctx.operations.movement?.preview || !ctx.operations.movement.start || !ctx.runtime.motion ||
      observedScope(ctx.runtime.mineState?.()) !== scope) return false
  const raw = ctx.runtime.raw(), at = ctx.getFeet(), enemies = ctx.runtime.hostiles?.()
  const breath = raw?.breath
  return raw?.dimension === 'overworld' && raw.health >= 16 && breath?.maximum > 0 && breath.current >= breath.maximum * 0.9 &&
    ctx.operations.food?.snapshot?.()?.hunger >= 14 && at && Array.isArray(enemies) &&
    enemies.every(e => e.alive === false || e.position && e.positionKnown !== false &&
      distance(at, e.position) > 12 && distance(to, e.position) > 12)
}

function clearWater (get, x, top, z) {
  const w = get(x, top, z), depth = w?.properties?.liquid_depth
  return w?.known === true && w.name === 'minecraft:water' && !w.extra?.length && !w.protected && !w.protectionSource &&
    (depth?.value ?? depth) === 0 && [1, 2, 3].every(h => air(get(x, top + h, z)))
}

function body (get, p, top, bank) {
  if (!p || ![p.x, p.y, p.z].every(Number.isFinite) || p.y < top - 0.48 || p.y > top + 1.75) return false
  for (const dx of [-0.2999, 0.2999]) for (const dz of [-0.2999, 0.2999]) {
    const x = Math.floor(p.x + dx), z = Math.floor(p.z + dz)
    if (bank && x === bank.x && z === bank.z && p.y >= top + 0.98 && shoreStand(get, center(bank))) continue
    if (!clearWater(get, x, top, z)) return false
  }
  return true
}

function line (get, a, b, top, bank = null) {
  const steps = Math.ceil(flat(a, b) * 4)
  for (let i = 0; i <= steps; i++) {
    if (!body(get, { x: a.x + (b.x - a.x) * i / steps, y: top + 1, z: a.z + (b.z - a.z) * i / steps }, top, bank)) return false
  }
  return true
}

// First try reachable stands. A solid ice ridge may need the ordinary
// dig-and-walk approach to a low shelf. Never use an unreceived landing.
function launch (ctx, goal) {
  const feet = ctx.getFeet(), get = ctx.getBlock
  const here = cell(feet), left = flat(goal, feet)
  if (left <= 20) return null
  const directions = dir.filter(([dx, dz]) => (goal.x - feet.x) * dx + (goal.z - feet.z) * dz >= 0.35 * left)
  const blocked = blockedEntries.get(ctx.shared)
  let best = null
  function offer (start, reachable = false) {
    const at = center(start), cost = distance(at, feet)
    if (cost > 16) return
    const base = get(start.x, start.y - 1, start.z)
    if (base?.known !== true || base.boundingBox !== 'block' || base.extra?.length ||
        base.protected || base.protectionSource) return
    // A dry beach needs a proven walk and a supported floor. Only the
    // existing ice route may search detached shelves or clear a wall.
    if (!ICE.test(base.name) && !(reachable && BANK.test(base.name) && shoreStand(get, at))) return
    const key = [start.x, start.y, start.z].join(',')
    if (blocked?.get(key) > (ctx.now ?? Date.now)()) return
    const cut = !shoreStand(get, at)
    if (cut && (cost > 10 || ![0, 1].every(dy => {
      const b = get(start.x, start.y + dy, start.z)
      return air(b) || b?.known === true && !b.extra?.length && !b.protected && !b.protectionSource &&
        b.natural !== false && Number.isSafeInteger(b.runtimeId) && /^minecraft:(?:snow|packed_ice)$/.test(b.name)
    }))) return
    for (const [dx, dz] of directions) {
      const target = point(at, dx, dz, LEG)
      const score = cost + (cut ? 2 : 0) + 0.5 * (flat(goal, target) - left)
      if (best && score >= best.score) continue
      // A covered launch cell is only a walk proposal. Its clearance,
      // support and the complete line are checked again after the walk.
      const first = cut ? point(at, dx, dz, 1) : at
      if (line(get, first, target, start.y - 1, cut ? null : start)) best = { start, target, score, cut, key }
    }
  }
  for (const p of ctx.cells?.()?.values() ?? []) offer(p, true)
  if (best) return best
  for (let x = here.x - 12; x <= here.x + 12; x++) for (let z = here.z - 12; z <= here.z + 12; z++) {
    for (let y = here.y - 8; y <= here.y + 2; y++) offer({ x, y, z })
  }
  return best
}

async function leg (ctx, goal, scope, target, top, bank = null) {
  const get = ctx.getBlock, at = ctx.getFeet()
  if (!eligible(ctx, goal, scope, target) || !line(get, at, target, top, bank)) return false
  const active = () => eligible(ctx, goal, scope, target)
  const opts = { allowWater: true, waterExit: !bank, exactGoal: true, maxDistance: 10, maxTicks: 180, sprint: false,
    verifyWaterFrame: frame => !!active() && !frame.predictedState?.isInLava && body(get, frame.predictedState?.position, top, bank) }
  const movement = ctx.operations.movement
  try {
    const preview = movement.preview(target, opts)
    if (!preview?.ready || !preview.waypoints?.length || !preview.waypoints.every(w =>
      w.medium === 'water' && w.action === 'swim' && body(get, w.position, top, bank))) return skipped(ctx, String(preview?.reason ?? '水面までの経路を確認できません').slice(0, 100))
    if (!active() || !line(get, ctx.getFeet(), target, top, bank)) return false
    await movement.start(target, opts)
    await delay(ctx, 180)
    for (let n = 0; n < 100 && !ctx.cancelled() && ['moving', 'settling'].includes(ctx.runtime.motion()?.phase); n++) await delay(ctx, 100)
  } catch (error) {
    if (!ctx.cancelled()) ctx.log?.('要塞遠征: 水面の移動を中断しました（' + String(error?.message ?? error).slice(0, 72) + '）')
    return false
  }
  if (!active() || ['moving', 'settling'].includes(ctx.runtime.motion()?.phase)) return false
  const after = await swimReceipt(ctx, scope, 'stronghold_swim')
  if (!after) return skipped(ctx, '遊泳後の位置未確認')
  if (after.valid() && active() && flat(after.feet, goal) + 1.6 < flat(at, goal) && surface(get, after.feet) === top) return true
  return skipped(ctx, '遊泳後の進みが不足しています。' + String(ctx.runtime.motion()?.reason ?? '').slice(0, 88))
}

// A swimmer may never be still long enough for the ordinary stand
// check. Accept only a recent server movement packet in this body of
// water. The current working position alone never proves progress.
function receivedSwim (ctx, scope) {
  const raw = ctx.runtime.raw(), stamp = raw?.positionUpdatedAt, eye = raw?.position
  if (!eye || !['server_post_move', 'move_player', 'correct_player_move_prediction'].includes(raw.positionSource)) return null
  const at = typeof stamp === 'number' ? stamp : Date.parse(stamp)
  const feet = { x: eye.x, y: eye.y - 1.62, z: eye.z }
  if (![feet.x,feet.y,feet.z,at].every(Number.isFinite)) return null
  const valid = () => {
    const age = Date.now() - at, here = ctx.getFeet()
    return !ctx.cancelled() && age >= 0 && age <= 1500 && observedScope(ctx.runtime.mineState()) === scope &&
      ctx.runtime.raw().positionUpdatedAt === stamp && here && flat(here, feet) <= 0.25 &&
      Math.abs(here.y-feet.y) <= 0.45 && surface(ctx.getBlock, feet) != null &&
      surface(ctx.getBlock, feet) === surface(ctx.getBlock, here)
  }
  return valid() ? { feet, valid } : null
}

async function swimReceipt (ctx, scope, operationId) {
  // A correction can invalidate a probe while the body is bobbing.
  // Request a new observation from the new pose in the same life.
  for (let n = 0; n < 3 && !ctx.cancelled() && observedScope(ctx.runtime.mineState()) === scope; n++) {
    const received = receivedSwim(ctx, scope)
    if (received) return received
    const bound = await receipt(ctx, scope, { radius: 0.75, operationId })
    if (bound?.valid()) return bound
    if (n < 2) await delay(ctx, 100)
  }
  return receivedSwim(ctx, scope)
}

// A tiny isolated ledge can have a wall directly behind it. If required
// for alignment, clear only packed ice over a received, retained ice floor.
async function prepareBackstep (ctx, goal, scope, behind) {
  const get = ctx.getBlock, p = cell(behind)
  if (shoreStand(get, behind)) return true
  const below = get(p.x, p.y - 1, p.z)
  const cuttable = b => b?.known === true && b.name === 'minecraft:packed_ice' && b.natural !== false &&
    !b.extra?.length && !b.protected && !b.protectionSource && Number.isInteger(b.runtimeId)
  if (!ctx.hands.canMine || !ctx.hands.mine || below?.known !== true || !ICE.test(below.name) ||
      below.boundingBox !== 'block' || below.extra?.length || below.protected || below.protectionSource) return false
  const cuts = [1, 0].map(h => ({ ...p, y: p.y + h }))
  const read = q => get(q.x, q.y, q.z)
  if (!cuts.every(q => air(read(q)) || cuttable(read(q)))) return skipped(ctx, '岸の背後に掘れる氷以外のブロックがあります')
  for (const q of cuts) {
    const b = read(q)
    if (air(b)) continue
    if (!cuttable(b) || !eligible(ctx, goal, scope, behind)) return false
    // Ordinary player mining takes a cell. An expectedName without a
    // dedicated preparation kind would be parsed as a plant clearance.
    const target = { x: q.x, y: q.y, z: q.z }
    if (!ctx.hands.canMine(target)) await ctx.hands.pick?.(q)
    if (!eligible(ctx, goal, scope, behind) || !cuttable(read(q)) || read(q).runtimeId !== b.runtimeId) return false
    if (!ctx.hands.canMine(target) || !await ctx.hands.mine(target) || !air(read(q))) {
      return skipped(ctx, '岸の背後を開けられません。' + String(ctx.hands.reason?.(target) ?? ctx.hands.why?.() ?? '').slice(0, 74))
    }
  }
  return shoreStand(get, behind)
}

async function enterWater (ctx, goal, scope, { beside = false } = {}) {
  if (!eligible(ctx, goal, scope, ctx.getFeet()) || !ctx.hands?.walk) return false
  const path = launch(ctx, goal)
  if (!path || !eligible(ctx, goal, scope, path.target)) return false
  const { start, target } = path, stand = center(start)
  if (beside) {
    const cells = ctx.cells?.()
    if (!cells?.size || distance(ctx.getFeet(), stand) > (cells.size <= 24 ? 12 : 2) ||
        [...cells.values()].some(p => flat(center(p), goal) < flat(stand, goal) - 5)) return false
    // A small floe can have an impassable wall behind the only landing.
    // Recheck the real origin before walking to a different launch cell.
    if (distance(ctx.getFeet(), stand) > 2 &&
        !(await receipt(ctx, scope, { radius: 0.14, operationId: 'stronghold_floe' }))?.valid()) return false
  }
  const there = () => ctx.getFeet() && distance(ctx.getFeet(), stand) < 0.23
  // Against a wall the grid's short centring pulse can fail on ice.
  // Approach along the departure line from one dry cell farther back.
  if (there() && flat(ctx.getFeet(), stand) > 0.18) {
    const behind = point(stand, Math.sign(stand.x - target.x), Math.sign(stand.z - target.z), 1)
    if (!(await receipt(ctx, scope, { radius: 0.14, operationId: 'stronghold_bank' }))?.valid()) return skipped(ctx, '岸の縁の位置が未確認です')
    if (eligible(ctx, goal, scope, target) && await prepareBackstep(ctx, goal, scope, behind) &&
        eligible(ctx, goal, scope, target) && there()) {
      try { await ctx.hands.walk(behind) } catch { return false }
      if (!eligible(ctx, goal, scope, target)) return false
    } else return false
  }
  if (!there()) {
    if (!path.cut) { try { await ctx.hands.walk(stand) } catch { return false } }
    if (!there() && ctx.hands.block && eligible(ctx, goal, scope, target)) {
      const build = createBuildWalk({ hands: ctx.hands, getHouse: () => ctx.shared.playerHouse, log: ctx.log })
      await build(start, { done: p => p.x === start.x && p.y === start.y && p.z === start.z, aborted: () => !eligible(ctx, goal, scope, target),
        limits: { blocks: 0, allowShaft: false, pad: 5, rise: 4, maxNodes: 5000 } })
    }
  }
  if (!there() || !shoreStand(ctx.getBlock, stand) || !eligible(ctx, goal, scope, target)) {
    if (!there() && eligible(ctx, goal, scope, target)) {
      const failed = blockedEntries.get(ctx.shared) ?? new Map()
      failed.set(path.key, (ctx.now ?? Date.now)() + 60000)
      if (failed.size > 24) failed.delete(failed.keys().next().value)
      blockedEntries.set(ctx.shared, failed)
    }
    return skipped(ctx, `岸の出発地点 ${start.x},${start.y},${start.z} に立てません`)
  }
  const confirmed = await receipt(ctx, scope, { radius: 0.14, operationId: 'stronghold_water_entry' })
  if (!confirmed || !confirmed.valid() || !there()) return skipped(ctx, '岸での現在位置未確認')
  const moved = await leg(ctx, goal, scope, target, start.y - 1, start)
  if (moved) ctx.log?.(`要塞遠征: 岸 (${start.x}, ${start.y}, ${start.z}) から水面に出たことを確認しました。`)
  return moved
}

async function swimStep (ctx, goal, scope) {
  const feet = ctx.getFeet()
  if (!feet || !goal || !ctx.getBlock || !(flat(feet, goal) > 20)) return false
  const top = surface(ctx.getBlock, feet)
  if (top == null) return false
  if (!eligible(ctx, goal, scope, feet)) return skipped(ctx, '体力、空気、周囲の敵か操作の状態を確認します')
  if (!body(ctx.getBlock, feet, top)) return skipped(ctx, `水面の足元か頭上を確認できません（足元${feet.y.toFixed(2)}、水面${top + 1}）`)
  const left = flat(goal, feet)
  if (ledges(ctx.getBlock, feet).some(p => flat(p, goal) < left - 1 && shoreStand(ctx.getBlock, p))) return false
  const azimuth = Math.atan2(goal.z - feet.z, goal.x - feet.x)
  for (const turn of [0, 30, -30, 55, -55]) {
    const a = azimuth + turn * Math.PI / 180
    const target = { x: Math.floor(feet.x + LEG * Math.cos(a)) + 0.5, y: top, z: Math.floor(feet.z + LEG * Math.sin(a)) + 0.5 }
    if (!line(ctx.getBlock, feet, target, top)) continue
    const proof = await swimReceipt(ctx, scope, 'stronghold_swim_start')
    if (!proof?.valid()) return skipped(ctx, '遊泳前の位置未確認')
    return leg(ctx, goal, scope, target, top)
  }
  return skipped(ctx, '先の水面に連続した空きがありません')
}

// Never turn an unconfirmed input into progress. Before handing back to
// the usual nearest-bank exit, give a bobbing body or a server correction
// two more fresh surveys of this same stretch.
async function resumeWater (ctx, goal, scope) {
  const at = ctx.getFeet()
  if (!at || !ctx.getBlock || !eligible(ctx, goal, scope, at) || flat(at, goal) <= 20) return false
  if (surface(ctx.getBlock, at) == null) {
    const base = cell(at)
    const floor = ctx.getBlock(base.x, base.y - 1, base.z)
    if (!ICE.test(floor?.name) && !(BANK.test(floor?.name) && shoreStand(ctx.getBlock, at))) return false
    if (await enterWater(ctx, goal, scope, { beside: true })) return true
    if (ctx.cancelled() || surface(ctx.getBlock, ctx.getFeet()) == null) return false
  }
  for (let pass = 0; pass < 3; pass++) {
    const p = ctx.getFeet()
    if (!p || !eligible(ctx, goal, scope, p) || surface(ctx.getBlock, p) == null ||
        ledges(ctx.getBlock, p).some(q => flat(q, goal) < flat(p, goal) - 1 && shoreStand(ctx.getBlock, q))) return false
    if (await swimStep(ctx, goal, scope)) return true
    if (pass < 2) await delay(ctx, 300)
  }
  return false
}

module.exports = { launch, enterWater, swimStep, resumeWater }
