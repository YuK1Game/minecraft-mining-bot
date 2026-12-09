'use strict'

// What a cell of the Bot's nether tunnel must be before it is opened (fortress-tunnel.js digs by it, tunnel-path.js
// searches by it): every cell to open and its six neighbours received and free of lava, fire and magma, nothing that
// falls over an opened cell, and a solid floor under the feet. A cell not yet received is `unknown`, never open:
// the floor too (until 2026-12-09 an unreceived floor was answered `floor` and the cell was given up for good).
const key = p => `${p.x},${p.y},${p.z}`
const LAVA = /lava|fire|magma/
const FALLS = /^minecraft:(?:gravel|sand|red_sand|.*concrete_powder|anvil|pointed_dripstone)$/
const AIR = /^minecraft:(?:air|cave_air|void_air)$/
const isAir = b => b?.known === true && AIR.test(b.name ?? '') && !b.extra?.length
const SIDES = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]

function cellIssue (getBlock, p) {
  const b = getBlock(p.x, p.y, p.z)
  if (b?.known !== true) return 'unknown'
  if (LAVA.test(b.name ?? '') || b.extra?.some(layer => /lava|water/.test(layer?.name ?? ''))) return 'lava'
  for (const [dx, dy, dz] of SIDES) {
    const n = getBlock(p.x + dx, p.y + dy, p.z + dz)
    if (n?.known !== true) return 'unknown'
    if (LAVA.test(n.name ?? '') || n.extra?.some(layer => /lava/.test(layer?.name ?? ''))) return 'lava'
  }
  const above = getBlock(p.x, p.y + 1, p.z)
  if (FALLS.test(above?.name ?? '')) return 'falling'
  return null
}

const floorOk = b => b?.known === true && b.boundingBox === 'block' && !LAVA.test(b.name ?? '') && !b.extra?.length

// The cells a move from `at` to `next` opens, and the floor it stands on.
function stepCells (at, next) {
  if (next.y < at.y) return { open: [next, { ...next, y: next.y + 1 }, { ...next, y: next.y + 2 }], floor: { ...next, y: next.y - 1 } }
  if (next.y > at.y) return { open: [{ ...at, y: at.y + 2 }, next, { ...next, y: next.y + 1 }], floor: { ...next, y: next.y - 1 } }
  return { open: [next, { ...next, y: next.y + 1 }], floor: { ...next, y: next.y - 1 } }
}

function checkStep (getBlock, at, next) {
  const { open, floor } = stepCells(at, next)
  const under = getBlock(floor.x, floor.y, floor.z)
  if (under?.known !== true) return { ok: false, why: 'unknown' }
  if (!floorOk(under)) return { ok: false, why: 'floor' }
  for (const p of open) {
    const why = cellIssue(getBlock, p)
    if (why) return { ok: false, why }
  }
  return { ok: true, open }
}

module.exports = { key, cellIssue, floorOk, stepCells, checkStep, isAir, LAVA, FALLS }
