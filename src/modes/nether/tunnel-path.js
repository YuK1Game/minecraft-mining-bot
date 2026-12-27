'use strict'

// The way of the nether tunnel, searched a dozen steps ahead before the first cell is opened.
//
// Until 2026-12-09 the tunnel chose one step at a time: the cell toward the goal, else a cell to the side, and a cell
// that failed its check was refused for good. Round a lava pocket that grew a rule a day: a step away, 32 steps back
// along the dug cells, the level raised by ten three times, the raise not twice from one cell, the refusals dropped
// by the gate. After two days the tunnel stood 65 m from the gate: at Y49 and again at Y59-69 the rock ends in a
// cavern with no floor ((1940, 49, 1492) and (1944, 67, 1522), live 18:52-18:57 JST), and the cells round it were
// all refused on earlier trips, so every raise ended on the cell it began at.
// Here the cells are searched instead (weighted A*): from the feet, over every step the tunnel's rule allows
// (tunnel-cells.js: level, a stair up, a stair down, in four directions), for a cell AHEAD nearer the goal, where
// "nearer" counts the way along the ground and the way left to the tunnel's level. Rock to dig costs a little, a cell
// that stands open without the Bot having dug it costs more (it is seen there), so the way stays in the rock, climbs
// or goes round where the rock ends, and uses the cells dug on an earlier trip. Nothing is refused for good: the next search
// reads the blocks again. With no cell nearer in reach the answer is an empty way and the count of what closed it.
const { checkStep, isAir, key, floorOk } = require('./tunnel-cells')

const AHEAD = 12
const REACH = 28
const BUDGET = 2500
const WEIGHT = 2
const DIG_COST = 0.35
const OPEN_COST = 1.25 // a cell
const MIN_Y = 34 // the lava sea's surface is Y31
const MAX_Y = 119 // the bedrock roof begins at Y123
const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]]

// A few cells left by mining an ore seam can be sealed on all sides.
// Stop as soon as the space grows, or an enclosing face is unconfirmed.
const FACES = [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0], [0, -1, 0]]
function sealedPocket (get, start, dug) {
  const queue = [start], seen = new Set([key(start)])
  for (const p of queue) {
    for (const [dx, dy, dz] of FACES) {
      const x = p.x + dx, y = p.y + dy, z = p.z + dz, id = [x, y, z].join()
      if (seen.has(id)) continue
      const block = get(x, y, z)
      if (floorOk(block)) continue
      if (!isAir(block)) return false
      if (dug?.has(id)) continue
      if (queue.length >= 4) return false
      queue.push({ x, y, z })
      seen.add(id)
    }
  }
  return true
}

// A two-block cut through rock can still open the side of a cavern
// at eye height. Leave a wall between archers and the new route.
function exposedEdge (get, p, dug) {
  const exposed = (x, y, z) => isAir(get(x, y, z)) && !dug?.has(`${x},${y},${z}`) && !sealedPocket(get, { x, y, z }, dug)
  if (exposed(p.x, p.y + 2, p.z)) return true
  for (const [dx, dz] of DIRS) {
    if (exposed(p.x + dx, p.y + 1, p.z + dz) || exposed(p.x + dx, p.y, p.z + dz)) return true
  }
  return false
}

// A small binary heap of [f, node].
function heap () {
  const rows = []
  const up = i => { while (i > 0) { const p = (i - 1) >> 1; if (rows[p][0] <= rows[i][0]) break; [rows[p], rows[i]] = [rows[i], rows[p]]; i = p } }
  const down = i => {
    for (;;) {
      const l = 2 * i + 1, r = l + 1
      let m = i
      if (l < rows.length && rows[l][0] < rows[m][0]) m = l
      if (r < rows.length && rows[r][0] < rows[m][0]) m = r
      if (m === i) return
      ;[rows[m], rows[i]] = [rows[i], rows[m]]; i = m
    }
  }
  return {
    get size () { return rows.length },
    push (f, node) { rows.push([f, node]); up(rows.length - 1) },
    pop () { const top = rows[0], last = rows.pop(); if (rows.length) { rows[0] = last; down(0) } return top[1] }
  }
}

// The way left from `p`: along the ground to the goal, and up or down to the tunnel's level.
const left = (p, goal, level) => Math.abs(goal.x - p.x) + Math.abs(goal.z - p.z) + Math.abs(p.y - level)

// Whether a feet cell of the way stands on `c`: a step of the way being searched (the last few before `node`), or a
// cell of the tunnel on record. Such a block is a floor and is not opened as the headroom of a lower step: stairs
// that turn back under themselves are a way down only. Live 2026-12-10 the stairs to the warped forest went
// (1944, 92, 1811) → (1944, 91, 1812) → (1944, 90, 1811); on the walk back the upper step had no floor, and the
// Bot stood under it for forty minutes. One under a step of stairs is no better: from the new cell the step above is
// two up.
const BACK = 8
function standsOn (c, node, dug) {
  // A cell of the tunnel itself that stands shut again (a block set down in it) was no floor.
  if (dug?.has(`${c.x},${c.y},${c.z}`)) return false
  if (dug?.has(`${c.x},${c.y + 1},${c.z}`) && dug.has(`${c.x},${c.y + 2},${c.z}`)) return true
  for (let a = node, i = 0; a && i < BACK; a = a.from, i++) if (a.p.x === c.x && a.p.z === c.z && a.p.y === c.y + 1) return true
  return false
}

