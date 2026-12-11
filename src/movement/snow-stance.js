'use strict'

// Standing on thin snow. Two to three layers of snow_layer hold the feet 1/8 to 1/4 above the cell's floor, while
// the route graph reads snow_layer as passable with no height (navigation PASSABLE, coarse-route PASS). The feet at
// y+0.125 then matched neither a whole nor a half height: every plan was refused 「Wait for a supported landing before
// planning」 and every dig 「通常の地面に静止していることを確認できません」, and the Bot stood still on a snow field
// (live 2026-12-12 02:11:45 JST on, (16771.36, 65.125, 12742.70), snow_layer over grass_block).
// Returns the cell's floor height when the feet stand on received snow layers over a received solid block.
const MAX_RISE = 0.25 + 1e-3

const bare = name => String(name ?? '').replace(/^minecraft:/, '')

function snowStance (getBlock, feetY, x, z) {
  if (!Number.isFinite(feetY)) return null
  const floor = Math.floor(feetY + 1e-3), rise = feetY - floor
  if (!(rise > 1e-3 && rise <= MAX_RISE)) return null
  const bx = Math.floor(x), bz = Math.floor(z)
  const cell = getBlock(bx, floor, bz), under = getBlock(bx, floor - 1, bz)
  if (cell?.known !== true || bare(cell.name) !== 'snow_layer') return null
  if (under?.known !== true || under.boundingBox !== 'block') return null
  return floor
}

module.exports = { snowStance, MAX_RISE }
