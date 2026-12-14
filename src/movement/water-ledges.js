'use strict'

// Ledges a swimmer can climb onto, measured from the water surface and not
// from the feet. A body that is not swimming sinks: live 2026-11-18 16:44-17:03
// JST, in a lake two blocks deep the feet stood on the bottom at y=61, the top
// water block was y=62 and the sand shore 1.7 m away was a standing cell at
// y=63. The search looked only at the feet cell's level and the one above
// (61, 62), so it said 「5マス以内に上がれる岸が見つかりません」 160 times in 19
// minutes while the long travel and the return to the base could not start.
// - The surface is the highest water cell of the swimmer's own column, at most
//   DEPTH cells above the feet (deeper water has no ledge here).
// - A ledge is a received solid floor that is not water, with two received
//   empty dry cells above it, standing at the surface level or one above (and,
//   for a body bobbing above the top water block, one above its feet cell).
// Water: the cell's block or its second layer (wet-cell.js): a seagrass cell is water, not a ledge.
const { water } = require('./wet-cell')
const { upperSlab } = require('../modes/low-block')
const WATER_NAME = /water/

const REACH = 5.5
const MAX_EXIT_REACH = 6
const DEPTH = 8

// The column whose water the body is in: its own (water at the feet or one
// below), or one its 0.6-wide body reaches into with water at the feet's
// level. A body on a dry cell at the water's edge is pulled about by the
// water beside it: the server's feet bob, no walk, landing or pillar step is
// accepted, and the own column says "dry" (live 2026-11-19 14:53-15:03 JST:
// feet (-4928.77, 61, -4967.30) on dirt, water in the columns west and north,
// isInWater true; the dig-and-stack route was planned about 60 times in ten
// minutes and no water exit ran).
const HALF = 0.3
// The water of a watered lower slab (the Waterguard's defensive roof) lies inside the slab, under feet standing on its
// top or on the dry slab beside it at the same height: no water the body is in (waterlogged-slab.js wetLowerSlab).
const underFeet = (block, y, feet) => block?.known === true && /_slab$/.test(block.name ?? '') && !/double/.test(block.name ?? '') &&
  !upperSlab(block) && !WATER_NAME.test(block.name ?? '') && feet.y >= y + 0.5 - 1e-3
const wetAround = (block, y, feet) => water(block) && !underFeet(block, y, feet)
function wetColumn (getBlock, feet) {
  if (!feet || ![feet.x, feet.y, feet.z].every(Number.isFinite)) return null
  const x = Math.floor(feet.x), y = Math.floor(feet.y + 0.2), z = Math.floor(feet.z)
  if (wetAround(getBlock(x, y, z), y, feet)) return { x, y, z, own: true }
  // The cell below counts only when the body can sink into it: water in the second layer of a solid block
  // (a waterlogged top slab or stairs of a floor) lies under the block's top face, not around the feet
  // (live 2026-12-02 10:00-13:00 JST: on the waterlogged slab floor of the waterguard base, every trip was
  // refused with 「水から上がれないため、長距離移動を始めません」 for three hours while the server said dry).
  const below = getBlock(x, y - 1, z)
  if (water(below) && !(below?.boundingBox === 'block' && !WATER_NAME.test(below?.name ?? ''))) return { x, y: y - 1, z, own: true }
  for (const [dx, dz] of [[-HALF, 0], [HALF, 0], [0, -HALF], [0, HALF], [-HALF, -HALF], [HALF, -HALF], [-HALF, HALF], [HALF, HALF]]) {
    const cx = Math.floor(feet.x + dx), cz = Math.floor(feet.z + dz)
    if ((cx !== x || cz !== z) && wetAround(getBlock(cx, y, cz), y, feet)) return { x: cx, y, z: cz, own: false }
  }
  return null
}