// The opposite of standsOn: the current world still shows rock where
// this path will already have cleared its feet, head or stair headroom.
function floorOpened (p, node) {
  let after = p
  for (let a = node; a; after = a.p, a = a.from) {
    if (a.p.x !== p.x || a.p.z !== p.z) continue
    const rise = p.y - a.p.y
    if (rise === 1 || rise === 2 || (rise === 3 && (after.y > a.p.y || a.from?.p.y > a.p.y))) return true
  }
  return false
}

// Feet cells from `at` (not included) to a cell `ahead` nearer `goal` ({x, z}) at `level`, or as near as the search
// came. `dug` holds the keys of the tunnel's own cells, `blocked(p)` says a cell is left out for now, `openCost` is
// what a cell standing open costs (none by the fortress, where the open space is where the way leads).
// Returns { path, reached, searched, why: { floor, lava, falling, unknown }, gain }.
function findPath (getBlock, at, goal, { level, dug = null, blocked = null, allowStep = null, ahead = AHEAD, reach = REACH, budget = BUDGET, minY = MIN_Y, maxY = MAX_Y, openCost = OPEN_COST, returning = false } = {}) {
  const ox = at.x - 64, oz = at.z - 64
  const id = (x, y, z) => ((x - ox) << 14) | (y << 7) | (z - oz)
  // One read a block: the checks of neighbouring steps ask for the same cells again and again.
  const seen = new Map()
  const get = (x, y, z) => {
    if (y < 0 || y > 127) return getBlock(x, y, z)
    const k = id(x, y, z)
    let b = seen.get(k)
    if (b === undefined) { b = getBlock(x, y, z) ?? null; seen.set(k, b) }
    return b
  }
  const why = { floor: 0, lava: 0, falling: 0, unknown: 0, undercut: 0 }
  const h0 = left(at, goal, level), want = Math.max(0, h0 - ahead)
  // An exact landing must retain its floor even before it is visited.
  const underLanding = c => c.x === goal.x && c.y === level - 1 && c.z === goal.z
  const start = { p: { x: at.x, y: at.y, z: at.z }, k: id(at.x, at.y, at.z), g: 0, h: h0, from: null, closed: false }
  const nodes = new Map([[start.k, start]])
  const open = heap()
  open.push(WEIGHT * h0, start)
  let best = start, reached = null, searched = 0
  while (open.size && searched < budget) {
    const node = open.pop()
    // A cell found again by a cheaper way left its first entry in the heap: only the entry on record is searched from.
    if (node.closed || nodes.get(node.k) !== node) continue
    node.closed = true
    searched++
    if (node.h < best.h || node.h === best.h && node.g < best.g) best = node
    if (node.h <= want) { reached = node; break }
    for (const [dx, dz] of DIRS) for (const dy of [0, 1, -1]) {
      const n = { x: node.p.x + dx, y: node.p.y + dy, z: node.p.z + dz }
      if (n.y < minY && dy <= 0 || n.y > maxY && dy >= 0 || Math.abs(n.x - at.x) > reach || Math.abs(n.z - at.z) > reach) continue
      const k = id(n.x, n.y, n.z), old = nodes.get(k)
      if (old?.closed || blocked?.(n)) continue
      const check = checkStep(get, node.p, n)
      if (!check.ok) { why[check.why] = (why[check.why] ?? 0) + 1; continue }
      if (allowStep && !allowStep(get, node.p, n, check.open)) continue
      if (floorOpened(n, node) || check.open.some(c => !isAir(get(c.x, c.y, c.z)) && ((!want && underLanding(c)) || standsOn(c, node, dug)))) { why.undercut = (why.undercut ?? 0) + 1; continue }
      // Rock to dig, and cells that stand open without the Bot having dug them (a cave, the ground's surface): there
      // it is seen and shot at, so a trench along a cave's floor is no tunnel either.
      let digs = 0, bare = 0
      for (const c of check.open) { if (!isAir(get(c.x, c.y, c.z))) digs++; else if (!dug?.has(key(c))) bare++ }
      const side = !returning && openCost && exposedEdge(get, n, dug) ? 4 : 0
      const g = node.g + 1 + digs * DIG_COST + (bare + side) * openCost
      if (old && old.g <= g) continue
      const next = { p: n, k, g, h: left(n, goal, level), from: node, closed: false }
      nodes.set(k, next)
      open.push(g + WEIGHT * next.h, next)
    }
  }
  const end = reached ?? (best.h < h0 ? best : null)
  const path = []
  for (let node = end; node && node.from; node = node.from) path.unshift(node.p)
  return { path, reached: Boolean(reached), searched, why, gain: end ? h0 - end.h : 0 }
}

module.exports = { findPath, left, standsOn, exposedEdge, AHEAD, REACH, BUDGET, MIN_Y, MAX_Y }
