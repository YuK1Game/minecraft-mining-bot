'use strict'

// The base's own infinite water source (user 2026-11-29 23:13 JST: 「作って」, to whether an infinite water source is
// made near the base). The water walls take 626 bucket uses. With the only water 50 m off and 16 blocks down a lake,
// every refill was a long trip. A 2×2 pit of natural ground just outside the plot, one block deep, gets two buckets
// poured into opposite corners. The other two corners fill themselves and all four become sources that refill forever.
// Success is only the four received source blocks (actions/waterguard-use.js `pour`).
const site = require('./waterguard-site')
const key = p => `${p.x},${p.y},${p.z}`
const AIR = /^minecraft:(?:air|cave_air|void_air)$/
const source = b => b?.known === true && /^minecraft:(?:flowing_)?water$/.test(b.name ?? '') && (b.properties?.liquid_depth?.value ?? b.properties?.liquid_depth) === 0 && !b.extra?.length
const solid = b => b?.known === true && b.boundingBox === 'block' && !b.extra?.length && !/water|lava|leaves|log|chest|door|trapdoor|bed/.test(b.name ?? '')
const open = b => b?.known === true && (AIR.test(b.name ?? '') || site.open(b) && !site.treePart(b))
const FAR = 20, RING = 8

// The pit's four cells and its two pouring corners, from received terrain only: the ground surface at one height, solid
// under and around it, open above, and outside the plot and its rim. Nearest to the plot's middle first.
function poolSite (getBlock, origin) {
  if (!origin) return null
  const b = site.siteBounds(origin), mid = { x: (b.minX + b.maxX) / 2, z: (b.minZ + b.maxZ) / 2 }
  const surface = (x, z) => {
    for (let y = origin.y + 4; y >= origin.y - 6; y--) {
      const at = getBlock(x, y, z)
      if (at?.known !== true) return null
      if (site.ground(at)) return open(getBlock(x, y + 1, z)) ? y : null
      if (!open(at)) return null
    }
    return null
  }
  let best = null
  for (let x = b.minX - RING; x <= b.maxX + RING; x++) for (let z = b.minZ - RING; z <= b.maxZ + RING; z++) {
    // The pit and the ring of ground around it stay off the plot and its rim (siteBounds already includes the rim).
    if (x + 2 >= b.minX - 1 && x - 1 <= b.maxX + 1 && z + 2 >= b.minZ - 1 && z - 1 <= b.maxZ + 1) continue
    const y = surface(x, z)
    if (y == null) continue
    const cells = [[0, 0], [1, 0], [0, 1], [1, 1]].map(([dx, dz]) => ({ x: x + dx, y, z: z + dz }))
    if (!cells.every(c => surface(c.x, c.z) === y && solid(getBlock(c.x, y - 1, c.z)))) continue
    let walled = true
    for (let dx = -1; dx <= 2 && walled; dx++) for (let dz = -1; dz <= 2; dz++) {
      if (dx >= 0 && dx <= 1 && dz >= 0 && dz <= 1) continue
      if (dx !== -1 && dx !== 2 && dz !== -1 && dz !== 2) continue
      if ((dx === -1 || dx === 2) && (dz === -1 || dz === 2)) continue // corners do not hold the water in
      if (!solid(getBlock(x + dx, y, z + dz))) { walled = false; break }
    }
    if (!walled) continue
    const cost = Math.hypot(x + 1 - mid.x, z + 1 - mid.z)
    if (!best || cost < best.cost) best = { cost, cells, corners: [cells[0], cells[3]] }
  }
  return best ? { cells: best.cells, corners: best.corners } : null
}

const made = (getBlock, pool) => !!pool?.cells?.length && pool.cells.every(c => source(getBlock(c.x, c.y, c.z)))

// Whether the pit is wanted now: water is what the build waits on, the only known water is far from the plot, and two
// buckets are carried (full or empty).
function poolWanted (ctx, state) {
  const upgrade = state.starter?.upgrade, origin = state.origin
  if (!upgrade || !origin || upgrade.pool?.done) return false
  const inv = ctx.getInventory?.() ?? ctx.runtime?.inventory?.()
  const held = name => (inv?.items ?? []).filter(row => row.name === `minecraft:${name}` && row.count > 0).reduce((sum, row) => sum + row.count, 0)
  if (held('bucket') + held('water_bucket') < 2) return false
  const at = upgrade.waterSource, b = site.siteBounds(origin), mid = { x: (b.minX + b.maxX) / 2, z: (b.minZ + b.maxZ) / 2 }
  return !at || Math.hypot(at.x - mid.x, at.z - mid.z) > FAR
}

module.exports = { poolSite, poolWanted, made, source, FAR }
