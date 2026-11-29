'use strict'

const LEFT = { north: 'west', west: 'south', south: 'east', east: 'north' }
const OPPOSITE = { north: 'south', south: 'north', east: 'west', west: 'east' }
const GEOMETRIC = { east: 'north', south: 'east', west: 'south', north: 'west' }
const val = n => n?.value ?? n
const bit = n => [true, 1].includes(val(n)) ? 1 : [false, 0].includes(val(n)) ? 0 : null

// The pinned Bedrock registry exposes one static door box for every state.
// Read both received halves instead: the lower half owns direction/open,
// and the upper half owns the hinge. This never opens a door in the world.
function hingedDoorShape (getBlock, at) {
  const raw = getBlock(at.x, at.y, at.z)
  if (!/^minecraft:[a-z_]+_door$/.test(raw?.name ?? '')) return null
  const kind = raw.name === 'minecraft:iron_door' ? 'Iron door' : 'Wooden door'
  const upper = bit(raw.properties?.upper_block_bit)
  if (upper == null) throw new Error(`${kind} half is unreceived`)
  const lower = upper ? getBlock(at.x, at.y - 1, at.z) : raw
  const top = upper ? raw : getBlock(at.x, at.y + 1, at.z)
  if ([lower, top].some(b => b?.known !== true || b.name !== raw.name || b.extra?.length) || bit(lower.properties?.upper_block_bit) !== 0 || bit(top.properties?.upper_block_bit) !== 1) throw new Error(`${kind} assembly is unreceived`)
  const facing = GEOMETRIC[val(lower.properties?.['minecraft:cardinal_direction'])], open = bit(lower.properties?.open_bit), hinge = bit(top.properties?.door_hinge_bit)
  if (!LEFT[facing] || open == null || hinge == null) throw new Error(`${kind} orientation is unreceived`)
  const side = open ? hinge ? OPPOSITE[LEFT[facing]] : LEFT[facing] : OPPOSITE[facing], width = 3 / 16
  return [{ west: [0, 0, 0, width, 1, 1], east: [1 - width, 0, 0, 1, 1, 1], north: [0, 0, 0, 1, 1, width], south: [0, 0, 1 - width, 1, 1, 1] }[side]]
}

const ironDoorShape = (getBlock, at) => getBlock(at.x, at.y, at.z)?.name === 'minecraft:iron_door' ? hingedDoorShape(getBlock, at) : null

module.exports = { ironDoorShape, hingedDoorShape }
