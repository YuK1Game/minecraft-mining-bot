'use strict'

// A 2x2 spiral descends one block per step. Each column is visited once
// every four levels, leaving one full tread and three cells of headroom.
const { air, center, distance, flat, frames, read, miningTarget } = require('../dragon-stronghold-navigation')
const { observedScope } = require('../../movement/server-position-verifier')
const { ordinaryStone, unsafeSulfur } = require('../../common/stronghold-rock')
const { terrainHazard } = require('../../common/terrain-hazards')
const { receipt } = require('./stand-receipt')
const { createStoragePorts } = require('../player-storage-ports')
const OFFSETS = [[0, 0], [1, 0], [1, 1], [0, 1]]
const SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]]
const ROCK = /^minecraft:(?:stone|andesite|diorite|granite|tuff|deepslate|cobblestone|cobbled_deepslate)$/
const SOIL = /^minecraft:(?:dirt|grass_block|mycelium|podzol|coarse_dirt|rooted_dirt)$/
const HARD = /^minecraft:(?:packed_ice|calcite|(?:deepslate_)?(?:coal|iron|copper|lapis|gold)_ore)$/
const BRICK = /^minecraft:(?:stonebrick|stone_bricks|cracked_stone_bricks|mossy_stone_bricks)$/
const allowed = b => b?.known === true && !b.protected && !b.protectionSource && !b.extra?.length &&
  !unsafeSulfur(b.name) && !terrainHazard(b, { dripstone: true, cobweb: true }) && !/water|gravel|sand$|concrete_powder|anvil/.test(b.name)
// A zero-height snow layer can support a start only via the full block
// underneath. Layers in the next column are mined before their support.
const { clearableLayer: layer } = require('../../movement/snow-stance')
const solidSnow = b => b?.name === 'minecraft:snow' && Number.isSafeInteger(b.runtimeId)
const cuttable = b => layer(b) || allowed(b) && b.boundingBox === 'block' && b.natural !== false &&
  (SOIL.test(b.name) || ROCK.test(b.name) || HARD.test(b.name) || solidSnow(b) || ordinaryStone(b))
const floor = b => allowed(b) && b.boundingBox === 'block' && (cuttable(b) || BRICK.test(b.name))
const key = p => [p.x, p.y, p.z].join(',')
const opened = (get, p) => [0, 1, 2].every(h => {
  const b = get(p.x, p.y + h, p.z)
  return air(b) || h === 0 && layer(b) && b.properties.height === 0
})
const under = (get, p) => get(p.x, p.y - 1, p.z)
const ring = (get, portal) => frames(portal).every(f => {
  const b = read(get, f)
  return b?.known === true && b.name === 'minecraft:end_portal_frame'
})

function stairPoint (plan, y) {
  const [dx, dz] = OFFSETS[((plan.phase + plan.turn * y) % 4 + 4) % 4]
  return { x: plan.x + dx, y, z: plan.z + dz }
}

function inspect (get, p, wall = false) {
  if (!floor(under(get, p))) return null
  if (wall && !allowed(get(p.x, p.y + 3, p.z))) return null
  const cuts = []
  let exposure = 0
  for (const h of [2, 1, 0]) {
    const q = { ...p, y: p.y + h }, b = read(get, q)
    if (!air(b)) {
      if (!(wall ? floor(b) : cuttable(b))) return null
      cuts.push(q)
    }
    for (const [dx, dz] of SIDES) {
      const next = get(p.x + dx, q.y, p.z + dz)
      if (!allowed(next)) return null
      if (air(next)) exposure++
    }
  }
  return { cuts, exposure }
}

// The room is hollow under the roof. Route the last steps along its
// outside wall, then through it onto the observed floor. No column can
// be reused, even if mining it again would make a shorter path.
function sideRoute (get, plan, portal) {
  const base = stairPoint(plan, plan.bottom)
  const footprint = p => p.x + ',' + p.z
  const excluded = new Set(OFFSETS.map(([x, z]) => [plan.x + x, plan.z + z].join(',')))
  const target = portal.y - 2
  if (base.y - target !== 7 || !ring(get, portal)) return null
  const checked = new Map()
  let paths = [{ route: [base], cost: 0 }]
  for (let y = base.y - 1; y >= target; y--) {
    const choices = new Map()
    for (const { route, cost } of paths) for (const [dx, dz] of SIDES) {
      const from = route.at(-1)
      const next = { x: from.x + dx, z: from.z + dz, y }
      const id = footprint(next), d = flat(next, portal)
      if (excluded.has(id) || route.some(q => footprint(q) === id) || d < 3 || d > 12) continue
      if (!checked.has(key(next))) checked.set(key(next), inspect(get, next, true))
      const step = checked.get(key(next))
      if (!step || y === target && (step.cuts.length || d > 6 || !BRICK.test(under(get, next)?.name))) continue
      const score = cost + step.cuts.length + (y !== target ? step.exposure / 8 : d / 4)
      const list = choices.get(id) ?? []
      list.push({ route: [...route, next], cost: score })
      choices.set(id, list)
    }
    paths = [...choices.values()].flatMap(list => list.sort((a, b) => a.cost - b.cost).slice(0, 3))
  }
  return paths.sort((a, b) => a.cost - b.cost)[0]?.route ?? null
}

