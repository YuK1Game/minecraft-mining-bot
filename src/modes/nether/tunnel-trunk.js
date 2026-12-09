'use strict'

// The cells dug on earlier trips are the way as far as they lead toward the goal.
//
// The tunnel's search (tunnel-path.js) looks a dozen steps ahead and counts the way left along the ground as east
// plus south, so a step east and a step south are worth the same to it. Live 2026-12-10 00:58:29 JST: the bricks seen
// at (1976, 69, 2105) had become the goal in place of the seed's (1960, 2104); back from a death the Bot stood at
// the corner of its tunnel (1960, 114, 1480) with 560 m of it leading south, the chunk ahead not yet received, and
// the search answered sixteen cells east and then south: a second tunnel beside the first, a block every second and a
// half (「溶岩を確かめながら要塞へ向かう地下通路を掘ります（要塞まで約 626m・Y114）」), on 146 uses of stone pickaxe.
// So before any cell is searched for, the dug cells themselves are read as a graph: from the cell the Bot stands in,
// over neighbouring feet cells of its own tunnel, to the one from which the least is left. That way is walked when it
// is quicker than digging the difference (a dug cell is walked in about a quarter of the time a new one is opened):
// the old tunnel from its corner, yes; six hundred metres back from the head of a new one that is nearly through, no.
// A stretch that stood open before the tunnel came was never dug, so it is not on record: near the Bot, where the
// terrain is received, cells that stand open with a floor join the dug ones, up to BRIDGE of them in a row (the gate's
// own cell and the way to the stairs' mouth, a cave the tunnel crossed). The way always ends on a dug cell.
const { key } = require('./tunnel-cells')

const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]]
const MIN_GAIN = 16 // less than this nearer is the search's own business
const DIG_PER_WALK = 4 // cells walked in the time one is opened
const BRIDGE = 12
const BRIDGE_NEAR = 32 // open cells are read only this near the Bot

// Feet cells of the tunnel on record: dug, the cell over it dug, the one under it not.
function feetCells (dug) {
  const out = new Map()
  for (const text of dug) {
    const [x, y, z] = text.split(',').map(Number)
    if (!dug.has(`${x},${y + 1},${z}`) || dug.has(`${x},${y - 1},${z}`)) continue
    out.set(text, { x, y, z })
  }
  return out
}

// `left(p)`: what is left from a cell. `standable(p)`: the cell stands open with a floor (received terrain), or
// nothing for the dug cells alone. Returns the cells after `at` on the way to the best cell of the dug tunnel, or []
// when no dug way from here is worth its walk.
function trunkWay (dug, at, left, standable = null) {
  if (!(dug instanceof Set) || !dug.size || !at) return []
  const cells = feetCells(dug)
  const start = { p: { x: at.x, y: at.y, z: at.z }, from: null, steps: 0, bare: 0 }
  const seen = new Map([[key(at), start]])
  const queue = [start]
  const here = left(at)
  let best = null, bestWorth = 0
  for (let i = 0; i < queue.length; i++) {
    const node = queue[i]
    for (const [dx, dz] of DIRS) for (const dy of [0, 1, -1]) {
      const x = node.p.x + dx, y = node.p.y + dy, z = node.p.z + dz
      const k = `${x},${y},${z}`
      if (seen.has(k)) continue
      const own = cells.get(k)
      if (!own && !(standable && node.bare < BRIDGE && Math.abs(x - at.x) <= BRIDGE_NEAR && Math.abs(z - at.z) <= BRIDGE_NEAR && standable({ x, y, z }))) continue
      const next = { p: own ?? { x, y, z }, from: node, steps: node.steps + 1, bare: own ? 0 : node.bare + 1 }
      seen.set(k, next)
      queue.push(next)
      if (!own) continue
      const gain = here - left(next.p)
      const worth = gain * DIG_PER_WALK - next.steps
      if (gain >= MIN_GAIN && worth > bestWorth) { best = next; bestWorth = worth }
    }
  }
  const path = []
  for (let node = best; node && node.from; node = node.from) path.unshift(node.p)
  return path
}

module.exports = { trunkWay, feetCells, MIN_GAIN, DIG_PER_WALK, BRIDGE }
