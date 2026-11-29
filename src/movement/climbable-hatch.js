'use strict'

const { placementSupportOk } = require('../quarry/storage/storage-site-terrain')
const WOOD = /^minecraft:(?:trapdoor|(?:oak|spruce|birch|jungle|acacia|dark_oak|mangrove|cherry|pale_oak|bamboo|crimson|warped)_trapdoor)$/
const FACING = [5, 4, 3, 2] // Bedrock hinge west/east/north/south -> exposed ladder face
const NORMAL = { 2: [0, -1], 3: [0, 1], 4: [-1, 0], 5: [1, 0] }
const value = n => n?.value ?? n

// The sole extension above a dry ladder is its aligned, received open wooden
// hatch. Closed, unreceived, misaligned or waterlogged hatches are never rungs.
function climbableHatch (getBlock, at) {
  const block = getBlock(at.x, at.y, at.z), props = block?.properties ?? {}
  const direction = value(props.direction), half = value(props.upside_down_bit), open = value(props.open_bit)
  if (block?.known !== true || !WOOD.test(block.name ?? '') || block.extra?.length || ![true, 1].includes(open) || ![false, true, 0, 1].includes(half) || !Number.isInteger(direction) || direction < 0 || direction > 3) return null
  const face = FACING[direction], rung = getBlock(at.x, at.y - 1, at.z)
  if (rung?.known !== true || rung.name !== 'minecraft:ladder' || rung.extra?.length || value(rung.properties?.facing_direction) !== face) return null
  const [dx, dz] = NORMAL[face], supportPosition = { x: at.x - dx, y: at.y, z: at.z - dz }, support = getBlock(supportPosition.x, supportPosition.y, supportPosition.z)
  if (!placementSupportOk(support) || !placementSupportOk(getBlock(supportPosition.x, supportPosition.y - 1, supportPosition.z))) return null
  return { position: { ...at }, face, supportPosition, support, block, hatch: true }
}

module.exports = { climbableHatch }
