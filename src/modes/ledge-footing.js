'use strict'

// Standing on the rim of a block: the feet on a whole-block height, the body's centre over received air, only an
// edge of the 0.6-wide body on something solid. The grid planner starts a walk from a cell with a floor and answers
// 「The starting footprint has no known safe support」 here; the routes that dig and stack plan from the same cell and
// find nothing either. Nothing moves the body off the rim by itself.
// Real Realm 2026-11-20 04:20-04:36 JST (main 055da21): a creeper's knockback put the Bot on the 0.025 lip of the
// grass block under a single chest (-4896, 75, -4982) south of the house (a chest is 0.025 narrower than its cell on
// each side); feet (-4895.755, 75.0, -4982.275), the own cell (-4896, 75, -4983) and the one under it air. For 16
// minutes every walk, every dig-and-stack route (「0 歩目のあと・The starting footprint has no known safe support」,
// 「調べたマス 2」 18 times), the trips to a tree, to food and to the base did not move it.
// The way off is one of the navigation's two short simulated connectors (movement/navigation.js): `partialRecenter`
// onto a full stand at the same height, or `partialDrop` onto one a block lower (the own cell first). The planner
// simulates the whole step before any input; this only names the stands worth asking for.
//
// The shore's rim. The own cell has a floor, and an edge of the body reaches over a column of water one block down.
// The planner's check of the ground under the body reads every column the body reaches, and a dry plan reads no
// water: the same refusal, though the body stands on a whole block. The water exit does not see it either (the water
// is a block under foot height: the body is dry).
// Real Realm 2026-11-23 19:08-19:25 JST (main d7ede2a): on a sand bar in the pond south-east of the house, feet
// (9892.705, 63.000, 10173.460) on the sand (9892, 62, 10173), the cell east of it water: the body reached 0.005 over
// it. Every leg of the long trips (「Navigation made no progress」), every dig-and-stack route (「0 歩目のあと・The
// starting footprint has no known safe support」, 「NO_BUILD_ROUTE・調べたマス 2」, ASCENT_POSITION_UNCONFIRMED) ended
// where it began.
// The way off is the same connector with the shore's reading (`shoreRecenter`, the recovery's own step,
// safety/recovery.js): planned by the navigator that reads water, onto a full stand at the same height, and any
// predicted frame in water ends it (movement.js).
const { low } = require('./low-block')
const { water } = require('../movement/wet-cell')

const AIR = /^minecraft:(?:air|cave_air|void_air)$/
const NEAR = 0.2, FAR = 1.2 // what the two connectors take (navigation.js)
// Cells without a collision box that are no place to step into.
const HARMFUL = /lava|fire|web|sweet_berry|wither_rose|powder_snow|portal|cactus|magma/
const TRIES = 6

const finite = point => !!point && [point.x, point.y, point.z].every(Number.isFinite)
const cellOf = feet => ({ x: Math.floor(feet.x), y: Math.round(feet.y), z: Math.floor(feet.z) })

const openTrapdoor = found => found?.known === true && /(?:^|:|_)trapdoor$/.test(found.name ?? '') && [true, 1].includes(found.properties?.open_bit?.value ?? found.properties?.open_bit)

// On the grid, and the block under the feet's own cell is received as no floor (or an open vertical trapdoor rail,
// live 2026-12-04 08:37-08:41 JST, rooftop firing-rail trapdoor at (15337,84,11521)). Unknown below is not a rim.
function onRim (block, feet) {
  if (!finite(feet) || Math.abs(feet.y - Math.round(feet.y)) > 0.01) return false
  const at = cellOf(feet), below = block(at.x, at.y - 1, at.z)
  return below?.known === true && (below.boundingBox !== 'block' || openTrapdoor(below))
}

// On the grid, and a column the 0.6-wide body reaches holds received water one block under the feet.
function overWater (block, feet) {
  if (!finite(feet) || Math.abs(feet.y - Math.round(feet.y)) > 0.01) return false
  const y = Math.round(feet.y) - 1
  for (let x = Math.floor(feet.x - 0.3 + 1e-7); x <= Math.floor(feet.x + 0.3 - 1e-7); x++) for (let z = Math.floor(feet.z - 0.3 + 1e-7); z <= Math.floor(feet.z + 0.3 - 1e-7); z++) {
    const found = block(x, y, z)
    if (found?.known === true && water(found)) return true
  }
  return false
}

// On the grid, the own cell with a floor, and columns the body reaches that hold received lava one block under the feet.
// The prediction refuses every step that reads lava there, so no connector leads off: the lava itself is filled.
// Live 2027-01-02 00:52-00:58 JST (nether): a ghast's shot dropped the Bot on blackstone with an edge over the lava
// beside it, feet (-383.0, 84, 54.8); for six minutes every walk and every dig-and-stack route ended 「The starting
// footprint has no known safe support」 at its first step, until the next shot set its cell alight and it burned there.
const isLava = found => found?.known === true && /^(?:minecraft:)?(?:flowing_)?lava$/.test(found.name ?? '')
function lavaUnderEdge (block, feet) {
  if (!finite(feet) || Math.abs(feet.y - Math.round(feet.y)) > 0.01) return []
  const at = cellOf(feet), y = at.y - 1, out = []
  const own = block(at.x, y, at.z)
  if (own?.known !== true || own.boundingBox !== 'block') return []
  for (let x = Math.floor(feet.x - 0.3 + 1e-7); x <= Math.floor(feet.x + 0.3 - 1e-7); x++) for (let z = Math.floor(feet.z - 0.3 + 1e-7); z <= Math.floor(feet.z + 0.3 - 1e-7); z++) if (isLava(block(x, y, z))) out.push({ x, y, z })
  return out
}

