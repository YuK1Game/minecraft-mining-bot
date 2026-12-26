'use strict'

// A route over received terrain that may dig and stack, for a place no walk
// leads to (user 2026-11-18: 「移動場所ルートが見つからないときは、『ブロックを
// 積み上げて移動できるか』『掘って移動できるか』も計算してください」).
// It only plans; modes/player-build-walk.js carries the plan out one step at
// a time and confirms each step by received data.
// Moves, from a cell the Bot stands in (its feet cell):
// - walk: to the cell beside it, level, one up or one down. Blocks in the
//   way of the body are mined first (a step carved into a slope, a notch
//   through a wall), each only when it is received, plain to mine, and has no
//   liquid, falling block or unreceived cell touching it.
// - shaft: the block under the feet is mined and the Bot stands one lower.
//   Only blocks the Bot stacks itself (dirt, grass block, cobblestone, cobbled
//   deepslate) with a received solid block right under them: the way down a
//   pillar it stacked (user 2026-11-18: 「積み上げて登ってきたブロックの箇所を
//   掘っていけばいいのでは？」).
// - stack: one pillar step up on the spot, from the blocks it carries.
// - bridge: level over a gap, one carried block placed as the floor of the cell
//   beside the feet first (against the block under the feet, or a block beside
//   the gap; the walk carries it out and confirms the received block). Only
//   over received air with nothing unreceived and no lava touching it (real
//   Realm 2026-11-18 20:42 JST: on the same layer, four cells of air lay between
//   the Bot and the pillar it had stacked; every cell round was received).
//   Off unless asked for (`allowBridge`): the walk asks only after a plan
//   without it found no way, so the wider search never costs a way that exists.
// - drop: off an edge onto a received floor two or three lower in the cell beside
//   the feet (no fall damage up to three), every cell the body falls through
//   received and open; nothing is mined. The walk carries it out with the
//   navigation's predicted controlled drop. Off unless asked for (`allowDrop`),
//   like the bridge (real Realm 2026-11-19 12:05-12:07 JST: respawned with empty
//   hands on the two-block entrance step of the house, the ground three lower;
//   no block to bridge with, the search ended after 21 cells, six times).
//   With `maxFall` over three (up to MAX_FALL) the drop may be deeper and costs
//   health (one point a block beyond three), as a player jumps down a ledge
//   when nothing else leads off it; the walk gives the limit from the health
//   it holds, and such a drop is dear (HURT a point), so any way without it is
//   taken first (real Realm 2026-11-19 17:19-17:37 JST: respawned with empty
//   hands in the house; the door step, three cobblestones in the air, stood
//   four and five blocks over the ground; NO_BUILD_ROUTE sixty times in
//   fourteen minutes, and nothing else leads out of the house).
// Never: an unreceived cell, liquid, leaves, logs, a container, a bed, a
// door, a block a base protects (`natural: false`), a drop of more than one.
// A door that stands open (door-cell.js: the received open_bit of its lower half) is walked through like an open
// cell, as the walks do; it is never mined and never a floor. A closed door stays a wall: the callers open the
// house's door by their own click (house-door.js). Real Realm 2026-11-23 16:14 JST: the ground round the house
// (origin 9877,64,10138) was dug away on every side, the door step three cobblestones in the air; from a pit two
// cells north of the wall no walk led in, and this search, which read the open door as a wall, ran to its limit
// (BUILD_ROUTE_SEARCH_LIMIT, 24000 cells) six times in thirty seconds. The base chest stood three cells away.
// The search is bounded (a box round the start and the target, a node limit
// and a time limit) and says why it ended: it does not go on looking.
// `greed` (1 by default) multiplies the guide toward the target. The guide counts steps; through rock a step costs
// about eleven, so a short route through rock is found only after the whole box round it. A caller that digs
// toward a near cell gives a greed near that cost: the route is found in a fraction of the cells, every step of it
// checked as before; it may cost more than the cheapest one.
// Real Realm 2026-11-18 12:40 and 15:30 JST: on a thin layer of grass 18
// blocks over the ground west of the house, 12-17 m from the base chest and
// 14 blocks over it, every walk and every trip ended with no route, while
// the cobblestone pillar the Bot had stacked up to that layer (-4905, 66..88,
// -4996) stood four cells away.
const { classify } = require('../travel/coarse-route')
const { low } = require('../modes/low-block')
const { openDoorCell } = require('./door-cell')
const { placementSupportOk } = require('../quarry/storage/storage-site-terrain')
const { placementNeighbourOk } = require('../actions/placement-neighbour')

