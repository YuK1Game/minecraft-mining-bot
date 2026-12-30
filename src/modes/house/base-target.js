'use strict'

// Where a new base should stand so that the dragon run walks the least, from the world seed alone (user 2026-12-30
// JST: 「リセット後、シード値からネザー要塞とエンド要塞の中間地点に」「中間地点を算出して、そこを拠点にする」).
//
// The run leaves the base for two far places: the nether fortress (blaze rods; reached through the base's own gate,
// where one nether block is eight overworld blocks) and the stronghold (the End portal, walked on the surface). Every
// death sends the Bot back to the base's bed, so each leg is walked again after one. The base is put where
//   FROM_HERE * |base - here| + STRONGHOLD * |base - stronghold| + NETHER * |base / 8 - fortress|
// is least. The plain midpoint of the stronghold and the fortress (overworld ×8) is not that place: a metre toward the
// fortress saves an eighth of a nether metre, a metre toward the stronghold saves a whole one, so the best place lies
// by the stronghold, moved toward the fortress only as far as the walk from here pays for it.
//
// Weights, in walked metres per metre:
// - FROM_HERE 1: the walk from the world spawn to the new base, once, before any bed.
// - STRONGHOLD 1.5: one walk out with the eyes, and again after a death in the End or on the way (old world: two
//   returns from the bed on the stronghold road, 2026-12-12).
// - NETHER 6 (per nether block): the blaze trip and the pearl/barter trip, there and back, and the first one digs the
//   Y114 tunnel (nether/fortress-tunnel.js), far slower than a walk.
// The fortress is the one nearest the candidate base's own gate, as the nether route takes it (dragon-nether-route.js
// `fortressGuess`: nearest to where the Bot stands in the nether). Only the grid strongholds are known from the seed;
// the three village strongholds near the origin need the biomes (stronghold-seed.js), so a base far from the origin
// also keeps the eyes from pointing at one of those instead.
//
// A guess, like the structures it is made from: the ground there may be sea or mountain, and the plot is still looked
// for on received terrain around it (waterguard-site.js).
const { predictedFortresses } = require('../nether/fortress-seed')
const { predictedStrongholds } = require('../stronghold/stronghold-seed')
const { biomeAt, biomeName, ID, WET } = require('../seedmap/seed-biomes')

const FROM_HERE = 1, STRONGHOLD = 1.5, NETHER = 6
// Not worth a trip: the base stays where the Bot is when the best place is this near.
const STAY_M = 256
// Farther than this from where the Bot starts, no stronghold is taken (a walk this long with starter tools).
const MAX_WALK_M = 8000
const STEP_M = 32

const dist = (a, b) => Math.hypot(a.x - b.x, a.z - b.z)

function costAt (p, here, stronghold, fortress) {
  return FROM_HERE * dist(p, here) + STRONGHOLD * dist(p, stronghold) + NETHER * dist({ x: p.x / 8, z: p.z / 8 }, fortress)
}

// The best base for one stronghold and fortress pair: a grid search over the box round the three points.
function bestFor (here, stronghold, fortress) {
  const gate = { x: fortress.x * 8, z: fortress.z * 8 }
  const xs = [here.x, stronghold.x, gate.x], zs = [here.z, stronghold.z, gate.z]
  const minX = Math.min(...xs), maxX = Math.max(...xs), minZ = Math.min(...zs), maxZ = Math.max(...zs)
  const step = Math.max(STEP_M, Math.ceil(Math.max(maxX - minX, maxZ - minZ) / 256))
  let best = null
  const tryAt = (x, z) => { const cost = costAt({ x, z }, here, stronghold, fortress); if (!best || cost < best.cost) best = { x: Math.round(x), z: Math.round(z), cost } }
  for (const p of [here, stronghold, gate]) tryAt(p.x, p.z)
  for (let x = minX; x <= maxX; x += step) for (let z = minZ; z <= maxZ; z += step) tryAt(x, z)
  // Refine round the best cell.
  for (let s = step / 2; s >= 4; s /= 2) {
    const c = best
    for (let dx = -2; dx <= 2; dx++) for (let dz = -2; dz <= 2; dz++) tryAt(c.x + dx * s, c.z + dz * s)
  }
  return best
}