async function surveyStair (ctx, portal) {
  const scope = observedScope(ctx.runtime.mineState?.()), feet = ctx.getFeet()
  if (!scope || !ring(ctx.getBlock, portal) || !feet || ctx.cancelled()) return null
  const cache = new Map(), examined = new Map()
  const get = (x, y, z) => {
    const id = x + ',' + y + ',' + z
    if (!cache.has(id)) cache.set(id, ctx.getBlock(x, y, z))
    return cache.get(id)
  }
  const checked = p => {
    const id = key(p)
    if (!examined.has(id)) examined.set(id, inspect(get, p))
    return examined.get(id)
  }
  const candidates = []
  let slice = performance.now()
  const bottom = portal.y + 5
  for (let dx = -8; dx <= 3; dx++) for (let dz = -4; dz <= 3; dz++) {
    const x = portal.x + dx, z = portal.z + dz
    if (!BRICK.test(get(x, bottom - 1, z)?.name)) continue
    for (const turn of [1, -1]) for (let phase = 0; phase < 4; phase++) {
      if (performance.now() - slice > 6) {
        await new Promise(resolve => setImmediate(resolve))
        if (ctx.cancelled() || observedScope(ctx.runtime.mineState()) !== scope) return null
        slice = performance.now()
      }
      const plan = { x, z, phase, turn, bottom, portal: key(portal) }
      const base = stairPoint(plan, bottom)
      if (Math.max(Math.abs(base.x - portal.x), Math.abs(base.z - portal.z)) < 3 ||
          !BRICK.test(under(get, base)?.name)) continue
      for (let top = Math.floor(feet.y) + 5; top >= Math.floor(feet.y) - 6 && top > bottom + 4; top--) {
        const start = stairPoint(plan, top)
        if (!opened(get, start) || !floor(under(get, start)) || distance(center(start), feet) > 32) continue
        let cost = distance(center(start), feet) / 4, cuts = 0, valid = true
        for (let y = top - 1; y >= bottom; y--) {
          const at = stairPoint(plan, y), step = checked(at)
          if (!step) { valid = false; break }
          cuts += step.cuts.length
          if (y < top - 5) cost += step.exposure
        }
        cost += cuts / 10
        if (valid) candidates.push({ plan: { ...plan, top, cuts }, cost })
        break
      }
    }
  }
  candidates.sort((a, b) => a.cost - b.cost)
  // Choose the bottom turn before mining the first step. A spiral over
  // the hollow middle of the room can leave no supporting brick below
  // the next tread. Re-evaluate the actual route on reaching the roof.
  let landing = false
  for (let dx = -6; dx <= 6; dx++) for (let dz = -6; dz <= 6; dz++) {
    const p = { x: portal.x + dx, z: portal.z + dz, y: portal.y - 2 }
    if (BRICK.test(under(get, p)?.name) && opened(get, p)) landing = true
  }
  const checkedTurns = new Set()
  const live = () => !ctx.cancelled() && observedScope(ctx.runtime.mineState()) === scope && ring(ctx.getBlock, portal)
  for (const { plan } of candidates) {
    if (performance.now() - slice > 6) {
      await new Promise(resolve => setImmediate(resolve))
      if (!live()) return null
      slice = performance.now()
    }
    const id = [plan.x, plan.z, key(stairPoint(plan, bottom))].join(',')
    if (checkedTurns.has(id)) continue
    checkedTurns.add(id)
    if (!landing || sideRoute(get, plan, portal)) return live() ? plan : null
  }
  return null
}

