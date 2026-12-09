'use strict'

// Safe fishing spot selection for player mode:
// - Finds received water cells with open air above them and a safe, standable
//   shore cell within casting range (1..5 blocks horizontally), clear sight, and
//   nothing but water between the stand and the water aimed at.
// - Prioritizes water near the home base origin, then wider water surfaces,
//   then closer stands.
const { standable } = require('../house/house-steps')
const { interactionSightError } = require('../../actions/interaction-sight')

const WATER = /^minecraft:(?:flowing_)?water$/
const AIR = /^minecraft:(?:air|cave_air|void_air)$/
const HAZARD = /^minecraft:(?:flowing_)?lava$|^minecraft:(?:magma|cactus|campfire|soul_campfire|sweet_berry_bush|fire|soul_fire|wither_rose|powder_snow)$/

const HOSTILE_KEEP_OUT_M = 8
const BASE_PRIORITY_M = 24
const MIN_CAST_M = 1
const MAX_CAST_M = 5

const known = (block, pattern) => block?.known === true && pattern.test(block.name ?? '') && !block.extra?.length

// Still water only: the edge of a flow is a film over the ground, and the bobber thrown at one lay on the stone
// beside it (live 2026-12-09 14:46 JST, 「狙った水 (15316, 72, 11515)」, the bobber at (15316.1, 72.06, 11516.0)).
function isFishableWater (getBlock, x, y, z) {
  const block = getBlock(x, y, z)
  if (!known(block, WATER)) return false
  const raw = block.properties?.liquid_depth ?? block.properties?.['minecraft:liquid_depth'], depth = raw?.value ?? raw
  if (block.name === 'minecraft:flowing_water' || Number.isFinite(depth) && depth !== 0) return false
  return known(getBlock(x, y + 1, z), AIR) && known(getBlock(x, y + 2, z), AIR)
}

function waterAreaScore (getBlock, x, y, z) {
  let count = 0
  for (let dx = -1; dx <= 1; dx++) {
    for (let dz = -1; dz <= 1; dz++) {
      if (isFishableWater(getBlock, x + dx, y, z + dz)) count++
    }
  }
  return count
}

function isSafeStand (getBlock, x, y, z, entities = []) {
  if (!standable(getBlock, x, y, z)) return false
  for (const [dx, dy, dz] of [[0, -1, 0], [0, 0, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [1, -1, 0], [-1, -1, 0], [0, -1, 1], [0, -1, -1]]) {
    const b = getBlock(x + dx, y + dy, z + dz)
    if (b?.known === true && HAZARD.test(b.name ?? '')) return false
  }
  return clearOfHostiles({ x, y, z }, entities)
}

function clearOfHostiles ({ x, y, z }, entities = []) {
  for (const entity of entities) {
    if (entity?.hostile !== true || entity.alive === false || !entity.position) continue
    const d = Math.hypot(entity.position.x - (x + 0.5), entity.position.y - y, entity.position.z - (z + 0.5))
    if (d <= HOSTILE_KEEP_OUT_M) return false
  }
  return true
}

function hasCastSight (getBlock, stand, water) {
  const eye = { x: stand.x + 0.5, y: stand.y + 1.62, z: stand.z + 0.5 }
  const point = { x: water.x + 0.5, y: water.y + 0.9, z: water.z + 0.5 }
  return !interactionSightError(pos => getBlock(pos.x, pos.y, pos.z), eye, point, water, { throughWater: true })
}

// A bobber falls below the line it is thrown along and lands short of the point aimed at. On the real Realm it
// never reached the water: 27 sessions without a catch (2026-12-08 19:53 to 2026-12-09 13:26 JST), and the first
// record of a cast read 「浮きの位置 (15319.1, 73.00, 11514.2) のマス air・その下 stone・狙った水 (15317, 72, 11514)」
// from the stand (15319, 74, 11512): it lay on a ledge between the stand and the water. A stand is used only when
// every cell the throw crosses on its way to the water aimed at is fishable water of that level, open up to the
// Bot's head: a bobber that lands short still lands in water.
function landsInWater (waterAt, getBlock, stand, water) {
  const dx = water.x - stand.x, dz = water.z - stand.z, steps = Math.max(1, Math.ceil(Math.hypot(dx, dz) * 4))
  const seen = new Set()
  for (let i = 1; i <= steps; i++) {
    const x = Math.floor(stand.x + 0.5 + dx * i / steps), z = Math.floor(stand.z + 0.5 + dz * i / steps)
    if (x === stand.x && z === stand.z || seen.has(`${x},${z}`)) continue
    seen.add(`${x},${z}`)
    if (!waterAt(x, water.y, z)) return false
    for (let y = water.y + 3; y <= stand.y + 1; y++) if (!known(getBlock(x, y, z), AIR)) return false
  }
  return true
}

// A bobber also flies past the water aimed at: live 2026-12-09 15:08 JST it lay two cells beyond it on the stone
// (fishing-ashore.js). A throw is sure when the two cells behind the water aimed at, on the line of the throw, are
// fishable water as well. Sure throws are used first; a pond too small for one is still fished.
function sureThrow (waterAt, stand, water) {
  const dx = water.x - stand.x, dz = water.z - stand.z, far = Math.hypot(dx, dz)
  if (!(far > 0)) return false
  for (const more of [1, 2]) {
    if (!waterAt(Math.floor(water.x + 0.5 + dx / far * more), water.y, Math.floor(water.z + 0.5 + dz / far * more))) return false
  }
  return true
}

function * scanWater (waterAt, center, radius, height, found) {
  if (!center || ![center.x, center.y, center.z].every(Number.isFinite)) return
  const x0 = Math.floor(center.x)
  const y0 = Math.floor(center.y)
  const z0 = Math.floor(center.z)
  for (let dx = -radius; dx <= radius; dx++) {
    for (let dz = -radius; dz <= radius; dz++) {
      for (let dy = -height; dy <= height; dy++) {
        const x = x0 + dx, y = y0 + dy, z = z0 + dz
        const key = `${x},${y},${z}`
        if (found.has(key)) continue
        if (waterAt(x, y, z)) found.set(key, { x, y, z })
      }
      yield
    }
  }
}

// This survey contains only terrain-derived geometry. Enemies and route rests
// are checked after it finishes, including on a cached result. The generators
// keep the original scan order and best-water tie-breaker for every stand.
function * fishingSpotSurvey (getBlock, { origin = null, feet = null, baseRadius = 20, localRadius = 16, height = 6 } = {}) {
  if (typeof getBlock !== 'function') return []
  const blocks = new Map(), fishable = new Map(), safe = new Map()
  const read = (x, y, z) => {
    const key = `${x},${y},${z}`
    if (!blocks.has(key)) blocks.set(key, getBlock(x, y, z))
    return blocks.get(key)
  }
  const waterAt = (x, y, z) => {
    const key = `${x},${y},${z}`
    if (!fishable.has(key)) fishable.set(key, isFishableWater(read, x, y, z))
    return fishable.get(key)
  }
  const waters = new Map()
  if (origin) yield * scanWater(waterAt, origin, baseRadius, height, waters)
  if (feet && (!origin || Math.hypot(feet.x - origin.x, feet.z - origin.z) > 8)) {
    yield * scanWater(waterAt, feet, localRadius, height, waters)
  }
  if (!waters.size) return []

  const spots = new Map()
  for (const water of waters.values()) {
    let area = 0
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) if (waterAt(water.x + dx, water.y, water.z + dz)) area++
    for (let dx = -MAX_CAST_M; dx <= MAX_CAST_M; dx++) {
      for (let dz = -MAX_CAST_M; dz <= MAX_CAST_M; dz++) {
        const horiz = Math.hypot(dx, dz)
        if (horiz < MIN_CAST_M || horiz > MAX_CAST_M) continue
        for (let dy = 0; dy <= 3; dy++) {
          const stand = { x: water.x + dx, y: water.y + dy, z: water.z + dz }
          const standKey = `${stand.x},${stand.y},${stand.z}`
          const existing = spots.get(standKey)
          if (existing?.sure && existing.area >= area) continue
          if (!safe.has(standKey)) safe.set(standKey, isSafeStand(read, stand.x, stand.y, stand.z))
          if (!safe.get(standKey)) continue
          const sure = sureThrow(waterAt, stand, water)
          if (existing && (existing.sure && !sure || existing.sure === sure && existing.area >= area)) continue
          if (!landsInWater(waterAt, read, stand, water) || !hasCastSight(read, stand, water)) continue
          spots.set(standKey, { stand, water, area, sure })
        }
      }
      yield
    }
  }
  return [...spots.values()]
}

