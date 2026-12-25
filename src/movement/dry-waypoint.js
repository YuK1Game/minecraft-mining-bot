'use strict'

const { bottomCobblestoneSlab } = require('../common/cobblestone-slab')
const { placementSupportOk } = require('../quarry/storage/storage-site-terrain')

// At the edge of a chest foundation, holding forward for three simulated
// ticks can overshoot a centre that is just outside walking tolerance.
// Permit a single centring pulse when the overlap is above a known half
// slab. The stepper still requires full level support from its very first
// predicted frame through the entire release, with ordinary avoidance.
function dryWaypointPulse (route, index, state, point, distance, fullSupport, world, epsilon) {
  if (route.partialRecenter || route.partialDrop || route.controlledDrop || (route.doorEscape && index === 0) ||
      point.medium !== 'land' || point.action !== 'walk' || state.onGround !== true || state.isInWater || state.isInLava ||
      Math.abs(state.position.y - point.position.y) > epsilon || distance > 0.6) return false
  const p = state.position
  if (fullSupport(p)) return true
  const x = Math.floor(p.x), z = Math.floor(p.z), top = Math.round(p.y)
  const slabY = Math.round(p.y - 0.5)
  const onSlab = Math.abs(p.y - slabY - 0.5) <= epsilon && bottomCobblestoneSlab(world.getBlock(x, slabY, z))
  if ((!onSlab && Math.abs(p.y - top) > epsilon) || distance > 0.3 ||
      point.position.x !== x + 0.5 || point.position.z !== z + 0.5 || !fullSupport(point.position)) return false
  let overhang = false
  for (let i = Math.floor(p.x - 0.3 + 1e-9); i <= Math.floor(p.x + 0.3 - 1e-9); i++) {
    for (let j = Math.floor(p.z - 0.3 + 1e-9); j <= Math.floor(p.z + 0.3 - 1e-9); j++) {
      if (i === x && j === z) continue
      // Coming back from a floor ore reverses the same half-step: slab
      // under the centre, air over the dry full block in the pocket.
      if (onSlab) {
        const edge = world.getBlock(i, slabY, j)
        if (edge?.known !== true || edge.extra?.length || !/^minecraft:(?:air|cave_air)$/.test(edge.name) ||
            !placementSupportOk(world.getBlock(i, slabY - 1, j))) return false
      } else if (!bottomCobblestoneSlab(world.getBlock(i, top - 1, j))) return false
      overhang = true
    }
  }
  return overhang
}

module.exports = { dryWaypointPulse }