const notes = new WeakMap()
function report (ctx, reason) {
  const now = Date.now(), old = notes.get(ctx.shared)
  if (!old || now - old.at > 20000 || old.reason !== reason) {
    ctx.log?.('要塞階段: ' + reason)
    notes.set(ctx.shared, { at: now, reason })
  }
  return reason
}

async function savePick (ctx, plan, point, cut) {
  const { hands, runtime } = ctx
  if (!ROCK.test(read(ctx.getBlock, cut)?.name) || !hands.canDig || !hands.dig || !ctx.operations.inventory?.equip) return false
  const inv = runtime.inventory()
  if (inv?.known !== true || inv.uncertain || ctx.shared.inventoryUncertain) return false
  const uses = inv.items.filter(i => i.count > 0 && /_pickaxe$/.test(i.name) && Number.isFinite(i.durabilityRemaining))
    .reduce((n, i) => n + i.durabilityRemaining, 0)
  if (uses >= 3 * (point.y - plan.bottom) + 32) return false
  const held = () => runtime.raw()?.heldItem?.name === 'minecraft:cobblestone'
  if (!held()) {
    const bench = createStoragePorts({ ...ctx, disposed: ctx.cancelled, getInventory: () => runtime.inventory() })
    if (!await bench.hold('minecraft:cobblestone') || ctx.cancelled() || !held()) return false
  }
  if (!hands.canDig(cut)) return false
  return true
}

// A supply walk can be interrupted midway up the spiral. Nearest-x/z
// navigation cannot tell its coils apart. Retrace only existing open
// treads, including the turn into the room. This never mines on reentry.
async function descendAgain (ctx, s) {
  const { hands, getBlock, getFeet, runtime } = ctx
  const p = s.portal, plan = s.stair, feet = getFeet()
  if (!p || !plan?.entered || plan.portal !== key(p) || plan.side?.length !== 8 || !feet ||
      feet.y < p.y - 0.3 || feet.y > plan.top + 0.3 || !runtime.mineConfirmPosition || !hands.walk) return null
  const y = Math.round(feet.y)
  const point = level => level < plan.bottom ? plan.side[plan.bottom - level] : stairPoint(plan, level)
  const here = point(y), next = point(y - 1)
  const safe = q => q && opened(getBlock, q) && floor(under(getBlock, q))
  const scope = observedScope(runtime.mineState?.())
  const live = () => !!scope && !ctx.cancelled() && !runtime.combatOwns?.() && !ctx.shared.inventoryUncertain &&
    observedScope(runtime.mineState()) === scope && runtime.raw().dimension === 'overworld'
  if (!live() || !safe(here) || !safe(next) || distance(feet, center(here)) > 1.25 ||
      flat(here, next) !== 1 || next.y !== here.y - 1) return null
  if (distance(getFeet(), center(here)) > 0.32) {
    await hands.walk(center(here))
    return `掘った階段の段の中央に戻ります（Y${y}）。`
  }
  const proof = await receipt(ctx, scope, { radius: 0.14, operationId: 'stronghold_reentry' })
  if (!live() || !proof?.valid() || !safe(here) || !safe(next)) return `下りの階段の位置を照合します（Y${y}）。`
  await hands.walk(center(next))
  return `掘った階段でポータル部屋に戻ります（確認済み Y${y}）。`
}

