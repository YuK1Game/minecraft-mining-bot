'use strict'

// A door cell, read from received blocks only. The one place that says what a door is and when it stands open:
// the house's door click (modes/house/house-door.js) and the route that digs and stacks (build-route.js) read it.
// Bedrock keeps a door's open_bit in its lower half; the upper half's bit is not updated (real Realm 2026-11-23
// 16:20 JST, the house door at (9880, 65..66, 10144): lower open_bit 1, upper open_bit 0, the door standing open).
// Iron doors and trapdoors are never automatic hand-click targets. An iron
// door already opened by its button can still be a received passage cell.
const DOOR = /^minecraft:[a-z_]*door$/
const { ironDoorShape } = require('./iron-door-shape')
const isDoor = block => block?.known === true && DOOR.test(block.name ?? '') && !/iron|trapdoor/.test(block.name)
// An iron door is never a hand-click target, but its received open lower
// half is traversable after the house controller has pressed a button.
const isHingedDoor = block => block?.known === true && DOOR.test(block.name ?? '') && !/trapdoor/.test(block.name)
const isOpen = block => [true, 1].includes(block?.properties?.open_bit)
const upper = block => [true, 1].includes(block?.properties?.upper_block_bit)

// True when (x, y, z) is half of a door that stands open: the body passes it as the walks do. An unreceived half
// says nothing, so it is not open.
function openDoorCell (getBlock, x, y, z) {
  const here = getBlock(x, y, z)
  if (!isHingedDoor(here)) return false
  if (here.name === 'minecraft:iron_door') {
    try { if (!ironDoorShape(getBlock, { x, y, z })) return false } catch { return false }
  }
  if (!upper(here)) return isOpen(here)
  const below = getBlock(x, y - 1, z)
  return isHingedDoor(below) && !upper(below) && isOpen(below)
}

// Lower cell { x, y, z } when the player's feet stand inside a received open hinged door
// (both halves received and open_bit set), or null otherwise.
function openDoorFootCell (getBlock, position) {
  if (!position) return null
  const x = Math.floor(position.x), y = Math.floor(position.y + 1e-6), z = Math.floor(position.z)
  if (!openDoorCell(getBlock, x, y, z)) return null
  const lowerY = upper(getBlock(x, y, z)) ? y - 1 : y
  return openDoorCell(getBlock, x, lowerY, z) && openDoorCell(getBlock, x, lowerY + 1, z) ? { x, y: lowerY, z } : null
}

module.exports = { isDoor, isOpen, openDoorCell, openDoorFootCell }