// Plain and frosted ice turn to water when broken (packed and blue ice do not).
const FIXED = /(?:^|:)(?:ice|frosted_ice)$|bedrock|obsidian|barrier|command|structure|reinforced|portal|spawner|sculk|chest|shulker|barrel|furnace|crafting_table|bed$|_bed$|door|log$|_log|_stem|leaves|wood$|planks|torch|glass|wool|slab|stairs|fence|sign|ladder/
const SOFT = /dirt|grass_block|gravel|sand|clay|snow|mud|podzol|mycelium|farmland/
const FALLING = /gravel|(?:^|:|_)sand$|concrete_powder|anvil/
const OWN = /^minecraft:(?:dirt|grass_block|cobblestone|cobbled_deepslate)$/
const SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]]
const DIAGONALS = [[1, 1], [1, -1], [-1, 1], [-1, -1]]
const AROUND = [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0]]
const LAVA_RE = /^(?:minecraft:)?(?:flowing_)?lava$/
const COST = { walk: 1, step: 1.5, soft: 2, hard: 5, shaft: 3, stack: 5, bridge: 6, drop: 4 }
const SAFE_FALL = 3, MAX_FALL = 6, HURT = 8
const AIR = /^minecraft:(?:air|cave_air|void_air)$/
// A ladder or hatch cell is never body room for a plan: the body that enters one clings to it, which no step
// here models. A route up the outside of the Waterguard went through its ladder shaft and ended clinging in the open
// roof hatch, twice, where no walk or plan could start again (live 2026-12-02 17:18-18:23 and 18:39 JST, feet
// (15339.5, 84, 11514.4)). The ladder ways (ladder-geometry.js) climb them.
const { deepSnow } = require('./snow-stance')
const CLIMB = /^minecraft:(?:ladder|scaffolding|(?:[a-z_]+_)?trapdoor)$/

const keyOf = (x, y, z) => `${x},${y},${z}`