// A stand the Bot already stands on comes before every other: the widest water nearest the house was chosen each
// time, and the walk to it failed from a block away while the Bot stood where a cast was possible (live 2026-12-09
// 15:35 JST, 「釣りの立ち位置 (15319, 74, 11515) へ着けませんでした（足元 15320.6,73.0,11516.5・No safe route found）」).
const HERE_M = 0.75

// `tally`, when given, is filled with what the survey found and what was left out of it now, for the line that
// says why no water is fished: stands judged usable from the terrain, those resting, those by an enemy.
function rankFishingSpots (geometry, { origin = null, feet = null, entities = [], rested = null, tally = null } = {}) {
  const liveEntities = typeof entities === 'function' ? entities() : entities
  if (tally) Object.assign(tally, { stands: geometry.length, resting: 0, enemies: 0 })
  return geometry.filter(({ stand }) => {
    if (rested?.resting?.(stand)) { if (tally) tally.resting++; return false }
    if (!clearOfHostiles(stand, liveEntities ?? [])) { if (tally) tally.enemies++; return false }
    return true
  })
    .map(({ stand, water, area, sure }) => {
      const baseDist = origin ? Math.hypot(stand.x + 0.5 - origin.x, stand.z + 0.5 - origin.z) : Infinity
      const feetDist = feet ? Math.hypot(stand.x + 0.5 - feet.x, stand.y - feet.y, stand.z + 0.5 - feet.z) : 0
      return { stand: { ...stand }, water: { ...water }, area, sure: sure === true, here: !!feet && feetDist <= HERE_M, nearBase: baseDist <= BASE_PRIORITY_M, baseDist, feetDist }
    }).sort((a, b) =>
    Number(b.here) - Number(a.here) ||
    Number(b.sure) - Number(a.sure) ||
    Number(b.nearBase) - Number(a.nearBase) ||
    Number(b.area >= 2) - Number(a.area >= 2) ||
    b.area - a.area ||
    a.baseDist - b.baseDist ||
    a.feetDist - b.feetDist
  )
}

// Synchronous compatibility for previews/tests. The live food step runs the
// same survey cooperatively via fishing-search.js.
function findFishingSpots (getBlock, options = {}) {
  const run = fishingSpotSurvey(getBlock, options)
  for (;;) { const next = run.next(); if (next.done) return rankFishingSpots(next.value, options) }
}

module.exports = {
  isFishableWater,
  waterAreaScore,
  isSafeStand,
  hasCastSight,
  landsInWater,
  sureThrow,
  findFishingSpots,
  fishingSpotSurvey,
  rankFishingSpots,
  HOSTILE_KEEP_OUT_M,
  BASE_PRIORITY_M,
  HERE_M,
  MIN_CAST_M,
  MAX_CAST_M
}
