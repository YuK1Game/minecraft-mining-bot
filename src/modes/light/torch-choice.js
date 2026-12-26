'use strict'

// Where the next torch goes: the dark cell, among those the Bot can walk to now, with the most dark cells round it.
// A torch lights 13 cells along the ground; a cell with dark all round it wastes none of that on ground already lit.
// A dark cell under a roof counts three times: it is where mobs spawn by day.
const RANGE = 11, COVERED = 3, MAX_CANDIDATES = 160

function chooseTorchCell (dark, feet, { walk = 16, rested = null, range = RANGE, spots = dark } = {}) {
  if (!feet || !dark?.length) return null
  const away = cell => Math.hypot(cell.x + 0.5 - feet.x, cell.y - feet.y, cell.z + 0.5 - feet.z)
  let candidates = spots.filter(cell => cell.torch && away(cell) <= walk && !rested?.(cell))
  if (!candidates.length) return null
  if (candidates.length > MAX_CANDIDATES) { const every = Math.ceil(candidates.length / MAX_CANDIDATES); candidates = candidates.filter((_, i) => i % every === 0) }
  let best = null
  for (const cell of candidates) {
    let score = 0
    for (const other of dark) {
      if (Math.abs(other.x - cell.x) + Math.abs(other.y - cell.y) + Math.abs(other.z - cell.z) <= range) score += other.covered ? COVERED : 1
    }
    const far = away(cell)
    if (!best || score > best.score || (score === best.score && far < best.far)) best = { cell, score, far }
  }
  return best.cell
}

module.exports = { chooseTorchCell, RANGE }
