'use strict'

// Coarse wide-area route over received terrain (2026-11-14, long travel
// stage 1+: local 16-48 m searches kept failing in the hilly spawn area).
// Columns are searched with A* on standing heights: walkable surface (solid
// received floor, two received passable cells), a water surface (swim, higher
// cost), one-block steps up and drops of up to three. Unreceived terrain is
// never passable; when the goal cannot be reached the best partial path toward
// it (closest reached column) is returned with the unknown frontier, so the
// caller can request terrain there. It only plans; it never moves.

const PASS = /^minecraft:(?:air|cave_air|void_air|short_grass|tall_grass|grass|fern|large_fern|dead_bush|deadbush|dandelion|poppy|blue_orchid|allium|azure_bluet|red_tulip|orange_tulip|white_tulip|pink_tulip|oxeye_daisy|cornflower|lily_of_the_valley|sweet_berry_bush|snow_layer|wildflowers|leaf_litter|short_dry_grass|tall_dry_grass|bush|firefly_bush)$/
const WATER = /^minecraft:(?:flowing_)?water$/
const { terrainHazard } = require('../common/terrain-hazards')
const hazardous = block => terrainHazard(block, { cobweb: true, dripstone: true })
const { skyOver } = require('./open-sky')
// Cover over a stand: a solid block that is not a tree's.
const covers = b => b.boundingBox === 'block' && !/leaves|log|wood/.test(b.name ?? '')

function classify (b) {
  if (!b || b.known !== true) return 'unknown'
  const name = b.name ?? ''
  if (WATER.test(name)) return 'water'
  if (hazardous(b)) return 'hazard'
  // Live 2026-11-14 13:47: the route crossed a tree canopy on its leaves and the
  // bot was stranded up there. Leaves are neither a floor nor passable.
  if (/leaves/.test(name)) return 'leaves'
  if (PASS.test(name) || b.boundingBox === 'empty') return 'pass'
  return b.boundingBox === 'block' ? 'solid' : 'other'
}

function createSurface (getBlock, { minY = -60, maxY = 300, leafFloor = false } = {}) {
  const cache = new Map()
  // Standing heights of a column inside [lo, hi]: feet y with a solid (or water
  // surface) below and two passable received cells. 'unknown' when any scanned
  // cell is unreceived.
  function stands (x, z, lo, hi) {
    const key = `${x},${z},${lo},${hi}`
    if (cache.has(key)) return cache.get(key)
    const out = []
    let unknown = false
    // Keep the upper margin in the terrain witness, but it is not a stand
    // condition. Roll the three-cell window down synchronously; no cached
    // block is carried across a yield, receipt or a different column.
    getBlock(x, hi + 2, z)
    let above = classify(getBlock(x, hi + 1, z))
    let here = hi >= lo ? classify(getBlock(x, hi, z)) : null
    for (let y = hi; y >= lo; y--) {
      const below = classify(getBlock(x, y - 1, z))
      if (above === 'unknown' || here === 'unknown' || below === 'unknown') unknown = true
      if (here === 'pass' && above === 'pass' && (below === 'solid' || below === 'water' || leafFloor && below === 'leaves')) out.push({ y, water: below === 'water', leaves: below === 'leaves' })
      above = here; here = below
    }
    const value = { stands: out, unknown }
    cache.set(key, value)
    return value
  }
  return { stands, clear: () => cache.clear() }
}

