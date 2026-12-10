'use strict'

// The cobblestone a trip into the nether asks for.
//
// The nether's kit carries 128 (64 lets it go in): floors over gaps, a shelter, pickaxes made on the way of a tunnel
// of six hundred cells. A trip back to a hunting place the dug tunnel already leads to uses none of that: live
// 2026-12-10 10:55:52 JST, back from the warped forest for food with 31 cobblestone (three field furnaces had taken
// 24), the kit sent the Bot 150 m to the mine's store 「cobblestone は採掘場の収納室…取りに下ります（持ち物 31、
// 必要 128）」 with the food ready and the gate beside it.
// Such a trip asks for what its stay uses: the cobblestone kept for a shelter (tunnel-picks.js COBBLE_KEEP), one
// sword and one pickaxe made there. The floors and the ways it builds in the nether are netherrack.
const { COBBLE_KEEP } = require('./tunnel-picks')
const { forestReached } = require('./tunnel-pick-budget')

const SWORD = 2, PICKAXE = 3

// → the count that is enough, or null when this rule has nothing to say (the kit's own count holds).
function enough (nether) {
  let reached = false
  try { reached = forestReached(nether) } catch { reached = false }
  return reached ? COBBLE_KEEP + SWORD + PICKAXE : null
}

module.exports = { enough, SWORD, PICKAXE }
