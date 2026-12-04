'use strict'

const HALF_WIDTH = 0.3
const HEIGHT = 1.8
const EPSILON = 1e-6
const isWater = block => block?.name === 'water' || block?.name === 'flowing_water'

// Flowing water (liquid_depth 1..7) pushes a neutral body every tick, so horizontal
// speed never decays below the dry/still-water 0.006 threshold and the current can
// push the body back out of the water cell (e.g. from the flooded Waterguard porch
// at 15340,79,11519 back into the outer iron door cell at 15341,79,11519; live
// 2026-12-04 13:44-14:05 JST).
function flowingWaterAt (geometryBlockAt, position) {
  try {
    for (let x = Math.floor(position.x - HALF_WIDTH + EPSILON); x <= Math.floor(position.x + HALF_WIDTH - EPSILON); x++) {
      for (let z = Math.floor(position.z - HALF_WIDTH + EPSILON); z <= Math.floor(position.z + HALF_WIDTH - EPSILON); z++) {
        for (let y = Math.floor(position.y + EPSILON); y <= Math.floor(position.y + HEIGHT - EPSILON); y++) {
          const block = geometryBlockAt({ x, y, z })
          if (isWater(block) && Number.isInteger(block.metadata) && block.metadata > 0 && block.metadata < 8) return true
        }
      }
    }
  } catch { return false }
  return false
}

function settledInWater (state, { waterAt, geometryBlockAt, allowWater }) {
  if (!allowWater) return false
  if (Math.abs(state.velocity.y) >= 0.08 || waterAt(state.position) === null) return false
  const speed = Math.hypot(state.velocity.x, state.velocity.z)
  if (speed < 0.006) return true
  return speed < 0.15 && flowingWaterAt(geometryBlockAt, state.position)
}

module.exports = { flowingWaterAt, settledInWater }