// Blocks that ordinary bare-hand or tool mining may carve for a step.
// Plain and frosted ice turn to water when broken: never a dig step.
const NOT_DIGGABLE = /(?:^|:)(?:ice|frosted_ice)$|bedrock|obsidian|barrier|command|structure|reinforced|end_portal|spawner|chest|shulker|barrel|furnace|bed$|_bed$|door|log|leaves|wood|planks/
const SOFT = /dirt|grass_block|gravel|sand|clay|snow|mud|podzol|mycelium|farmland/
function createHeap () {
  const a = []; let seq = 0
  const less = (i, j) => a[i].f < a[j].f || a[i].f === a[j].f && a[i].seq < a[j].seq
  const swap = (i, j) => { const t = a[i]; a[i] = a[j]; a[j] = t }
  return {
    get length () { return a.length },
    push (v) { v.seq = seq++; a.push(v); let i = a.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (!less(i, p)) break; swap(i, p); i = p } },
    pop () {
      const top = a[0], last = a.pop()
      if (a.length) { a[0] = last; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < a.length && less(l, m)) m = l; if (r < a.length && less(r, m)) m = r; if (m === i) break; swap(i, m); i = m } }
      return top
    }
  }
}
function checkCancelled ({ signal, cancelled, terrainObserver }) {
  if (signal?.aborted || cancelled?.()) throw Object.assign(new Error('広域経路の探索を中断しました。'), { name: 'AbortError', code: 'COARSE_ROUTE_CANCELLED' })
  if (terrainObserver && !terrainObserver.current()) throw Object.assign(new Error('探索中に参照した地形が更新されました。'), { code: 'COARSE_ROUTE_STALE' })
}