// The base target for a Bot standing at `here` (overworld), or null: no seed, no stronghold in reach, or the best place
// is here already. The answer names the stronghold and fortress it was made for, and what staying here would cost.
function baseTarget (seed, here, { strongholds = 3, fortresses = 3 } = {}) {
  if (seed == null || !Number.isFinite(here?.x) || !Number.isFinite(here?.z)) return null
  const at = { x: here.x, z: here.z }
  let best = null
  for (const stronghold of predictedStrongholds(seed, at, strongholds)) {
    if (dist(stronghold, at) > MAX_WALK_M) continue
    // Fortresses near the stronghold's nether place and near here: the best base lies between.
    const seen = new Set(), near = []
    for (const p of [...predictedFortresses(seed, { x: stronghold.x / 8, z: stronghold.z / 8 }, fortresses), ...predictedFortresses(seed, { x: at.x / 8, z: at.z / 8 }, fortresses)]) {
      const k = `${p.x},${p.z}`
      if (!seen.has(k)) { seen.add(k); near.push(p) }
    }
    for (const fortress of near) {
      const spot = bestFor(at, stronghold, fortress)
      // The cost is judged with the fortress nearest the spot's own gate, as the nether route will take it.
      const nearest = predictedFortresses(seed, { x: spot.x / 8, z: spot.z / 8 }, 1)[0] ?? fortress
      const cost = costAt(spot, at, stronghold, nearest)
      if (!best || cost < best.cost) best = { x: spot.x, z: spot.z, cost, stronghold: { ...stronghold }, fortress: { ...nearest } }
    }
  }
  if (!best) return null
  const stayFortress = predictedFortresses(seed, { x: at.x / 8, z: at.z / 8 }, 1)[0]
  const stay = stayFortress ? costAt(at, at, best.stronghold, stayFortress) : Infinity
  if (dist(best, at) <= STAY_M) return null
  return { ...best, cost: Math.round(best.cost), stayCost: Number.isFinite(stay) ? Math.round(stay) : null, from: { x: Math.round(at.x), z: Math.round(at.z) } }
}

// Wooded ground round the target (user 2026-12-30 JST: 「そこが砂漠の可能性があるので、その座標から一番近い木のあるバイオームに
// 拠点を作る」): logs for the house, the tools and charcoal are there, and the Bot does not walk the desert for each.
// Plain woods first; the dense, wet, cold or steep ones count as WOOD_FAR metres farther (a canopy with no clear
// 17×17 plot held the first base an hour, live 2026-11-29 19:38 JST).
const WOODS = new Set(['forest', 'flower_forest', 'birch_forest', 'old_growth_birch_forest', 'taiga', 'old_growth_pine_taiga', 'old_growth_spruce_taiga', 'savanna', 'sparse_jungle'].map(n => ID[n]))
const ROUGH_WOODS = new Set(['dark_forest', 'jungle', 'bamboo_jungle', 'cherry_grove', 'swamp', 'mangrove_swamp', 'windswept_forest', 'snowy_taiga', 'pale_garden', 'wooded_badlands', 'savanna_plateau', 'grove'].map(n => ID[n]))
const WOOD_FAR = 256, WOOD_STEP = 32, WOOD_REACH = 1536
const wooded = id => WOODS.has(id) || ROUGH_WOODS.has(id)

// The wooded place nearest `point`, judged on a 3×3 patch 64 m wide: its middle in a wooded biome, at least five of the
// nine wooded and at most two of them sea or river. Null with no seed or none within WOOD_REACH.
function woodedNear (seed, point, { reach = WOOD_REACH, step = WOOD_STEP } = {}) {
  if (seed == null || !Number.isFinite(point?.x) || !Number.isFinite(point?.z)) return null
  if (biomeAt(seed, point.x, point.z) == null) return null
  const cx = Math.round(point.x), cz = Math.round(point.z)
  let best = null
  const look = (x, z) => {
    const mid = biomeAt(seed, x, z)
    if (!wooded(mid)) return
    let woods = 0, wet = 0
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
      const id = dx === 0 && dz === 0 ? mid : biomeAt(seed, x + dx * 32, z + dz * 32)
      if (wooded(id)) woods++
      if (WET.has(id)) wet++
    }
    if (woods < 5 || wet > 2) return
    const score = Math.hypot(x - cx, z - cz) + (WOODS.has(mid) ? 0 : WOOD_FAR)
    if (!best || score < best.score) best = { x, z, score, biome: biomeName(mid) }
  }
  for (let r = 0; r * step <= reach; r++) {
    if (best && r * step > best.score) break
    if (r === 0) { look(cx, cz); continue }
    for (let i = -r; i <= r; i++) {
      look(cx + i * step, cz - r * step); look(cx + i * step, cz + r * step)
      if (i > -r && i < r) { look(cx - r * step, cz + i * step); look(cx + r * step, cz + i * step) }
    }
  }
  return best && { x: best.x, z: best.z, biome: best.biome, off: Math.round(Math.hypot(best.x - cx, best.z - cz)) }
}

// Where a fresh world's base goes: the seed's best place for the run, moved to the nearest wooded ground.
function basePlan (seed, here) {
  const target = baseTarget(seed, here)
  if (!target) return null
  const woods = woodedNear(seed, target)
  const at = woods ?? target
  return { ...target, x: at.x, z: at.z, ideal: { x: target.x, z: target.z, biome: biomeName(biomeAt(seed, target.x, target.z)) }, biome: woods?.biome ?? biomeName(biomeAt(seed, at.x, at.z)), woods: !!woods }
}

module.exports = { baseTarget, woodedNear, basePlan, costAt, FROM_HERE, STRONGHOLD, NETHER, STAY_M, MAX_WALK_M }
