'use strict'

// Safe fishing spot selection for player mode:
// - Finds received water cells with open air above them and a safe, standable
//   shore cell within casting range (2..5 blocks horizontally) and clear sight.
// - Prioritizes water near the home base origin, then wider water surfaces,
//   then closer stands.
const { standable } = require('../house/house-steps')
const { interactionSightError } = require('../../actions/interaction-sight')

const WATER = /^minecraft:(?:flowing_)?water$/
const AIR = /^minecraft:(?:air|cave_air|void_air)$/
const HAZARD = /^minecraft:(?:flowing_)?lava$|^minecraft:(?:magma|cactus|campfire|soul_campfire|sweet_berry_bush|fire|soul_fire|wither_rose|powder_snow)$/

const HOSTILE_KEEP_OUT_M = 8
const BASE_PRIORITY_M = 24
const MIN_CAST_M = 2
const MAX_CAST_M = 5

const known = (block, pattern) => block?.known === true && pattern.test(block.name ?? '') && !block.extra?.length

function isFishableWater (getBlock, x, y, z) {
  if (!known(getBlock(x, y, z), WATER)) return false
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

function scanWater (getBlock, center, radius, height, found) {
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
        if (isFishableWater(getBlock, x, y, z)) found.set(key, { x, y, z })
      }
    }
  }
}

function findFishingSpots (getBlock, { origin = null, feet = null, entities = [], rested = null, baseRadius = 20, localRadius = 16, height = 6 } = {}) {
  if (typeof getBlock !== 'function') return []
  const waters = new Map()
  if (origin) scanWater(getBlock, origin, baseRadius, height, waters)
  if (feet && (!origin || Math.hypot(feet.x - origin.x, feet.z - origin.z) > 8)) {
    scanWater(getBlock, feet, localRadius, height, waters)
  }
  if (!waters.size) return []

  const spots = new Map()
  for (const water of waters.values()) {
    const area = waterAreaScore(getBlock, water.x, water.y, water.z)
    for (let dx = -MAX_CAST_M; dx <= MAX_CAST_M; dx++) {
      for (let dz = -MAX_CAST_M; dz <= MAX_CAST_M; dz++) {
        const horiz = Math.hypot(dx, dz)
        if (horiz < MIN_CAST_M || horiz > MAX_CAST_M) continue
        for (let dy = 0; dy <= 3; dy++) {
          const stand = { x: water.x + dx, y: water.y + dy, z: water.z + dz }
          const standKey = `${stand.x},${stand.y},${stand.z}`
          if (rested?.resting?.(stand)) continue
          const existing = spots.get(standKey)
          if (existing && existing.area >= area) continue
          if (!isSafeStand(getBlock, stand.x, stand.y, stand.z, entities)) continue
          if (!hasCastSight(getBlock, stand, water)) continue
          const baseDist = origin ? Math.hypot(stand.x + 0.5 - origin.x, stand.z + 0.5 - origin.z) : Infinity
          const feetDist = feet ? Math.hypot(stand.x + 0.5 - feet.x, stand.y - feet.y, stand.z + 0.5 - feet.z) : 0
          spots.set(standKey, {
            stand,
            water,
            area,
            nearBase: baseDist <= BASE_PRIORITY_M,
            baseDist,
            feetDist
          })
        }
      }
    }
  }

  return [...spots.values()].sort((a, b) =>
    Number(b.nearBase) - Number(a.nearBase) ||
    Number(b.area >= 2) - Number(a.area >= 2) ||
    b.area - a.area ||
    a.baseDist - b.baseDist ||
    a.feetDist - b.feetDist
  )
}

module.exports = {
  isFishableWater,
  waterAreaScore,
  isSafeStand,
  hasCastSight,
  findFishingSpots,
  HOSTILE_KEEP_OUT_M,
  BASE_PRIORITY_M,
  MIN_CAST_M,
  MAX_CAST_M
}