const DIRECTIONS = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]
const SURFACE_LEVEL = 70
function * coarseSearch ({ getBlock, start, goal, maxNodes = 60000, maxRadius = 320, arriveM = 6, window = 12, allowDig = false, maxDrop = 3, blocked = null, costPolicy = null, surfaceOnly = false, maxMs = Infinity, now = Date.now, faceStairs = false, advanceM = Infinity, signal, cancelled }) {
  const ensure = () => checkCancelled({ signal, cancelled })
  ensure()
  // Live 2026-11-14 12:13: the route led down into a cave to y-33. With
  // surfaceOnly a stand must see the sky (nothing solid above but leaves/logs);
  // covered stands cost five times and may only be entered upward or level, so
  // an underground start climbs back out; the goal counts only on a sky-open
  // stand. How unreceived cells above are read: open-sky.js skyOver.
  const skyCache = new Map()
  const sky = (x, y, z) => { const k = `${x},${y},${z}`; if (skyCache.has(k)) return skyCache.get(k); const open = skyOver(getBlock, x, y, z, covers); skyCache.set(k, open); return open }
  const surface = createSurface(getBlock)
  // A bot already on a canopy may keep walking on leaves until it can get down;
  // a route on the ground never climbs onto leaves.
  const leafSurface = createSurface(getBlock, { leafFloor: true })
  const onLeaves = n => classify(getBlock(n.x, n.y - 1, n.z)) === 'leaves'
  // A carved step may also be cut into the face of a wall (2026-11-14, a ravine):
  // the cell beside its head, perpendicular to the move, is open with the sky
  // above it. A notch through a wall (both sides closed) never qualifies.
  // The side the step comes from also counts (a notch one block deep into a face).
  const openFace = (x, headY, z, dx, dz) => [[dz, dx], [-dz, -dx], [-dx, -dz]].some(([ox, oz]) => classify(getBlock(x + ox, headY, z + oz)) === 'pass' && sky(x + ox, headY - 2, z + oz))
  const sx = Math.floor(start.x), sz = Math.floor(start.z), sy = Math.round(start.y)
  const gx = Math.floor(goal.x), gz = Math.floor(goal.z)
  const h = (x, z) => Math.hypot(gx - x, gz - z)
  const key = (x, y, z) => `${x},${y},${z}`
  // Binary heap on f, ties by insertion order (live 14:42: the linear scan made
  // large searches quadratic).
  const open = createHeap()
  open.push({ x: sx, y: sy, z: sz, g: 0, f: h(sx, sz) })
  const best = new Map([[key(sx, sy, sz), 0]])
  const parent = new Map(), digOf = new Map()
  const frontier = new Set()
  let closest = { x: sx, y: sy, z: sz, d: h(sx, sz) }, expanded = 0, reached = false, surfaced = false, advanced = false
  // Underground start (live 12:13, cave at y-33): the nearest open-sky stand is
  // the first goal; the trip continues from there.
  // Within eight of the goal's level a roofed start is not underground (the pass's overhang): planned again from inside
  // it, the first goal was the nearest open sky, nine nodes back out east, and the trip went back and forth (offline
  // replans on the 2026-12-11 23:55 JST terrain). The floor of a roofed step down is the lower of the start's and six
  // below the goal's level, less two, so a replan from inside the pass keeps its lower stretch (y 74-75).
  // A far goal has no height (the stronghold trip, live 2026-12-11 00:17:53-00:18:28 JST went back and forth at the
  // pass's mouth (15356, 74, 11518) ⇄ (15357, 77, 11523)): the overworld's surface level 70 stands in for it. A start
  // below 62 under a roof is still underground and climbs out first.
  const level = Number.isFinite(goal.y) ? Math.round(goal.y) : SURFACE_LEVEL
  const startCovered = surfaceOnly && !sky(sx, sy, sz) && !(sy >= level - 8)
  const coverFloor = Math.min(sy, level - 6) - 2
  const pop = () => open.pop()
  // Live 2026-11-14 14:42: an 18.6 s search stalled the event loop and the
  // server closed the connection. The search stops at its time budget and the
  // best partial route is used.
  const deadline = now() + maxMs
  let timedOut = false, popped = 0, staleDiscarded = 0
  while (open.length && expanded < maxNodes) {
    // Superseded heap entries are not new expansions and must not spend the
    // node budget. Still yield by pops, including a long run of stale entries.
    if ((popped++ & 31) === 0) { ensure(); if (now() >= deadline) { timedOut = true; break } yield expanded; ensure() }
    const n = pop()
    if (n.g !== best.get(key(n.x, n.y, n.z))) { staleDiscarded++; continue }
    expanded++
    const d = h(n.x, n.z)
    if (d < closest.d && (!surfaceOnly || !startCovered && sky(n.x, n.y, n.z) || startCovered)) closest = { x: n.x, y: n.y, z: n.z, d }
    if (startCovered && expanded > 1 && sky(n.x, n.y, n.z)) { closest = { x: n.x, y: n.y, z: n.z, d }; surfaced = true; break }
    if (d <= arriveM && (!surfaceOnly || sky(n.x, n.y, n.z))) { closest = { x: n.x, y: n.y, z: n.z, d }; reached = true; break }
    // Far enough on: a trip walks only the first nodes of a route and plans again from there. Toward a goal 3.9 km off
    // every plan searched the whole received terrain (2.0-2.5 s offline, the 6 s budget live, then a frontier request and
    // a second plan): 14-84 s of planning per 6 s leg (live 2026-12-12 00:25-00:32 JST, 88 m in 6 min). A stand
    // advanceM nearer than the start ends the search (offline 0.02-0.1 s, the same way through the pass).
    if (h(sx, sz) - d >= advanceM && !startCovered && (!surfaceOnly || sky(n.x, n.y, n.z))) { closest = { x: n.x, y: n.y, z: n.z, d }; advanced = true; break }
    // The generator never yields within one expansion. Read the support
    // only for the first eligible neighbour, not for every edge and stand.
    let fromLeaves
    for (const [dx, dz] of DIRECTIONS) {
      const x = n.x + dx, z = n.z + dz
      if (Math.hypot(x - sx, z - sz) > maxRadius) continue
      // Columns the local walk already failed to reach (2026-11-14) are avoided.
      if (blocked?.has?.(`${x},${z}`)) continue
      fromLeaves ??= onLeaves(n)
      const col = (fromLeaves ? leafSurface : surface).stands(x, z, n.y - (fromLeaves ? Math.max(maxDrop, 4) : 3), n.y + 1)
      if (col.unknown && !col.stands.length) { frontier.add(`${x},${z}`); continue }
      // A step carved up a wall (2026-11-14): straight moves only, one block up,
      // the two cells of the new step solid and diggable, its floor received
      // solid, the cell above it open (never a tunnel), and the own head cell
      // open or diggable. Mining cost grows with hardness.
      if (allowDig && !col.stands.length && !(dx && dz)) {
        const b = (yy, xx = x, zz = z) => getBlock(xx, yy, zz)
        const floor = b(n.y), c1 = b(n.y + 1), c2 = b(n.y + 2), sky = b(n.y + 3), head = b(n.y + 2, n.x, n.z)
        const solid = v => v?.known === true && v.boundingBox === 'block' && !hazardous(v) && !WATER.test(v.name ?? '')
        const diggable = v => solid(v) && !NOT_DIGGABLE.test(v.name ?? '') && v.natural !== false && v.protected !== true
        const isOpen = v => classify(v) === 'pass'
        if (solid(floor) && diggable(c1) && (diggable(c2) || isOpen(c2)) && (isOpen(sky) || faceStairs && openFace(x, n.y + 2, z, dx, dz)) && (isOpen(head) || diggable(head))) {
          const cells = [{ x, y: n.y + 1, z, v: c1 }, { x, y: n.y + 2, z, v: c2 }, { x: n.x, y: n.y + 2, z: n.z, v: head }].filter(c => diggable(c.v)).map(c => ({ x: c.x, y: c.y, z: c.z, name: c.v.name }))
          const g = n.g + (costPolicy ? costPolicy.digStepCost(cells, { x, z }) : 1 + cells.reduce((t, c) => t + (SOFT.test(c.name) ? 2 : 6), 0))
          const k = key(x, n.y + 1, z)
          if (g < (best.get(k) ?? Infinity)) { best.set(k, g); parent.set(k, key(n.x, n.y, n.z)); digOf.set(k, cells); open.push({ x, y: n.y + 1, z, g, f: g + h(x, z) }) }
        }
      }
      // A step carved down (2026-11-14, a ravine on the way): straight moves
      // only, one block down; the three cells of the step (new feet, new head,
      // the head while stepping) received and diggable or open, at least one to
      // dig, a received solid floor below, no liquid beside any carved cell, and
      // everything above the step open to the sky: a trench, never a tunnel.
      // Coordinator 2026-11-14: long travel goes around ravines instead; the
      // carved descent stays available behind faceStairs.
      if (faceStairs && allowDig && !(dx && dz) && !fromLeaves) {
        const b = yy => getBlock(x, yy, z)
        const floor = b(n.y - 2), cells = [n.y + 1, n.y, n.y - 1].map(yy => ({ y: yy, v: b(yy) }))
        const diggable = v => v?.known === true && v.boundingBox === 'block' && !NOT_DIGGABLE.test(v.name ?? '') && !hazardous(v) && !WATER.test(v.name ?? '') && v.natural !== false && v.protected !== true
        const dry = (xx, yy, zz) => { const v = getBlock(xx, yy, zz); return v?.known === true && !WATER.test(v.name ?? '') && !/lava/.test(v.name ?? '') }
        const floorOk = floor?.known === true && floor.boundingBox === 'block' && !hazardous(floor) && !WATER.test(floor.name ?? '') && !/leaves/.test(floor.name ?? '')
        const cellsOk = cells.every(c => diggable(c.v) || classify(c.v) === 'pass') && cells.some(c => diggable(c.v))
        const dryOk = cellsOk && cells.filter(c => diggable(c.v)).every(c => [[1, 0], [-1, 0], [0, 1], [0, -1]].every(([ox, oz]) => dry(x + ox, c.y, z + oz)))
        if (floorOk && cellsOk && dryOk && (sky(x, n.y, z) || openFace(x, n.y, z, dx, dz))) {
          const dig = cells.filter(c => diggable(c.v)).map(c => ({ x, y: c.y, z, name: c.v.name }))
          const g = n.g + (costPolicy ? costPolicy.digStepCost(dig, { x, z }) : 1 + dig.reduce((t, c) => t + (SOFT.test(c.name) ? 2 : 6), 0))
          const k = key(x, n.y - 1, z)
          if (g < (best.get(k) ?? Infinity)) { best.set(k, g); parent.set(k, key(n.x, n.y, n.z)); digOf.set(k, dig); open.push({ x, y: n.y - 1, z, g, f: g + h(x, z) }) }
        }
      }
      for (const s of col.stands) {
        const dy = s.y - n.y
        if (dy > 1 || dy < -(fromLeaves ? Math.max(maxDrop, 4) : maxDrop)) continue
        if (dx && dz) {
          // Diagonal: both side columns must be walkable at the same height.
          const a = surface.stands(n.x + dx, n.z, Math.min(n.y, s.y) - 1, Math.max(n.y, s.y) + 1).stands, b = surface.stands(n.x, n.z + dz, Math.min(n.y, s.y) - 1, Math.max(n.y, s.y) + 1).stands
          if (!a.length || !b.length) continue
          // Live 16:08: the body passes the two corner cells; both must be open at
          // every height between the two feet levels and the head above them.
          let clear = true
          for (let yy = Math.min(n.y, s.y); yy <= Math.max(n.y, s.y) + 1 && clear; yy++) for (const [cx, cz] of [[n.x + dx, n.z], [n.x, n.z + dz]]) if (classify(getBlock(cx, yy, cz)) !== 'pass') { clear = false; break }
          if (!clear) continue
        }
        const covered = surfaceOnly && !sky(x, s.y, z)
        // Live 2026-11-17 12:13: on a furnace in the own house; one step down
        // within 4 blocks of a covered start is allowed (getting off a block).
        // Under a rock roof a step down stays allowed while it keeps no lower than two below both the start's and the
        // goal's level: the one pass through the hill east of the house runs under an overhang (y 78-80 below rock at
        // y 82-98), and with every covered step down refused the trip home took the 124-node way round the south, then
        // went back and forth 43-57 m from the house for four minutes (live 2026-12-11 23:46-23:50 JST; offline on the
        // received terrain: 54 nodes through the pass). A cave below the surface (the 2026-11-14 y-33 case) stays shut.
        if (covered && dy < 0 && !(startCovered && dy === -1 && Math.hypot(x - sx, z - sz) <= 4) && !(s.y >= coverFloor)) continue
        const g = n.g + (costPolicy ? costPolicy.stepCost({ diagonal: Boolean(dx && dz), water: s.water, covered, dy, x, z }) : (dx && dz ? 1.414 : 1) * (s.water ? 10 : 1) /* coordinator 2026-11-14: keep out of water where possible */ * (covered ? 5 : 1) + (dy > 0 ? 0.5 : 0))
        const k = key(x, s.y, z)
        if (g >= (best.get(k) ?? Infinity)) continue
        best.set(k, g); parent.set(k, key(n.x, n.y, n.z))
        open.push({ x, y: s.y, z, g, f: g + h(x, z) })
      }
    }
  }
  ensure()
  const path = []
  let k = key(closest.x, closest.y, closest.z)
  while (k) { const [x, y, z] = k.split(',').map(Number); const dig = digOf.get(k); path.push({ x: x + 0.5, y, z: z + 0.5, ...(dig ? { dig } : {}) }); k = parent.get(k) }
  path.reverse()
  return { ready: path.length > 1, reached, surfaced, advanced, timedOut, path, remaining: Math.round(closest.d), expanded, staleDiscarded, frontier: [...frontier].slice(0, 64).map(s => { const [x, z] = s.split(',').map(Number); return { x, z } }) }
}

// Synchronous: runs the search to its end (the time budget still applies).
function planCoarseRoute (options) {
  const it = coarseSearch(options)
  for (;;) { const r = it.next(); if (r.done) return r.value }
}
// Live 2026-11-14 17:37: a 400-1500 ms budget cut the search short and the
// partial path led back into the forest every pass. The asynchronous search
// yields to the event loop every sliceMs, so a long search (maxMs, seconds)
// never stalls the connection.
async function planCoarseRouteAsync (options = {}) {
  const sliceMs = options.sliceMs ?? 8, now = options.now ?? Date.now
  const it = coarseSearch(options)
  let slice = now()
  try {
    for (;;) {
      checkCancelled(options)
      const r = options.terrainObserver ? options.terrainObserver.run(() => it.next()) : it.next()
      if (r.done) { checkCancelled(options); return r.value }
      if (now() - slice >= sliceMs) { await new Promise(resolve => setImmediate(resolve)); slice = now() }
    }
  } finally { it.return() }
}

module.exports = { planCoarseRoute, planCoarseRouteAsync, createSurface, classify }
