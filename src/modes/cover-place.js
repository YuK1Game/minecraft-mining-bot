'use strict'

// One cover block between the Bot and an archer (player-cover.js `wallUp`), placed through the scaffold ports.
// The plain placement picks one face; beside a drop or over air it was refused every time and the Bot laid
// 「間にブロックを 0 個」 three times with 133 cobblestone carried, shot from 16 to 0 by a skeleton 5.8 m south
// (live 2026-12-09 14:57:49-14:59:03 JST, (15343-15346, 71-73, 11519-11522)).
// - A cell that already holds a block is wall already.
// - Else the plain placement, then the bridge's placement against the block under it or any side,
//   then a block under it first when that is received air.
const solidAt = (ports, at) => { try { const found = ports.block(at.x, at.y, at.z); return found?.known === true && found.boundingBox === 'block' } catch { return false } }
const airAt = (ports, at) => { try { const found = ports.block(at.x, at.y, at.z); return found?.known === true && found.boundingBox !== 'block' } catch { return false } }

async function placeCover (ports, cell, { stop = () => false } = {}) {
  if (solidAt(ports, cell)) return true
  if (await ports.place(cell, { any: true }) === true) return true
  if (stop()) return false
  if (typeof ports.bridge !== 'function') return false
  if (await ports.bridge(cell, cell) === true) return true
  const under = { x: cell.x, y: cell.y - 1, z: cell.z }
  if (stop() || !airAt(ports, under)) return false
  if (await ports.bridge(under, under) !== true || stop()) return false
  return await ports.bridge(cell, cell) === true
}

module.exports = { placeCover }