// The lip of a half-high step: the feet half a block up on an edge of a stair's lower step or a slab, the body's centre
// over an empty cell with a floor half a block below. The same refusal as on a whole block's rim, and the same way off:
// the navigation's short drop, here half a block (navigation.js `partialDrop`, `knownHalfStepOrAir`).
// Real Realm 2026-12-02 04:56-05:17 JST: on the lip of the outer wall's stairs (15325, 79, 11507..11508), feet
// (15326.127, 79.5, 11507.923) over the floor slabs' tops at y 79; for 21 minutes every walk and every dig-and-stack
// route answered 「The starting footprint has no known safe support」 and the build stood.
function onHalfLip (block, feet) {
  if (!finite(feet) || Math.abs(feet.y - Math.floor(feet.y) - 0.5) > 0.01) return false
  const x = Math.floor(feet.x), y = Math.floor(feet.y), z = Math.floor(feet.z), own = block(x, y, z), below = block(x, y - 1, z)
  return own?.known === true && own.boundingBox !== 'block' && below?.known === true && below.boundingBox === 'block'
}

// No walk is planned from here: one of the rims.
const adrift = (block, feet) => onRim(block, feet) || overWater(block, feet) || onHalfLip(block, feet)

// The shore step's own frame guard: every frame dry. Without one the runtime gives a move that reads water the swim's
// guard, which ends it while any hostile is near; this step never leaves dry ground, as no ordinary walk does.
const dryFrame = frame => frame?.predictedState?.isInWater !== true && frame?.predictedState?.isInLava !== true
const LEVEL = { partialRecenter: true, maxDistance: 2, maxTicks: 40 }
const SHORE = { ...LEVEL, shoreRecenter: true, allowWater: true, beforeInput: dryFrame }

// The stands one connector reaches, level ones first, then one lower; nearest to `toward` (or to the feet) first.
// Over water only level stands (the feet's own cell among them): the step down does not read water.
function footings (block, feet, toward = null) {
  if (!adrift(block, feet)) return []
  const at = cellOf(feet), shore = overWater(block, feet)
  // Air, or a plant the body walks through (a mushroom, grass, a flower). With air alone the shore's rim among brown
  // mushrooms had no stand at all, the own cell included: feet (15363.705, 63.0, 11561.496) on grass, 0.005 over the
  // pond, a mushroom in the own cell and in both dry neighbours, and for eight minutes every trip to food ended
  // 「Navigation made no progress」 where it began (live 2026-12-02 02:54-03:02 JST).
  const air = (x, y, z) => { const found = block(x, y, z); return found?.known === true && !found.extra?.length && (AIR.test(found.name ?? '') || found.boundingBox === 'empty' && !water(found) && !HARMFUL.test(found.name ?? '')) }
  const floor = (x, y, z) => { const found = block(x, y, z); return found?.known === true && found.boundingBox === 'block' && !low(found) }
  const room = (x, y, z) => floor(x, y - 1, z) && air(x, y, z) && air(x, y + 1, z)
  const cost = stand => toward && Number.isFinite(toward.x) && Number.isFinite(toward.z) ? Math.hypot(stand.x - toward.x, stand.z - toward.z) : Math.hypot(stand.x - feet.x, stand.z - feet.z)
  if (onHalfLip(block, feet)) {
    // Half a block down: the own cell and the cells beside it that have a floor at the cell's own height.
    const y = Math.floor(feet.y), half = []
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
      const x = Math.floor(feet.x) + dx, z = Math.floor(feet.z) + dz, flat = Math.hypot(x + 0.5 - feet.x, z + 0.5 - feet.z)
      if (flat < NEAR || flat > FAR || !room(x, y, z)) continue
      half.push({ target: { x: x + 0.5, y, z: z + 0.5 }, options: { partialDrop: true, maxDistance: 2, maxTicks: 40 } })
    }
    return half.sort((a, b) => cost(a.target) - cost(b.target)).slice(0, TRIES)
  }
  const far = openTrapdoor(block(at.x, at.y - 1, at.z)) ? 1.5 : FAR
  const level = [], lower = []
  for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
    const x = at.x + dx, z = at.z + dz, flat = Math.hypot(x + 0.5 - feet.x, z + 0.5 - feet.z)
    if (flat < NEAR || flat > far) continue
    if (room(x, at.y, z)) level.push({ target: { x: x + 0.5, y: at.y, z: z + 0.5 }, options: shore ? { ...SHORE } : { ...LEVEL } })
    else if (!shore && room(x, at.y - 1, z) && air(x, at.y + 1, z)) lower.push({ target: { x: x + 0.5, y: at.y - 1, z: z + 0.5 }, options: { partialDrop: true, maxDistance: 2, maxTicks: 40 } })
  }
  const isLava = found => found?.known === true && (/^(?:minecraft:)?(?:flowing_)?lava$/.test(found.name ?? '') || (Array.isArray(found.extra) && found.extra.some(l => /^(?:minecraft:)?(?:flowing_)?lava$/.test(l?.name ?? ''))))
  const lavaNear = (x, y, z) => {
    for (const dy of [-1, 0, 1]) {
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) if (isLava(block(x + dx, y + dy, z + dz))) return true
    }
    return false
  }
  const near = (a, b) => {
    const la = lavaNear(Math.floor(a.target.x), Math.round(a.target.y), Math.floor(a.target.z)) ? 1 : 0
    const lb = lavaNear(Math.floor(b.target.x), Math.round(b.target.y), Math.floor(b.target.z)) ? 1 : 0
    return la - lb || cost(a.target) - cost(b.target)
  }
  return [...level.sort(near), ...lower.sort(near)].slice(0, TRIES)
}

module.exports = { onRim, overWater, onHalfLip, lavaUnderEdge, adrift, footings }
