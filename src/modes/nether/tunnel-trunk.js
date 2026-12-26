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
// A short break in the record is taken as passed, read or not: the tunnel was dug through it, so the Bot walked it.
// Without that the record's far side was not seen from the corner at all. Live
// 2026-12-10 03:09 JST, the first trip with this file: the old tunnel (x 1960) has breaks of one and two cells at
// z 1481, 1539-1540, 1692 and seven more (a pocket's feet cell or head cell that stood open), the one at z 1539 lay
// 59 m from the corner, so its 560 m counted as 58, and the Bot walked the second tunnel (x 1976, breaks from z 1645)
// to its end 336 m short of the fortress and dug on from there.
const { key } = require('./tunnel-cells')

const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]]
const MIN_GAIN = 16 // less than this nearer is the search's own business
const DIG_PER_WALK = 4 // cells walked in the time one is opened
const BRIDGE = 12
const BRIDGE_NEAR = 32 // open cells are read only this near the Bot
const GAP = 6 // cells of a break in the record taken as passed where the terrain is not read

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
const trunkWay = (dug, at, left, standable = null) => trunkSearch(dug, at, left, standable).path

// The same, with the cells the search came to (`seen`, by key): `rejoinCell` asks only for cells it did not.
function trunkSearch (dug, at, left, standable = null) {
  if (!(dug instanceof Set) || !dug.size || !at) return { path: [], seen: new Map() }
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
    // Past a break in the record, straight on. Near the Bot as well as far from it: taken as passed only where the
    // terrain was not read, a break whose cells do not stand open with a floor was a way on from 34 blocks off and
    // none from 26, and the Bot walked eight cells toward it and eight back, every three seconds (live 2026-12-10
    // 03:22-03:27 JST in the second tunnel, between (1976, 114, 1747) and (1976, 111, 1755)). The step over such a
    // break is the walk's own to plan, or the search's (fortress-tunnel.js `rejoinCell`).
    if (!cells.has(key(node.p))) continue
    for (const [dx, dz] of DIRS) {
      if ([0, 1, -1].some(dy => cells.has(`${node.p.x + dx},${node.p.y + dy},${node.p.z + dz}`))) continue
      for (let n = 2; n <= GAP + 1; n++) {
        const x = node.p.x + dx * n, z = node.p.z + dz * n
        const own = [0, 1, -1].map(dy => cells.get(`${x},${node.p.y + dy},${z}`)).find(Boolean)
        if (!own) continue
        if (seen.has(key(own))) break
        const next = { p: own, from: node, steps: node.steps + n, bare: 0 }
        seen.set(key(own), next)
        queue.push(next)
        const gain = here - left(own)
        const worth = gain * DIG_PER_WALK - next.steps
        if (gain >= MIN_GAIN && worth > bestWorth) { best = next; bestWorth = worth }
        break
      }
    }
  }
  const path = []
  for (let node = best; node && node.from; node = node.from) path.unshift(node.p)
  return { path, seen }
}

// The cell of the dug way the search leads to when that way is not walked from here: its first cell shut (a block
// set down against a ghast, gravel fallen in), its walk refused, or the Bot knocked off it. A few cells on along the
// way, or, standing beside it with no way onto it, the nearest of its cells from which it leads on. Without this the
// search led to the fortress from wherever the Bot stood: knocked off its stairs by the gate under a ghast's fire it
// dug new stairs beside the old ones, on the one pickaxe it had come back with (live 2026-12-10 03:19-03:21 JST,
// (1934, 74-77, 1461-1466); the record by the gate holds four stairs side by side from such trips).
const REJOIN = 8
function rejoinCell (dug, at, way, left, standable = null, seen = null) {
  if (way.length) return way[Math.min(way.length, REJOIN) - 1]
  if (!(dug instanceof Set) || !dug.size || !at) return null
  const far = p => Math.abs(p.x - at.x) + Math.abs(p.y - at.y) + Math.abs(p.z - at.z)
  // Cells the search from here came to lead no farther than it did: only the ones it had no way to are asked.
  const beside = [...feetCells(dug).values()]
    .filter(p => Math.abs(p.x - at.x) <= REJOIN && Math.abs(p.y - at.y) <= REJOIN && Math.abs(p.z - at.z) <= REJOIN && far(p) > 0 && !seen?.has(key(p)))
    .sort((a, b) => far(a) - far(b)).slice(0, 2)
  for (const p of beside) if (trunkWay(dug, p, left, standable).length) return p
  return null
}

// The search has gone down a parallel passage. Walking the graph would
// start by revisiting the very junction that just sent us back. Look for
// a short, received connection to a much longer run heading forward.
function parallelJoin (dug, at, way, left, standable) {
  const here = left(at)
  if (way.length < 4 * REJOIN || left(way[REJOIN - 1]) <= here) return null
  let best = null, shortest = 3 * REJOIN + 1
  for (let i = 2 * REJOIN; i + 2 * REJOIN < way.length; i++) {
    const p = way[i]
    const d = Math.abs(at.x - p.x) + Math.abs(at.z - p.z) + Math.abs(at.y - p.y)
    if (!d || d >= shortest || i < 2 * d || Math.abs(p.y - at.y) > 2 ||
        left(way[i + REJOIN]) >= left(p) || left(way[i - REJOIN]) < left(p) ||
        !dug.has(key(p)) || !standable(p)) continue
    best = p
    shortest = d
  }
  return best
}

module.exports = { trunkWay, trunkSearch, rejoinCell, parallelJoin, feetCells, MIN_GAIN, DIG_PER_WALK, BRIDGE, GAP, REJOIN }