// y of the highest water cell in the column of the water the body is in; null
// when the body is not in water or the water goes on above DEPTH cells.
function surface (getBlock, feet, depth = DEPTH) {
  const column = wetColumn(getBlock, feet)
  if (!column) return null
  let y = column.y
  for (let i = 0; i < depth; i++) { if (!water(getBlock(column.x, y + 1, column.z))) return y; y += 1 }
  return null
}

// The exit tape aims at the centre of an integer cell. A bobbing swimmer
// may already be too high to step down to a nearby bank.
function withinExitRange (feet, top, cell) {
  return Math.hypot(cell.x + 0.5 - feet.x, cell.z + 0.5 - feet.z) <= MAX_EXIT_REACH &&
    cell.y - Math.max(feet.y, top) <= 1.6 && cell.y - feet.y >= -0.6
}

// Put geometrically plausible exits before other received banks so that
// impossible ones cannot fill the bounded player and relay previews. Retain
// the others in order: the tape still checks its own up-to-date origin.
function ledges (getBlock, feet, { reach = REACH, toward = null } = {}) {
  const top = surface(getBlock, feet)
  if (top === null) return []
  const own = wetColumn(getBlock, feet).own
  const fx = Math.floor(feet.x), fy = Math.floor(feet.y + 0.2), fz = Math.floor(feet.z)
  const span = Math.ceil(reach - 0.5), out = [], later = []
  for (let dx = -span; dx <= span; dx++) {
    for (let dz = -span; dz <= span; dz++) {
      // The own cell is a ledge only for a body that reaches into water from a dry cell.
      if ((!dx && !dz && own) || Math.hypot(dx, dz) > reach) continue
      for (let y = top; y <= Math.max(top, fy) + 1; y++) {
        const x = fx + dx, z = fz + dz
        const floor = getBlock(x, y - 1, z), body = getBlock(x, y, z), head = getBlock(x, y + 1, z)
        if (floor?.known !== true || floor.boundingBox !== 'block' || water(floor)) continue
        if ([body, head].some(cell => cell?.known !== true || cell.boundingBox !== 'empty' || water(cell) || /lava/.test(cell.name ?? ''))) continue
        const list = withinExitRange(feet, top, { x, y, z }) ? out : later
        list.push({ x: x + 0.5, y, z: z + 0.5 })
      }
    }
  }
  const order = (a, b) => Math.hypot(a.x - feet.x, a.z - feet.z) - Math.hypot(b.x - feet.x, b.z - feet.z) ||
    (toward ? Math.hypot(toward.x - a.x, toward.z - a.z) - Math.hypot(toward.x - b.x, toward.z - b.z) : 0)
  return out.sort(order).concat(later.sort(order))
}

// A missing cell is not evidence of a dry landing. All cells intersecting
// the body must be received; at least the column under the feet must support it.
function observedDryStand (getBlock, feet) {
  if (!feet || ![feet.x, feet.y, feet.z].every(Number.isFinite) || wetColumn(getBlock, feet)) return false
  const floor = getBlock(Math.floor(feet.x), Math.floor(feet.y - 0.01), Math.floor(feet.z))
  if (floor?.known !== true || floor.boundingBox !== 'block' || /lava|fire|magma/.test(floor.name ?? '')) return false
  for (let x = Math.floor(feet.x - HALF + 0.001); x <= Math.floor(feet.x + HALF - 0.001); x++) {
    for (let z = Math.floor(feet.z - HALF + 0.001); z <= Math.floor(feet.z + HALF - 0.001); z++) {
      for (let y = Math.floor(feet.y + 0.001); y <= Math.floor(feet.y + 1.8 - 0.001); y++) {
        const cell = getBlock(x, y, z)
        if (cell?.known !== true || wetAround(cell, y, feet) || /lava|fire/.test(cell.name ?? '')) return false
      }
    }
  }
  return true
}

module.exports = { observedDryStand, wetColumn, surface, ledges, withinExitRange, REACH, DEPTH }