function * search ({ getBlock, start, done, target, blocks = 0, allowShaft = true, allowBridge = false, allowDrop = false, sideSteps = false, maxFall = SAFE_FALL, refused = null, barred = null, canStep = null, pad = 12, rise = 8, maxNodes = 12000, maxMs = 1500, greed = 1, now = Date.now }) {
  const lo = { x: Math.min(start.x, target.x) - pad, y: Math.min(start.y, target.y) - rise, z: Math.min(start.z, target.z) - pad }
  const hi = { x: Math.max(start.x, target.x) + pad, y: Math.max(start.y, target.y) + rise, z: Math.max(start.z, target.z) + pad }
  const inside = (x, y, z) => x >= lo.x && x <= hi.x && y >= lo.y && y <= hi.y && z >= lo.z && z <= hi.z
  const deepest = Math.min(MAX_FALL, Math.max(SAFE_FALL, Math.floor(Number(maxFall) || SAFE_FALL)))
  const seen = new Map()
  const at = (x, y, z) => {
    const k = keyOf(x, y, z)
    let cell = seen.get(k)
    if (!cell) {
      const found = getBlock(x, y, z), kind = classify(found), name = found?.name ?? ''
      const doorway = kind !== 'pass' && kind !== 'unknown' && openDoorCell(getBlock, x, y, z)
      const lava = found?.known === true && (LAVA_RE.test(name) || (Array.isArray(found.extra) && found.extra.some(layer => LAVA_RE.test(layer?.name ?? ''))))
      // Snow of height 1 or more lifts the feet 1/8 or more: a step onto it never lands where the plan stands, so it is
      // dug like rock (live 2026-12-12 02:11 JST snow field by (16771, 65, 12742)); the start cell stays open.
      const deep = deepSnow(found) && !(x === start.x && y === start.y && z === start.z)
      cell = { kind, name, lava, open: kind === 'pass' && !deep && !CLIMB.test(name) || doorway, floor: kind === 'solid' && !low(found) && !doorway, leaf: kind === 'leaves' && found.boundingBox === 'block', rock: deep && !found.extra?.length || kind === 'solid' && !low(found) && found.natural !== false && !FIXED.test(name) && !found.extra?.length }
      cell.besidePlacement = placementNeighbourOk(found)
      seen.set(k, cell)
    }
    return cell
  }
  // Never stand on, directly above, or adjacent to lava (cardinally around floor/feet/head, diagonally around feet/head).
  // When already starting inside a lava-adjacent cell (!lavaSafe(start)), allow escaping through solid non-lava cells
  // with a heavy penalty until reaching a fully lavaSafe cell; never re-enter lava-adjacent cells once safe.
  // Lava lookups read only the block name (no classification), each cell once: the lava checks touch about twenty
  // cells per offered cell, and full reads there pushed the no-route answer past the time limit on Windows CI
  // (BUILD_ROUTE_SEARCH_LIMIT instead of NO_BUILD_ROUTE).
  const lavaSeen = new Map()
  const lavaAt = (x, y, z) => {
    const k = keyOf(x, y, z)
    const cell = seen.get(k)
    if (cell) return cell.lava
    let lava = lavaSeen.get(k)
    if (lava === undefined) {
      const found = getBlock(x, y, z), name = found?.name ?? ''
      lava = found?.known === true && (LAVA_RE.test(name) || (Array.isArray(found.extra) && found.extra.some(layer => LAVA_RE.test(layer?.name ?? ''))))
      lavaSeen.set(k, lava)
    }
    return lava
  }
  const lavaBodyOrFloor = (x, y, z) => lavaAt(x, y - 1, z) || lavaAt(x, y, z) || lavaAt(x, y + 1, z)
  const lavaSideBody = (x, y, z) => SIDES.some(([dx, dz]) => lavaAt(x + dx, y, z + dz) || lavaAt(x + dx, y + 1, z + dz))
  const safeMemo = new Map()
  const lavaSafe = (x, y, z) => {
    const k = keyOf(x, y, z)
    let safe = safeMemo.get(k)
    if (safe === undefined) safeMemo.set(k, safe = lavaSafeAt(x, y, z))
    return safe
  }
  const lavaSafeAt = (x, y, z) => {
    if (lavaAt(x, y - 2, z) || lavaBodyOrFloor(x, y, z)) return false
    for (const dy of [-1, 0, 1]) {
      for (const [dx, dz] of SIDES) if (lavaAt(x + dx, y + dy, z + dz)) return false
    }
    for (const dy of [0, 1]) {
      for (const [dx, dz] of DIAGONALS) if (lavaAt(x + dx, y + dy, z + dz)) return false
    }
    return true
  }
  // A floor to step onto from (x, y, z). Leaves are a floor only for a body that stands on leaves already: the way
  // off a canopy is over its leaves and off their edge, and no route climbs onto one (leaves are never dug or passed).
  const floorFrom = (x, y, z, fx, fy, fz) => { const cell = at(fx, fy, fz); return cell.floor || cell.leaf && at(x, y - 1, z).leaf }
  // A block the ordinary mining takes: nothing flows or falls into the hole.
  const minable = (x, y, z) => {
    if (!at(x, y, z).rock || refused?.has(keyOf(x, y, z))) return false
    if (FALLING.test(at(x, y + 1, z).name)) return false
    return AROUND.every(([dx, dy, dz]) => { const near = at(x + dx, y + dy, z + dz); return near.kind !== 'unknown' && near.kind !== 'water' && near.kind !== 'hazard' }) && at(x, y - 1, z).kind !== 'unknown'
  }
  // A cell a floor block may be placed into: received air or plain water (the placement replaces it), nothing unreceived
  // and no lava beside or under it. Water was no gap: in the base's flooded creeper crater south of the porch every
  // neighbour's floor was water, and the dig-and-stack way stopped at 「NO_BUILD_ROUTE・調べたマス 2」 every two seconds
  // (live 2026-12-08 00:50 JST, feet (15343, 75, 11522)).
  const gap = (x, y, z) => (AIR.test(at(x, y, z).name) || /^minecraft:(?:flowing_)?water$/.test(at(x, y, z).name)) && [...SIDES.map(([dx, dz]) => [dx, 0, dz]), [0, -1, 0]].every(([dx, dy, dz]) => { const near = at(x + dx, y + dy, z + dz); return near.kind !== 'unknown' && near.kind !== 'hazard' })
  // The cells the body passes: each open or minable. Returns the ones to mine, or null.
  const through = cells => {
    const dig = []
    for (const [x, y, z] of cells) {
      const cell = at(x, y, z)
      if (cell.open) continue
      if (!minable(x, y, z)) return null
      dig.push({ x, y, z, name: cell.name })
    }
    return dig
  }
  const digCost = dig => dig.reduce((sum, cell) => sum + (SOFT.test(cell.name) ? COST.soft : COST.hard), 0)
  const lean = Math.max(1, Number(greed) || 1)
  const h = (x, y, z) => lean * Math.max(Math.abs(target.x - x) + Math.abs(target.z - z), Math.abs(target.y - y))

  const open = [], best = new Map()
  let order = 0
  const push = node => { node.order = order++; open.push(node); let i = open.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (open[p].f < open[i].f || open[p].f === open[i].f && open[p].order < open[i].order) break; [open[p], open[i]] = [open[i], open[p]]; i = p } }
  const pop = () => {
    const top = open[0], last = open.pop()
    if (open.length) { open[0] = last; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; const less = (a, b) => open[a].f < open[b].f || open[a].f === open[b].f && open[a].order < open[b].order; if (l < open.length && less(l, m)) m = l; if (r < open.length && less(r, m)) m = r; if (m === i) break; [open[m], open[i]] = [open[i], open[m]]; i = m } }
    return top
  }
  const offer = (node, x, y, z, cost, step, used = node.used) => {
    if (canStep && !canStep(node, { x, y, z })) return
    if (!inside(x, y, z) || lavaBodyOrFloor(x, y, z) || barred?.has(`${keyOf(node.x, node.y, node.z)}>${keyOf(x, y, z)}`)) return
    const safe = lavaSafe(x, y, z)
    if (!safe && node.safe) return
    const escapePenalty = safe ? 0 : (lavaSideBody(x, y, z) ? 40 : 20)
    const k = keyOf(x, y, z), g = node.g + cost + escapePenalty
    let labels = best.get(k)
    // A cheaper way to the same cell may have spent the last floor block.
    // Keep every cost/material tradeoff; discard a label only when another
    // is no dearer AND uses no more carried blocks. Limits still bound work.
    if (labels) {
      for (const [spent, cost] of labels) if (spent <= used && cost <= g) return
      for (const [spent, cost] of labels) if (spent >= used && cost >= g) labels.delete(spent)
    } else best.set(k, labels = new Map())
    labels.set(used, g)
    // An immutable predecessor retains the exact resource label even if a
    // better label at that coordinate is discovered after this one expanded.
    push({ x, y, z, g, f: g + h(x, y, z), used, safe, prev: node, step: { ...step, to: { x, y, z } } })
  }

  const deadline = now() + maxMs
  let expanded = 0, end = null, code = 'NO_BUILD_ROUTE'
  push({ x: start.x, y: start.y, z: start.z, g: 0, f: h(start.x, start.y, start.z), used: 0, safe: lavaSafe(start.x, start.y, start.z) })
  best.set(keyOf(start.x, start.y, start.z), new Map([[0, 0]]))
  while (open.length) {
    if (expanded >= maxNodes) { code = 'BUILD_ROUTE_SEARCH_LIMIT'; break }
    if ((expanded & 127) === 0) { if (now() > deadline) { code = 'BUILD_ROUTE_SEARCH_LIMIT'; break } yield expanded }
    const node = pop(); expanded++
    if (node.g !== best.get(keyOf(node.x, node.y, node.z))?.get(node.used)) continue
    if (done(node)) { end = node; break }
    const { x, y, z } = node
    for (const [dx, dz] of SIDES) {
      const nx = x + dx, nz = z + dz
      // Level: a floor there, the two body cells open or mined.
      if (floorFrom(x, y, z, nx, y - 1, nz)) {
        const dig = through([[nx, y + 1, nz], [nx, y, nz]])
        if (dig) offer(node, nx, y, nz, COST.walk + digCost(dig), { kind: 'walk', dig })
      } else if (allowBridge && node.used < blocks && gap(nx, y - 1, nz)) {
        // Level over a gap: a carried block becomes the floor there first.
        const dig = through([[nx, y + 1, nz], [nx, y, nz]])
        if (dig) offer(node, nx, y, nz, COST.bridge + digCost(dig), { kind: 'bridge', dig, place: { x: nx, y: y - 1, z: nz } }, node.used + 1)
      }
      // One up: the block beside the feet is the floor; the room over the own head and over that floor.
      if (floorFrom(x, y, z, nx, y, nz)) {
        const dig = through([[x, y + 2, z], [nx, y + 2, nz], [nx, y + 1, nz]])
        if (dig) offer(node, nx, y + 1, nz, COST.step + digCost(dig), { kind: 'walk', dig })
      } else if (sideSteps && node.used < blocks && at(nx, y, nz).open && AIR.test(at(nx, y, nz).name) && gap(nx, y, nz) &&
                 !getBlock(nx, y, nz)?.protected && !getBlock(nx, y, nz)?.protectionSource && placementSupportOk(getBlock(nx, y - 1, nz))) {
        const dig = through([[x, y + 2, z], [nx, y + 2, nz], [nx, y + 1, nz]])
        if (dig) offer(node, nx, y + 1, nz, COST.stack + digCost(dig), { kind: 'sideStep', dig, place: { x: nx, y, z: nz } }, node.used + 1)
      }
      // One down: a floor one lower; the three cells the body passes.
      if (floorFrom(x, y, z, nx, y - 2, nz)) {
        const dig = through([[nx, y + 1, nz], [nx, y, nz], [nx, y - 1, nz]])
        if (dig) offer(node, nx, y - 1, nz, COST.step + digCost(dig), { kind: 'walk', dig })
      }
      // Off the edge: two or three down (deeper at the cost of health) onto a received floor, through open cells only.
      if (allowDrop && at(nx, y + 1, nz).open && at(nx, y, nz).open && at(nx, y - 1, nz).open) {
        for (let d = 2; d <= deepest; d++) {
          if (!at(nx, y - d, nz).open) break
          if (floorFrom(x, y, z, nx, y - d - 1, nz)) { offer(node, nx, y - d, nz, COST.drop + HURT * Math.max(0, d - SAFE_FALL), { kind: 'drop', dig: [], fall: d }); break }
        }
      }
    }
    // Down the own pillar: the block under the feet, a received solid block under it.
    if (allowShaft && OWN.test(at(x, y - 1, z).name) && minable(x, y - 1, z) && at(x, y - 2, z).floor && SIDES.every(([dx, dz]) => !['water', 'hazard', 'unknown'].includes(at(x + dx, y, z + dz).kind))) offer(node, x, y - 1, z, COST.shaft, { kind: 'shaft', dig: [] })
    // One pillar step up, from the blocks carried.
    // Only on ground a block may be set down on (the placement's own rule, storage-site-terrain.js): the pillar's first
    // block is placed on what is under the feet, and a slab, a chest or a built floor is refused there. On the base's
    // floor of upper slabs every plan began with such a step: 「設置先の下に安全な通常の地面ブロックが必要です。」, about
    // ninety refused pillar steps in four minutes (live 2026-12-01 08:35-08:39 JST).
    // (On the pillar or bridge block the route has just put there itself, the support is that block.)
    if (!sideSteps && node.used < blocks && (node.step?.kind === 'stack' || node.step?.kind === 'bridge' || placementSupportOk(getBlock(x, y - 1, z)))) {
      // The pillar's own rule wants four open cells from the feet up (quarry-pillar.js ASCENT_HEADSPACE_BLOCKED): the
      // jump's head reaches y + 3. With only y + 2 cleared, a netherrack ceiling four up refused every step, the plan
      // shifted one column and was refused again: 63 refusals at Y87 in ten minutes (live 2026-12-11 15:24-15:34 JST).
      const dig = through([[x, y + 2, z], [x, y + 3, z]])
      // A safe floor alone is insufficient beside a pond. Check each
      // layer of the proposed pillar before walking to its base and jumping.
      if (dig && SIDES.every(([dx, dz]) => at(x + dx, y, z + dz).besidePlacement)) {
        offer(node, x, y + 1, z, COST.stack + digCost(dig), { kind: 'stack', dig }, node.used + 1)
      }
    }
  }
  if (!end) return { ok: false, code, expanded, steps: [] }
  const steps = []
  for (let node = end; node.prev; node = node.prev) steps.push(node.step)
  steps.reverse()
  const count = kind => steps.filter(step => step.kind === kind).length
  return { ok: true, code: 'BUILD_ROUTE', expanded, steps, cost: end.g, dig: steps.reduce((sum, step) => sum + step.dig.length, 0), shaft: count('shaft'), stack: count('stack') + count('sideStep'), bridge: count('bridge'), drop: count('drop'), hurt: steps.reduce((sum, step) => sum + (step.kind === 'drop' ? Math.max(0, step.fall - SAFE_FALL) : 0), 0) }
}

function planBuildRoute (options) {
  const it = search(options)
  for (;;) { const r = it.next(); if (r.done) return r.value }
}
// The same search, giving the event loop its turn every sliceMs.
async function planBuildRouteAsync (options = {}) {
  const sliceMs = options.sliceMs ?? 25, now = options.now ?? Date.now
  const it = search(options)
  let slice = now()
  try {
    for (;;) {
      if (options.signal?.aborted || options.cancelled?.()) return { ok: false, code: 'BUILD_ROUTE_CANCELLED', expanded: 0, steps: [] }
      const r = it.next()
      if (r.done) return r.value
      if (now() - slice >= sliceMs) { await new Promise(resolve => setImmediate(resolve)); slice = now() }
    }
  } finally { it.return() }
}

module.exports = { planBuildRoute, planBuildRouteAsync, keyOf, SAFE_FALL, MAX_FALL }