async function excavate (ctx, s) {
  const { hands, getBlock, getFeet, runtime } = ctx
  const p = s.portal, feet = getFeet()
  if (!p || !feet || s.bed || ctx.cancelled() || ctx.shared?.dragonSurfaceTrip !== true || !s.departed ||
      !runtime.mineConfirmPosition || !hands?.mine || !hands.walk || flat(feet, p) > 32) return null
  const scope = observedScope(runtime.mineState?.())
  const current = () => !!scope && !ctx.cancelled() && !ctx.shared.inventoryUncertain && !runtime.combatOwns?.() &&
    observedScope(runtime.mineState()) === scope && runtime.raw()?.dimension === 'overworld'
  if (!current()) return '要塞階段の作業前に周囲と持ち物を確認しています。'
  if (!s.stair) {
    if (feet.y - p.y < 20 || !ring(getBlock, p)) return null
    const plan = await surveyStair(ctx, p)
    if (!plan || !current()) return null
    s.stair = plan
    return report(ctx, `受信した地層を確認し、(${plan.x}, ${plan.z}) から Y${plan.top} → Y${plan.bottom} の折り返し階段を計画しました（掘る場所は${plan.cuts}個）。`)
  }
  const plan = s.stair
  if (plan.portal !== key(p) || plan.entered || feet.y < p.y - 2.5) return null
  if (plan.roof && !plan.side) {
    plan.side = sideRoute(getBlock, plan, p)
    if (!plan.side) return report(ctx, '要塞の外壁から室内へ降りられる段を確認しています。')
  }
  const goal = plan.side ? p.y - 2 : plan.bottom
  const point = y => y < plan.bottom ? plan.side[plan.bottom - y] : stairPoint(plan, y)
  const y = Math.max(goal, Math.min(plan.top, Math.round(feet.y)))
  const at = point(y)
  const aligned = () => getFeet() && flat(getFeet(), center(at)) <= 0.33 && Math.abs(getFeet().y - y) <= 0.04
  if (!aligned() || !opened(getBlock, at) || !floor(under(getBlock, at))) {
    const known = point(Math.max(y, plan.level ?? plan.top))
    const snow = layer(read(getBlock, known)) && [1, 2].every(dy => air(getBlock(known.x, known.y + dy, known.z)))
    if (!floor(under(getBlock, known)) || !opened(getBlock, known) && !snow) return report(ctx, '予定した段の床と空間を再確認しています。')
    if (plan.level == null && hands.block && hands.feet && hands.bridge && (snow || distance(feet, center(known)) > 2)) {
      return report(ctx, await require('./stair-approach').approach(ctx, known, scope))
    }
    if (distance(feet, center(known)) > 13 && hands.approach) await hands.approach(center(known), 6)
    if (current()) await hands.walk(center(known))
    return '受信した階段の足元へ移動しています。'
  }
  const proof = await receipt(ctx, scope, { radius: 0.14, operationId: 'stronghold_stair' })
  if (!current() || !proof?.valid() || !aligned()) return report(ctx, `階段の位置を照合しています（Y${y}）。`)
  plan.level = y
  if (plan.side && y === goal) {
    plan.entered = true
    s.inside = true
    return report(ctx, `ポータル部屋の床への着地を確認しました（Y${y}）。`)
  }
  if (y === plan.bottom && !plan.roof) {
    plan.roof = true
    return report(ctx, `要塞の天井の上で位置を確認しました（Y${y}）。`)
  }
  const wall = y <= plan.bottom
  const next = point(y - 1), step = inspect(getBlock, next, wall)
  if (!step) return report(ctx, `階段の前方に未確認の地形か危険な段差があります（${key(next)}）。`)
  const cut = step.cuts[0]
  if (!cut) {
    if (current() && opened(getBlock, next) && floor(under(getBlock, next))) await hands.walk(center(next))
    return `要塞の階段を下ります（確認済み Y${y}、目標 Y${goal}）。`
  }
  const was = read(getBlock, cut)
  const target = { ...miningTarget(cut, was), travelStep: true }
  if (solidSnow(was)) {
    Object.assign(target, { accessPreparation: 'travel_snow', expectedName: was.name, expectedRuntimeId: was.runtimeId })
  } else if (['minecraft:mycelium', 'minecraft:podzol'].includes(was.name)) {
    Object.assign(target, { accessPreparation: 'quarry', expectedName: was.name, expectedRuntimeId: was.runtimeId })
  }
  const bare = !wall && await savePick(ctx, plan, at, cut)
  if (!bare && !SOIL.test(was.name) && !solidSnow(was) && !layer(was)) await hands.pick(cut)
  const recheck = read(getBlock, cut)
  if (!current() || !proof.valid() || !aligned() || recheck?.name !== was.name || recheck.runtimeId !== was.runtimeId ||
      !(wall ? floor(recheck) && inspect(getBlock, next, true) && ring(getBlock, p) : cuttable(recheck)) ||
      !floor(under(getBlock, next))) return '掘る直前に階段の状態を再確認します。'
  if (!(bare ? hands.canDig(cut) : hands.canMine(target))) return report(ctx, `階段の${was.name}を掘れません（${key(cut)}・${String(hands.reason?.(target) ?? '装備を確認').slice(0, 90)}）。`)
  const mined = await (bare ? hands.dig(cut) : hands.mine(target))
  if (!current() || !mined || !air(read(getBlock, cut))) return report(ctx, `階段の採掘結果を再確認しています（${key(cut)}・${String(hands.why?.() ?? '').slice(0, 75)}）。`)
  return `要塞への階段を掘っています（足元 Y${y}、目標 Y${goal}）。`
}

module.exports = { stairPoint, surveyStair, sideRoute, excavate, descendAgain }
