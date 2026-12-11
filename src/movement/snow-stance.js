'use strict'

const bare = name => String(name ?? '').replace(/^minecraft:/, '')

// Standing on thin snow. Two to three layers of snow_layer hold the feet 1/8 to 1/4 above the cell's floor, while
// the route graph reads snow_layer as passable with no height (navigation PASSABLE, coarse-route PASS). The feet at
// y+0.125 then matched neither a whole nor a half height: every plan was refused 「Wait for a supported landing before
// planning」 and every dig 「通常の地面に静止していることを確認できません」, and the Bot stood still on a snow field
// (live 2026-12-12 02:11:45 JST on, (16771.36, 65.125, 12742.70), snow_layer over grass_block).
// Returns the cell's floor height when the feet stand on received snow layers over a received solid block.
// Bedrock's snow_layer `height` 0..7: height 0 has no collision, height n holds the feet n/8 up (physics.js shapes;
// a 70x70 snow field by the stall had heights 1-4).
const MAX_RISE = 0.875 + 1e-3
const TOP_EPS = 0.02
const snowHeight = block => {
  const h = Number(block?.properties?.height)
  return Number.isInteger(h) && h >= 0 && h <= 7 ? h : null
}
// Snow thick enough to lift the feet: a route reads it as a cell to dig, not as open room.
const deepSnow = block => block?.known === true && bare(block.name) === 'snow_layer' && snowHeight(block) > 0

function snowStance (getBlock, feetY, x, z) {
  if (!Number.isFinite(feetY)) return null
  const floor = Math.floor(feetY + 1e-3), rise = feetY - floor
  if (!(rise >= 0 && rise <= MAX_RISE)) return null
  const bx = Math.floor(x), bz = Math.floor(z)
  const cell = getBlock(bx, floor, bz), under = getBlock(bx, floor - 1, bz)
  if (cell?.known !== true || bare(cell.name) !== 'snow_layer') return null
  const h = snowHeight(cell)
  // On the snow's top, or sunk into it (snow kept falling round a standing Bot: feet 64.0 in a height-4 cell, live
  // 2026-12-12 02:38 JST by (16771, 64, 12741)): either way the snow is dug before a plan is made from there.
  if (h != null ? !(h > 0 && rise <= h / 8 + TOP_EPS) : !(rise > 1e-3 && rise <= 0.25 + 1e-3)) return null
  if (under?.known !== true || under.boundingBox !== 'block') return null
  return floor
}

module.exports = { snowStance, deepSnow, MAX_RISE }
