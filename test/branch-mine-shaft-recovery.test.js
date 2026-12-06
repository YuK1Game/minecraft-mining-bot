'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { createMineWorld } = require('./helpers/branch-mine-world')
const { ensureShaft, shaftFinish, climb, fillCell, topStand } = require('../src/modes/mining/mine-shaft')
const { leaveMine, reachLayer } = require('../src/modes/mining/mine-route')
const { shaftBoundary } = require('../src/modes/mining/mine-shaft-boundary')
const { scopeOf } = require('../src/modes/mining/mine-observed')
const { visibleMinePlacement } = require('../src/modes/mining/mine-actions')
const { mineSteps, stepCells } = require('../src/modes/mining/mine-geometry')
const key = p => `${p.x},${p.y},${p.z}`

async function upper (w) {
  for (let i = 0; i < 12 && !w.branch.shaft?.landings?.upper; i++) {
    const out = await ensureShaft(w.ctx, w.branch, 'upper')
    assert.ok(['partial', 'completed'].includes(out.status), JSON.stringify({ out, feet: w.feet(), depth: w.branch.shaft?.depth }))
  }
  assert.equal(w.branch.shaft.landings.upper, true)
}

test('same-height landing recovery recentres with ordinary walking and sends no ladder input', async t => {
  const w = createMineWorld(t), column = w.plan.shaft.ladder
  const to = { x: column.x + 0.5, y: w.plan.shaft.topY, z: column.z + 0.5 }
  w.setFeet({ ...to, z: to.z + 0.21 })
  const out = await climb(w.ctx, w.branch, to)
  assert.equal(out.code, 'MINE_POSITION_RECEIVED', JSON.stringify(out))
  assert.equal(out.serverConfirmed, true)
  assert.equal(w.climbs.length, 0)
  assert.deepEqual(w.walks.at(-1), to)
})

test('a lowered backing face uses its confirmed side bay, including recovery from a held placement', async t => {
  const w = createMineWorld(t), { shaft } = w.plan, depth = 66
  const { x, z, face } = shaft.ladder
  // Received backing and floor geometry, rotated from south to the fixture's east.
  const rows = [
    ['.....', '.....', '###..', '###..', '####.'],
    ['.....', '##...', '##...', '#####', '#####'],
    ['##...', '###..', '#.L##', '#..##', '#####'],
    ['##..#', '####.', '#.L##', '#..##', '#####'],
    ['###.#', '#####', '##L##', '#####', '#####']
  ]
  rows.forEach((layer, dy) => layer.forEach((row, dx) => [...row].forEach((symbol, dz) => {
    const name = { '.': 'air', '#': 'stone', L: 'ladder' }[symbol]
    w.put({ x: x + dx - 2, y: depth + dy - 2, z: z + 2 - dz }, name, symbol === 'L' ? { facing_direction: face } : {})
  })))
  w.branch.shaft = { depth, entry: true, landings: {} }
  const target = { ...shaft.ladder.support, y: depth - 1 }
  const front = { x: x + 1.5, y: depth, z: z + 0.5 }
  const side = { ...front, z: z + 1.5 }
  const start = { ...front, z: z + 2.5 }
  for (const y of [depth, depth + 1]) w.put({ x: x + 1, y, z: z + 2 }, 'air')
  const block = p => w.getBlock(p.x, p.y, p.z)
  const request = { position: target, name: 'minecraft:cobblestone', supportPurpose: 'ladder_support' }
  w.setFeet(start)
  assert.ok(visibleMinePlacement(block, request, side))
  w.branch.intent = { kind: 'fill', purpose: request.supportPurpose, target, liveScope: scopeOf(w.ctx) }
  assert.equal(await w.ctx.minePorts.recoverFinishStand(), true, JSON.stringify({ feet: w.feet(), walks: w.walks, side, why: w.ctx.hands.why?.() }))
  assert.deepEqual(w.walks.at(-1), side)
  assert.equal(block(target).name, 'minecraft:air')

  w.setFeet(start)
  const result = await fillCell(w.ctx, w.branch, target, 'ladder_support')
  assert.equal(result.serverConfirmed, true, JSON.stringify(result))
  assert.deepEqual(w.walks.at(-1), side)
  assert.equal(block(target).name, 'minecraft:cobblestone')
  assert.equal(w.places.length, 1)

  w.put({ x, y: depth - 1, z }, 'ladder', { facing_direction: face })
  assert.equal(w.getBlock(x, depth - 1, z).name, 'minecraft:ladder')
})

test('a confirmed void below the rung stops direct-down digging before any descent', async t => {
  const w = createMineWorld(t), { shaft } = w.plan
  const { x, z, face } = shaft.ladder, depth = 69
  const front = shaft.columns[1]
  const bottom = { x, y: depth - 2, z }, next = { x, y: depth - 1, z }
  for (const [dx, dy, dz] of [[0, 0, 0], [0, -1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]]) {
    w.put({ x: x + dx, y: bottom.y + dy, z: z + dz }, 'air')
  }
  w.put(next, 'air')
  w.put({ ...front, y: depth }, 'air')
  w.put({ x, y: depth, z }, 'ladder', { facing_direction: face })
  w.branch.shaft = { depth, entry: true, landings: {} }
  w.setFeet({ x: front.x + 0.5, y: depth, z: front.z + 0.5 })

  const result = await ensureShaft(w.ctx, w.branch, 'upper')
  assert.equal(result.code, 'MINE_SHAFT_LANDING_UNSUPPORTED', JSON.stringify(result))
  assert.equal(w.branch.shaft.depth, depth)
  assert.equal(w.climbs.length, 0)
  assert.equal(w.digs.length, 0)
})

test('clear a dry surface plant at the planned ladder support and leave nearby plants alone', async t => {
  const w = createMineWorld(t), shaft = w.plan.shaft
  const support = { ...shaft.ladder.support, y: shaft.topY }, other = { ...support, z: support.z + 3 }
  w.put(support, 'short_grass')
  w.put(other, 'short_grass')
  const read = w.ctx.getBlock
  w.ctx.getBlock = (x, y, z) => {
    const block = read(x, y, z)
    return block.name === 'minecraft:short_grass' ? { ...block, boundingBox: 'empty' } : block
  }
  const out = await ensureShaft(w.ctx, w.branch, 'upper')
  assert.ok(['partial', 'completed'].includes(out.status), JSON.stringify(out))
  const dug = w.digs.find(entry => key(entry.target) === key(support))
  assert.equal(dug?.target.expectedName, 'minecraft:short_grass')
  assert.equal(dug?.target.accessPreparation, 'quarry')
  assert.equal(w.getBlock(support.x, support.y, support.z).name, 'minecraft:cobblestone')
  assert.equal(w.getBlock(other.x, other.y, other.z).name, 'minecraft:short_grass')
  assert.equal(w.branch.shaft.depth, 66)
})

for (const depthOffset of [1, 2]) test(`a received direct-down shaft dig at topY - ${depthOffset} resumes after cancellation and keeps a confirmed return`, async t => {
  const w = createMineWorld(t), target = { x: w.plan.shaft.ladder.x, y: w.plan.shaft.topY - depthOffset, z: w.plan.shaft.ladder.z }
  let cancelled = false
  w.ctx.cancelled = () => cancelled
  w.onMine(p => { if (key(p) === key(target)) cancelled = true })
  const first = await ensureShaft(w.ctx, w.branch, 'upper')
  assert.equal(first.status, 'interrupted')
  assert.equal(w.branch.shaft.depth, 70)
  assert.equal(w.feet().y, target.y)
  assert.equal(w.getBlock(target.x, target.y, target.z).name, 'minecraft:air')
  cancelled = false; w.onMine(null)
  await upper(w)
  assert.equal(w.branch.pendingAction, undefined)
  assert.equal(w.digs.filter(p => key(p.target) === key(target)).length, 1, 'the received AIR is not broken again')
  const returned = await leaveMine(w.ctx, w.branch)
  assert.equal(returned.status, 'completed', JSON.stringify(returned))
  assert.equal(w.feet().y, 70)
})

test('a lower landing cannot resume when its floor becomes unobserved', async t => {
  const w = createMineWorld(t), dugCell = { x: w.plan.shaft.ladder.x, y: 69, z: w.plan.shaft.ladder.z }, bottom = { x: w.plan.shaft.ladder.x, y: 68, z: w.plan.shaft.ladder.z }
  let cancelled = false
  w.ctx.cancelled = () => cancelled
  w.onMine(p => { if (key(p) === key(dugCell)) cancelled = true })
  assert.equal((await ensureShaft(w.ctx, w.branch, 'upper')).status, 'interrupted')
  cancelled = false; w.onMine(null)
  w.ctx.getBlock = (x, y, z) => key({ x, y, z }) === key(bottom) ? { known: false } : w.getBlock(x, y, z)
  const digs = w.digs.length, climbs = w.climbs.length
  const resumed = await ensureShaft(w.ctx, w.branch, 'upper')
  assert.equal(resumed.code, 'MINE_TERRAIN_UNKNOWN')
  assert.equal(w.digs.length, digs)
  assert.equal(w.climbs.length, climbs)
  assert.equal(w.branch.shaft.depth, 70)
})

test('an interrupted ladder placement reconciles the received rung without placing it twice', async t => {
  const w = createMineWorld(t)
  const target = { x: w.plan.shaft.ladder.x, y: w.plan.shaft.topY, z: w.plan.shaft.ladder.z }
  const place = w.ctx.operations.interactions.placeHouseBlock
  let interrupted = false, cancelled = false
  w.ctx.cancelled = () => cancelled
  w.ctx.operations.interactions.placeHouseBlock = async request => {
    await place(request)
    if (!interrupted && key(request.position) === key(target)) {
      interrupted = true
      cancelled = true
    }
  }
  assert.equal((await ensureShaft(w.ctx, w.branch, 'upper')).status, 'interrupted')
  assert.equal(w.getBlock(target.x, target.y, target.z).name, 'minecraft:ladder')
  assert.equal(w.branch.pendingAction.name, 'minecraft:ladder')
  cancelled = false
  await upper(w)
  assert.equal(w.branch.pendingAction, undefined)
  assert.equal(w.places.filter(request => key(request.position) === key(target)).length, 1)
})

test('after leaving the unfinished shaft, a received lower rung is mounted from the adjacent surface landing', async t => {
  const w = createMineWorld(t), { shaft } = w.plan
  const target = { x: shaft.ladder.x, y: shaft.topY - 1, z: shaft.ladder.z }
  const place = w.ctx.operations.interactions.placeHouseBlock
  let cancelled = false
  w.ctx.cancelled = () => cancelled
  w.ctx.operations.interactions.placeHouseBlock = async request => {
    await place(request)
    if (key(request.position) === key(target)) cancelled = true
  }
  assert.equal((await ensureShaft(w.ctx, w.branch, 'upper')).status, 'interrupted')
  assert.equal(w.branch.pendingAction.name, 'minecraft:ladder')
  assert.equal(w.getBlock(target.x, target.y, target.z).name, 'minecraft:ladder')
  cancelled = false
  w.setFeet({ ...shaft.approach, x: shaft.approach.x - 0.04 })
  const resumed = await ensureShaft(w.ctx, w.branch, 'upper')
  assert.equal(resumed.code, 'MINE_SHAFT_READY', JSON.stringify(resumed))
  assert.equal(w.branch.shaft.depth, 66)
  assert.equal(w.branch.pendingAction, undefined)
  assert.equal(w.places.filter(request => key(request.position) === key(target)).length, 1)
  const mount = w.climbs.find(request => request.to.y === shaft.topY - 1)
  assert.ok(mount)
  assert.equal(Math.abs(Math.floor(mount.from.x) - shaft.ladder.x) + Math.abs(Math.floor(mount.from.z) - shaft.ladder.z), 1)
})

test('a failed depth checkpoint retains the unfinished slice for received-state reconciliation', async t => {
  const w = createMineWorld(t), save = w.ctx.saveMine
  let fail = true
  w.ctx.saveMine = async () => {
    if (fail && w.branch.shaft?.depth === 66 && !w.branch.intent) { fail = false; return false }
    return save()
  }
  assert.equal((await ensureShaft(w.ctx, w.branch, 'upper')).code, 'MINE_CHECKPOINT')
  assert.equal(w.branch.shaft.depth, 70)
  const digs = w.digs.length
  assert.equal((await ensureShaft(w.ctx, w.branch, 'upper')).code, 'MINE_SHAFT_READY')
  assert.equal(w.branch.shaft.depth, 66)
  assert.equal(w.digs.length, digs + 3)
})

test('a failed landing checkpoint rechecks its received finish before committing readiness', async t => {
  const w = createMineWorld(t), save = w.ctx.saveMine
  let failed = false, out
  w.ctx.saveMine = async () => {
    if (!failed && w.branch.shaft?.landings?.upper) { failed = true; return false }
    return save()
  }
  for (let i = 0; i < 8 && !failed; i++) out = await ensureShaft(w.ctx, w.branch, 'upper')
  assert.equal(out.code, 'MINE_CHECKPOINT')
  assert.equal(w.branch.shaft.landings.upper, undefined)
  const places = w.places.length
  out = await ensureShaft(w.ctx, w.branch, 'upper')
  assert.equal(out.code, 'MINE_SHAFT_READY')
  assert.equal(w.branch.shaft.landings.upper, true)
  assert.equal(w.places.length, places)
})

test('shaft construction seals a two-high side cave before declaring its landing ready', async t => {
  const w = createMineWorld(t), cave = [{ x: 0, y: 67, z: 4 }, { x: 0, y: 68, z: 4 }]
  for (const p of cave) w.put(p, 'air')
  await upper(w)
  for (const p of cave) {
    assert.equal(w.getBlock(p.x, p.y, p.z).name, 'minecraft:cobblestone')
    assert.equal(w.places.filter(placed => key(placed.position) === key(p)).length, 1)
  }
  assert.equal((await leaveMine(w.ctx, w.branch)).status, 'completed')
})

test('shaft finishing refuses an unknown or liquid outside wall and never advances its depth', async t => {
  for (const unsafe of [{ known: false }, { known: true, name: 'minecraft:water', boundingBox: 'empty' }]) {
    const w = createMineWorld(t)
    assert.equal((await ensureShaft(w.ctx, w.branch, 'upper')).code, 'MINE_SHAFT_READY')
    const p = { x: 0, y: 66, z: 4 }, read = w.ctx.getBlock
    w.ctx.getBlock = (x, y, z) => key({ x, y, z }) === key(p) ? unsafe : read(x, y, z)
    const placed = w.places.length
    const out = await w.ctx.minePorts.ensureSegment(w.plan, shaftFinish(w.branch, 66))
    assert.equal(out.status, 'blocked')
    assert.equal(w.branch.shaft.depth, 66)
    assert.equal(w.places.length, placed)
  }
})

test('the shared shaft wall volume includes its backing but keeps the surface entrance outside', async t => {
  const w = createMineWorld(t), boundary = shaftBoundary(w.plan, { minY: 69, maxY: 71 })
  assert.equal(boundary.length, 8)
  assert.ok(boundary.every(p => p.y === 69 && !w.plan.shaft.columns.some(c => c.x === p.x && c.z === p.z)))
  assert.ok(boundary.some(p => p.x === w.plan.shaft.ladder.support.x && p.z === w.plan.shaft.ladder.support.z))
  assert.equal(new Set(boundary.map(key)).size, boundary.length)
})

test('a completed upper corridor stays connected only while its actual slab, clear body and light remain safe', async t => {
  const w = createMineWorld(t), first = mineSteps(w.plan, { layer: 'upper' })[0], cells = stepCells(w.plan, first)
  w.branch.progress.upper.cursor = 1
  w.branch.shaft = { depth: 66, landings: { upper: true } }
  for (const p of cells.clear) w.put(p, 'air')
  for (const p of cells.floor) w.put(p.position, 'cobblestone_slab', { 'minecraft:vertical_half': 'bottom' })
  for (const t of cells.torch) w.put(t.position, 'torch')
  const floor = { x: 2, y: 65, z: 5 }, slice = shaftFinish(w.branch, 65)
  const blocked = () => w.ctx.minePorts.lighting.boundary(w.plan, slice).some(p => key(p) === key(floor))
  assert.equal(blocked(), false)
  w.put(floor, 'cobblestone_slab', { 'minecraft:vertical_half': 'top' })
  assert.equal(blocked(), true)
  w.put(floor, 'cobblestone_slab', { 'minecraft:vertical_half': 'bottom' })
  for (const t of cells.torch) w.put(t.position, 'air')
  assert.equal(blocked(), true)
})


test('climbing after a surface trip requests missing shaft sections before issuing movement', async t => {
  const w = createMineWorld(t)
  const shaft = w.plan.shaft
  const target = { x: shaft.ladder.x + 0.5, y: 15.5, z: shaft.ladder.z + 0.5 }
  let feet = { ...shaft.approach }, sectionsReceived = false, moves = 0
  const requests = []
  w.ctx.getFeet = () => ({ ...feet })
  w.ctx.getBlock = (x, y, z) => !sectionsReceived && y >= 15 && y < 32 ? { known: false } : w.getBlock(x, y, z)
  w.ctx.minePorts.observe = async request => {
    requests.push(request)
    return { status: 'blocked', code: 'MINE_TERRAIN_REQUESTED', serverConfirmed: false }
  }
  w.ctx.minePorts.walk = async point => {
    feet = { ...point }
    return { status: 'completed', serverConfirmed: true }
  }
  w.ctx.minePorts.ladderMove = async ({ to }) => {
    moves++
    feet = { ...to }
    return { status: 'completed', serverConfirmed: true }
  }

  const waiting = await climb(w.ctx, w.branch, target)
  assert.equal(waiting.code, 'MINE_TERRAIN_UNKNOWN')
  assert.equal(moves, 0)
  assert.equal(requests.length, 1)
  const sections = requests[0].cells.map(cell => [cell.x, cell.y, cell.z].map(n => Math.floor(n / 16)))
  assert.deepEqual([...new Set(sections.map(section => section[1]))].sort(), [0, 1])
  assert.equal(new Set(sections.map(String)).size, sections.length)
  sectionsReceived = true
  assert.equal((await climb(w.ctx, w.branch, target)).serverConfirmed, true)
  assert.equal(moves, 1)
})


test('corrected feet on the adjacent slab height walk onto the landing without remounting the ladder', async t => {
  const w = createMineWorld(t)
  const target = w.plan.shaft.landings.find(entry => entry.layer === 'upper').stand
  const shaft = w.plan.shaft.ladder
  let feet = {
    ...target,
    x: target.x + Math.sign(shaft.x + 0.5 - target.x) * 0.796,
    z: target.z + Math.sign(shaft.z + 0.5 - target.z) * 0.796
  }
  w.ctx.getFeet = () => ({ ...feet })
  w.ctx.minePorts.ladderMove = async () => assert.fail('feet are already at the landing height')
  w.ctx.minePorts.walk = async point => {
    assert.deepEqual(point, target)
    feet = { ...point }
    return { status: 'completed', serverConfirmed: true }
  }
  assert.equal((await climb(w.ctx, w.branch, target)).serverConfirmed, true)
})

test('a one-block drop under the top ladder backing fills the lower backing cell first and advances the shaft', async t => {
  const w = createMineWorld(t), shaft = w.plan.shaft
  const support = { ...shaft.ladder.support, y: shaft.topY }
  const below = { ...shaft.ladder.support, y: shaft.topY - 1 }
  w.put(support, 'air')
  w.put(below, 'air')
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    w.put({ x: support.x + dx, y: support.y, z: support.z + dz }, 'air')
  }
  w.branch.shaft = { depth: shaft.topY, entry: true, landings: {} }
  w.setFeet(shaft.approach)

  const out = await ensureShaft(w.ctx, w.branch, 'upper')
  assert.ok(['partial', 'completed'].includes(out.status), JSON.stringify(out))
  assert.equal(w.getBlock(below.x, below.y, below.z).name, 'minecraft:cobblestone')
  assert.equal(w.getBlock(support.x, support.y, support.z).name, 'minecraft:cobblestone')
  assert.equal(w.getBlock(shaft.ladder.x, shaft.topY, shaft.ladder.z).name, 'minecraft:ladder')
  assert.equal(w.branch.shaft.depth, 66)
})

test('a deep cliff under the top ladder backing with no anchor returns MINE_SHAFT_ENTRY_BACKING_BLOCKED', async t => {
  const w = createMineWorld(t), shaft = w.plan.shaft
  const support = { ...shaft.ladder.support, y: shaft.topY }
  const below = { ...shaft.ladder.support, y: shaft.topY - 1 }
  for (const pos of [support, below, { ...below, y: below.y - 1 }]) {
    w.put(pos, 'air')
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const p = { x: pos.x + dx, y: pos.y, z: pos.z + dz }
      if (p.x === shaft.ladder.x && p.z === shaft.ladder.z && p.y <= shaft.topY - 1) continue
      w.put(p, 'air')
    }
  }
  // Keep ladder column solid below topY, but remove the anchor next to `below` too.
  w.put({ x: shaft.ladder.x, y: shaft.topY - 1, z: shaft.ladder.z }, 'stone')
  // Wait: if ladder column at topY - 1 is solid, `below` IS adjacent to it and thus anchored!
  // So test when `support` is unreachable via a non-air non-solid block (water) below it.
  w.put(below, 'water')
  w.branch.shaft = { depth: shaft.topY, entry: true, landings: {} }
  w.setFeet(shaft.approach)

  const out = await ensureShaft(w.ctx, w.branch, 'upper')
  assert.equal(out.code, 'MINE_SHAFT_ENTRY_BACKING_BLOCKED', JSON.stringify(out))
})

test('leaveMine installs missing ladders upward when called mid-descent before climbing to the surface (live 2026-11-27 16:46 JST)', async t => {
  const w = createMineWorld(t), shaft = w.plan.shaft
  // Simulate direct-down digging partway to y=67 with only y=70 laddered so far.
  w.put({ ...shaft.ladder.support, y: shaft.topY }, 'cobblestone')
  w.put({ x: shaft.ladder.x, y: shaft.topY, z: shaft.ladder.z }, 'ladder', { facing_direction: shaft.ladder.face })
  for (const y of [69, 68, 67]) w.put({ x: shaft.ladder.x, y, z: shaft.ladder.z }, 'air')
  w.branch.shaft = { depth: shaft.topY, entry: true, landings: {} }
  w.setFeet({ x: shaft.ladder.x + 0.5, y: 67, z: shaft.ladder.z + 0.5 })

  const out = await leaveMine(w.ctx, w.branch)
  assert.equal(out.status, 'completed', JSON.stringify(out))
  assert.equal(w.feet().y, shaft.topY)
  for (const y of [67, 68, 69, 70]) {
    assert.equal(w.getBlock(shaft.ladder.x, y, shaft.ladder.z).name, 'minecraft:ladder')
  }
  assert.equal(w.branch.shaft.depth, 67)
})

test('a rung lost in the middle of a finished shaft is mended from the rung below after one drop through its gap (live 2026-11-29 12:52-14:35 JST)', async t => {
  const w = createMineWorld(t), shaft = w.plan.shaft
  await upper(w)
  const lost = { x: shaft.ladder.x, y: shaft.topY - 3, z: shaft.ladder.z }
  w.put(lost, 'air')
  w.setFeet(topStand(w.plan))
  const climbsBefore = w.climbs.length
  const out = await ensureShaft(w.ctx, w.branch, 'upper')
  assert.equal(out.code, 'MINE_SHAFT_READY', JSON.stringify(out))
  assert.equal(w.getBlock(lost.x, lost.y, lost.z).name, 'minecraft:ladder')
  const past = w.climbs.slice(climbsBefore).filter(request => Math.min(request.from.y, request.to.y) < lost.y && Math.max(request.from.y, request.to.y) > lost.y)
  assert.ok(past.length >= 1 && past.every(request => request.gapRungs?.[0] === lost.y || Math.min(request.from.y, request.to.y) >= lost.y), JSON.stringify(past))
})
// Live 2026-11-30 17:44-18:21 JST: at Y84 of the shaft the Bot stood in a pocket diagonal to the ladder, one step from
// the cell beside it; the ladder answered LADDER_LANDING_NOT_ADJACENT on every look for 36 minutes.
test('part way down and diagonal to the ladder, the Bot walks to the cell beside the ladder before the ladder is asked', async t => {
  const w = createMineWorld(t), ladder = w.plan.shaft.ladder
  await upper(w)
  const y = w.plan.shaft.topY - 5
  // A cell beside the ladder with a floor, and a pocket diagonal to the ladder next to it.
  const side = [[1, 0], [-1, 0], [0, 1], [0, -1]].map(([dx, dz]) => ({ x: ladder.x + dx, z: ladder.z + dz }))
    .find(c => !(ladder.support && c.x === ladder.support.x && c.z === ladder.support.z))
  const pocket = side.x !== ladder.x ? { x: side.x, z: side.z + 1 } : { x: side.x + 1, z: side.z }
  for (const c of [side, pocket]) { w.put({ x: c.x, y: y - 1, z: c.z }, 'stone'); w.put({ x: c.x, y, z: c.z }, 'air'); w.put({ x: c.x, y: y + 1, z: c.z }, 'air') }
  w.setFeet({ x: pocket.x + 0.5, y, z: pocket.z + 0.5 })
  const walksBefore = w.walks.length
  const to = topStand(w.plan)
  let out = null
  out = await climb(w.ctx, w.branch, to)
  assert.deepEqual(w.walks[walksBefore], { x: side.x + 0.5, y, z: side.z + 0.5 }, JSON.stringify(out))
  assert.ok(Math.abs(w.feet().x - side.x - 0.5) <= 0.3 && Math.abs(w.feet().z - side.z - 0.5) <= 0.5, 'beside the ladder now')
  assert.notEqual(out.code, 'LADDER_LANDING_NOT_ADJACENT')
})

// Live 2026-12-04 20:32-20:52 JST: in a diamond-direct shaft with ladders installed from the dug floor up to Y15
// and unladdered air at Y16+, feet resting at y=15.961 on the top placed rung must repair the missing upper rungs
// before descending to dig deeper, leaving no unladdered gap in the shaft.
test('ensureShaft repairs unladdered air above the Bot before descending to dig deeper', async t => {
  const w = createMineWorld(t), shaft = w.plan.shaft
  w.branch.request = { resource: 'diamond', targetHeld: 3, layer: 'lower', requester: 'test' }
  w.branch.shaft = { depth: shaft.topY, entry: true, landings: {} }
  w.put({ ...shaft.ladder.support, y: shaft.topY }, 'cobblestone')
  w.put({ x: shaft.ladder.x, y: shaft.topY, z: shaft.ladder.z }, 'ladder', { facing_direction: shaft.ladder.face })
  for (let y = 66; y <= shaft.topY - 1; y++) w.put({ x: shaft.ladder.x, y, z: shaft.ladder.z }, 'air')
  for (let y = 62; y <= 65; y++) w.put({ x: shaft.ladder.x, y, z: shaft.ladder.z }, 'ladder', { facing_direction: shaft.ladder.face })
  let heldFeet = { x: shaft.ladder.x + 0.5125, y: 65.9612, z: shaft.ladder.z + 0.4951 }
  w.ctx.getFeet = () => heldFeet ? { ...heldFeet } : w.feet()
  const moveLadder = w.ctx.runtime.mineLadderMove
  w.ctx.runtime.mineLadderMove = async request => {
    const res = await moveLadder(request)
    if (res.serverConfirmed) heldFeet = null
    return res
  }

  const out = await ensureShaft(w.ctx, w.branch, 'lower')
  assert.equal(out.code, 'MINE_SHAFT_READY', JSON.stringify(out))
  assert.equal(w.branch.shaft.landings.lower, true)
  const ladders = w.places.filter(p => p.name === 'minecraft:ladder').map(p => p.position.y)
  assert.deepEqual(ladders, [66, 67, 68, 69, 61, 60])
  assert.ok(w.lines.some(line => line.includes('縦坑のはしご設置') && line.includes('Y66→Y69') && line.includes('4段')), JSON.stringify(w.lines))
  assert.ok(w.lines.some(line => line.includes('縦坑のはしご設置') && line.includes('Y61→Y60') && line.includes('2段')), JSON.stringify(w.lines))
})

test('ensureShaft places a ladder at every dug cell before digging the next cell below', async t => {
  const w = createMineWorld(t), shaft = w.plan.shaft
  const events = []
  const mine = w.ctx.operations.mining.start
  w.ctx.operations.mining.start = targets => {
    if (targets[0].accessPreparation === 'shaft_descent') {
      const y = targets[0].y
      // Every already-dug cell above y must already have a ladder before digging y.
      for (let above = y + 1; above <= shaft.topY; above++) {
        assert.equal(w.getBlock(shaft.ladder.x, above, shaft.ladder.z).name, 'minecraft:ladder', `cell Y${above} must have a ladder before digging Y${y}`)
      }
      events.push(`dig:${y}`)
    }
    return mine(targets)
  }
  const place = w.ctx.operations.interactions.placeHouseBlock
  w.ctx.operations.interactions.placeHouseBlock = async request => {
    await place(request)
    if (w.getBlock(request.position.x, request.position.y, request.position.z).name === 'minecraft:ladder') {
      events.push(`ladder:${request.position.y}`)
    }
  }

  const out = await ensureShaft(w.ctx, w.branch, 'upper')
  assert.equal(out.code, 'MINE_SHAFT_READY', JSON.stringify(out))
  assert.deepEqual(events, ['ladder:70', 'dig:69', 'ladder:69', 'dig:68', 'ladder:68', 'dig:67', 'ladder:67', 'dig:66', 'ladder:66'])
})

test('ensureShaft from above a multi-block unladdered gap crosses to the lower rung, repairs the gap, and finishes the shaft', async t => {
  const w = createMineWorld(t), shaft = w.plan.shaft
  w.branch.request = { resource: 'diamond', targetHeld: 3, layer: 'lower', requester: 'test' }
  w.branch.shaft = { depth: shaft.topY, entry: true, landings: {} }
  w.put({ ...shaft.ladder.support, y: shaft.topY }, 'cobblestone')
  w.put({ x: shaft.ladder.x, y: shaft.topY, z: shaft.ladder.z }, 'ladder', { facing_direction: shaft.ladder.face })
  for (let y = 66; y <= shaft.topY - 1; y++) w.put({ x: shaft.ladder.x, y, z: shaft.ladder.z }, 'air')
  for (let y = 62; y <= 65; y++) w.put({ x: shaft.ladder.x, y, z: shaft.ladder.z }, 'ladder', { facing_direction: shaft.ladder.face })
  w.setFeet(topStand(w.plan))

  const out = await ensureShaft(w.ctx, w.branch, 'lower')
  assert.equal(out.code, 'MINE_SHAFT_READY', JSON.stringify(out))
  assert.equal(w.branch.shaft.landings.lower, true)
  for (let y = 60; y <= shaft.topY; y++) {
    assert.equal(w.getBlock(shaft.ladder.x, y, shaft.ladder.z).name, 'minecraft:ladder', `Y${y} must have a ladder`)
  }
  const ladders = w.places.filter(p => p.name === 'minecraft:ladder').map(p => p.position.y)
  assert.deepEqual(ladders, [66, 67, 68, 69, 61, 60])
})

test('long shaft logs ladder placement progress in bounded ranges instead of one line per rung', async t => {
  const w = createMineWorld(t)
  const { createMineGeometry } = require('../src/modes/mining/mine-geometry')
  const { createMineState } = require('../src/modes/mining/mine-state')
  Object.assign(w.plan, createMineGeometry({ scope: w.plan.scope, anchor: { x: 0, z: 0 }, direction: 'east', surfaceY: 70, upperY: 40, lowerY: 34, width: 12, length: 12 }))
  for (const layer of ['upper', 'lower']) w.branch.progress[layer] = createMineState(w.plan, { layer })

  const out = await ensureShaft(w.ctx, w.branch, 'upper')
  assert.equal(out.code, 'MINE_SHAFT_READY', JSON.stringify(out))
  const ladderLogs = w.lines.filter(line => line.includes('縦坑のはしご設置'))
  // 31 rungs (Y70..Y40) logged in 16-rung batches -> 2 lines (Y70→Y55, Y54→Y40), not 31 lines.
  assert.equal(ladderLogs.length, 2, JSON.stringify(ladderLogs))
  assert.ok(ladderLogs[0].includes('Y70→Y55') && ladderLogs[0].includes('16段'), ladderLogs[0])
  assert.ok(ladderLogs[1].includes('Y54→Y40') && ladderLogs[1].includes('15段'), ladderLogs[1])
})

// Live 2026-12-04 20:31:42 JST: while climbing out of a diamond-direct shaft, feet at y=15.961 matched the unbuilt
// upper layer height (Y16) and leaveMine tried to walkLayer to upper's unbuilt stone landing (MINE_ROUTE_UNKNOWN).
test('leaveMine from the ladder column at an unbuilt layer height installs remaining rungs instead of walking to that landing', async t => {
  const w = createMineWorld(t), shaft = w.plan.shaft
  w.branch.request = { resource: 'diamond', targetHeld: 3, layer: 'lower', requester: 'test' }
  w.branch.shaft = { depth: shaft.topY, entry: true, landings: {} }
  w.put({ ...shaft.ladder.support, y: shaft.topY }, 'cobblestone')
  w.put({ x: shaft.ladder.x, y: shaft.topY, z: shaft.ladder.z }, 'ladder', { facing_direction: shaft.ladder.face })
  for (let y = 66; y <= shaft.topY - 1; y++) w.put({ x: shaft.ladder.x, y, z: shaft.ladder.z }, 'air')
  for (let y = 62; y <= 65; y++) w.put({ x: shaft.ladder.x, y, z: shaft.ladder.z }, 'ladder', { facing_direction: shaft.ladder.face })
  let heldFeet = { x: shaft.ladder.x + 0.5125, y: 65.9612, z: shaft.ladder.z + 0.4951 }
  w.ctx.getFeet = () => heldFeet ? { ...heldFeet } : w.feet()
  const moveLadder = w.ctx.runtime.mineLadderMove
  w.ctx.runtime.mineLadderMove = async request => {
    const res = await moveLadder(request)
    if (res.serverConfirmed) heldFeet = null
    return res
  }

  const out = await leaveMine(w.ctx, w.branch)
  assert.equal(out.status, 'completed', JSON.stringify(out))
  assert.equal(w.feet().y, shaft.topY)
  for (let y = 62; y <= shaft.topY; y++) {
    assert.equal(w.getBlock(shaft.ladder.x, y, shaft.ladder.z).name, 'minecraft:ladder')
  }
})

// Live 2026-12-04 21:32-21:49 JST: after a diamond-direct shaft reached lower (Y=-55), requesting raw_iron on upper
// (Y=16) tried to descend to (ladder.x, 16, ladder.z) without midLadderStop and looped 130+ times on
// LADDER_TARGET_UNSUPPORTED because (ladder.x, 15, ladder.z) is a ladder rung rather than solid stone.
test('ensureShaft finishes an unbuilt upper landing via midLadderStop when the shaft already continues down to lower', async t => {
  const w = createMineWorld(t), shaft = w.plan.shaft
  w.branch.request = { resource: 'diamond', targetHeld: 3, layer: 'lower', requester: 'test' }
  w.branch.shaft = { depth: shaft.topY, entry: true, landings: {} }
  for (let i = 0; i < 12 && !w.branch.shaft?.landings?.lower; i++) {
    const out = await ensureShaft(w.ctx, w.branch, 'lower')
    assert.ok(['partial', 'completed'].includes(out.status), JSON.stringify(out))
  }
  assert.equal(w.branch.shaft.landings.lower, true)
  // The lower landing stands at y59.5; per-cell rungs dig the shaft to its floor at y60.
  assert.equal(w.branch.shaft.depth, 60)
  assert.equal(w.branch.shaft.landings.upper, undefined)

  w.setFeet(shaft.approach)
  w.branch.request = { resource: 'raw_iron', targetHeld: 3, layer: 'upper', requester: 'test' }
  const climbsBefore = w.climbs.length, digsBefore = w.digs.length, placesBefore = w.places.length

  const out = await ensureShaft(w.ctx, w.branch, 'upper')
  assert.equal(out.code, 'MINE_SHAFT_READY', JSON.stringify(out))
  assert.equal(w.branch.shaft.landings.upper, true)

  const upperClimbs = w.climbs.slice(climbsBefore)
  assert.ok(upperClimbs.length >= 2, JSON.stringify(upperClimbs))
  assert.equal(upperClimbs[0].to.y, 66)
  assert.equal(upperClimbs[0].midLadderStop, true)
  const upperLanding = shaft.landings.find(l => l.layer === 'upper')
  assert.deepEqual(upperClimbs.at(-1).to, upperLanding.stand)
  assert.equal(upperClimbs.at(-1).midLadderStop, undefined)

  const upperDigs = w.digs.slice(digsBefore)
  assert.ok(upperDigs.length >= 3, JSON.stringify(upperDigs))
  assert.ok(upperDigs.every(d => d.target.onLadder === true), JSON.stringify(upperDigs))

  const upperPlaces = w.places.slice(placesBefore)
  assert.ok(upperPlaces.length >= 2, JSON.stringify(upperPlaces))
  // Floor and seal blocks are placed while hanging on the rung; the torch comes after the side step onto the landing.
  const fromLadder = upperPlaces.filter(p => p.name !== 'minecraft:torch')
  assert.ok(fromLadder.length >= 1 && fromLadder.every(p => p.holdSneak === true), JSON.stringify(upperPlaces))
})

test('ensureShaft resumes an interrupted upper landing from the ladder rung without re-descending', async t => {
  const w = createMineWorld(t), shaft = w.plan.shaft
  w.branch.request = { resource: 'raw_iron', targetHeld: 3, layer: 'upper', requester: 'test' }
  w.branch.shaft = { depth: 62, entry: true, landings: { lower: true } }
  w.put({ ...shaft.ladder.support, y: shaft.topY }, 'cobblestone')
  for (let y = 62; y <= shaft.topY; y++) {
    w.put({ x: shaft.ladder.x, y, z: shaft.ladder.z }, 'ladder', { facing_direction: shaft.ladder.face })
  }
  const upperLanding = shaft.landings.find(l => l.layer === 'upper')
  w.put(upperLanding.clear[0], 'air')
  w.setFeet({ x: shaft.ladder.x + 0.5, y: 65.96, z: shaft.ladder.z + 0.5 })
  const climbsBefore = w.climbs.length

  const out = await ensureShaft(w.ctx, w.branch, 'upper')
  assert.equal(out.code, 'MINE_SHAFT_READY', JSON.stringify(out))
  assert.equal(w.branch.shaft.landings.upper, true)
  const addedClimbs = w.climbs.slice(climbsBefore)
  // setFeet lets the hanging body slide a few rungs (no sneak in the fixture); the resume may climb back to the
  // landing rung, but never goes down toward the lower layer again.
  assert.ok(addedClimbs.every(c => c.to.y >= upperLanding.stand.y), JSON.stringify(addedClimbs))
  assert.deepEqual(addedClimbs.at(-1).to, upperLanding.stand)
})

// Live 2026-12-05 01:43-01:50 JST: the rung one below the shaft top (Y76) gone, the Bot on the lower landing beside the
// ladder column; the climb out was refused 「LADDER_CONTINUITY_UNCONFIRMED」 with no end, because only a Bot standing in
// the column itself mended the rungs above it.
test('leaveMine from a landing beside the column mends a rung lost near the top before climbing out', async t => {
  const w = createMineWorld(t), shaft = w.plan.shaft
  await upper(w)
  const lost = { x: shaft.ladder.x, y: shaft.topY - 1, z: shaft.ladder.z }
  w.put(lost, 'air')
  const landing = w.plan.shaft.landings.find(p => p.layer === 'upper')
  w.setFeet(landing.stand)
  const out = await leaveMine(w.ctx, w.branch)
  assert.equal(out.status, 'completed', JSON.stringify(out))
  assert.equal(w.getBlock(lost.x, lost.y, lost.z).name, 'minecraft:ladder')
})

// Live 2026-12-05 06:08-06:12 JST: the ground round the shaft top dug away beside the lost rung Y73. Its open side
// (15360,73,11502) touched nothing solid; 「置く面になる受信済みの固いブロックがありません」 every step, the Bot held on
// the ladder at Y72 and the rung, whose own wall had a face above and below, was never mended.
for (const deep of [false, true]) {
  test(`a rung lost beside an open side with no face is mended; the side is sealed from below${deep ? ' or left open' : ''}`, async t => {
    const w = createMineWorld(t), shaft = w.plan.shaft
    await upper(w)
    const y = shaft.topY - 3, column = { x: shaft.ladder.x, z: shaft.ladder.z }
    const sides = [[1, 0], [-1, 0], [0, 1], [0, -1]].map(([dx, dz]) => ({ x: column.x + dx, z: column.z + dz }))
      .filter(p => !(p.x === shaft.ladder.support.x && p.z === shaft.ladder.support.z))
    const side = sides.map(p => ({ ...p, y })).find(p => !shaft.landings.some(l => l.clear.some(c => key(c) === key(p))))
    w.put({ ...column, y }, 'air')
    w.put({ ...shaft.ladder.support, y }, 'air')
    const dx = side.x - column.x, dz = side.z - column.z
    const open = [side, { ...side, y: y + 1 }, { ...side, y: y - 1 }, { x: side.x + dx, y, z: side.z + dz }, { x: side.x + dz, y, z: side.z + dx }, { x: side.x - dz, y, z: side.z - dx }]
    if (deep) open.push({ ...side, y: y - 2 }, { x: side.x + dx, y: y - 1, z: side.z + dz }, { x: side.x + dz, y: y - 1, z: side.z + dx }, { x: side.x - dz, y: y - 1, z: side.z - dx })
    for (const p of open) w.put(p, 'air')
    w.setFeet(topStand(w.plan))
    let out
    for (let i = 0; i < 6; i++) { out = await ensureShaft(w.ctx, w.branch, 'upper'); if (out.code === 'MINE_SHAFT_READY') break }
    assert.equal(out.code, 'MINE_SHAFT_READY', JSON.stringify(out))
    assert.equal(w.getBlock(column.x, y, column.z).name, 'minecraft:ladder')
    assert.equal(w.getBlock(side.x, y, side.z).boundingBox === 'block', !deep, w.getBlock(side.x, y, side.z).name)
  })
}

// Live 2026-12-06 09:47-12:37 JST at (15359,-55,11501): standing beside the lower shaft foot with the bottom two
// rungs (y=-55, -54) air and ladders starting at y=-53, climbing up to upper (Y15.5) failed LADDER_CONTINUITY_UNCONFIRMED
// forever because ensureShaft('upper') only checked upper.y..topY and reachLayer from a finished landing skipped repair.
for (const lowerReady of [false, true]) {
  test(`reachLayer climbing up from a lower shaft foot (${lowerReady ? 'finished landing' : 'unfinished shaft'}) repairs missing bottom rungs first`, async t => {
    const w = createMineWorld(t), shaft = w.plan.shaft
    await upper(w)
    for (let i = 0; i < 20 && !w.branch.shaft?.landings?.lower; i++) {
      const out = await ensureShaft(w.ctx, w.branch, 'lower')
      assert.ok(['partial', 'completed'].includes(out.status), JSON.stringify(out))
    }
    assert.equal(w.branch.shaft.landings.lower, true)
    const lowerLayer = w.plan.layers.find(p => p.id === 'lower')
    const upperLayer = w.plan.layers.find(p => p.id === 'upper')
    const lowerLanding = shaft.landings.find(p => p.layer === 'lower')
    const upperLanding = shaft.landings.find(p => p.layer === 'upper')
    const footY = lowerLayer.y
    // Remove the bottom two rungs (footY and footY + 1) and the backing behind footY + 1.
    w.put({ x: shaft.ladder.x, y: footY, z: shaft.ladder.z }, 'air')
    w.put({ x: shaft.ladder.x, y: footY + 1, z: shaft.ladder.z }, 'air')
    w.put({ x: shaft.ladder.support.x, y: footY + 1, z: shaft.ladder.support.z }, 'air')
    if (!lowerReady) {
      delete w.branch.shaft.landings.lower
      w.branch.shaft.depth = upperLayer.y
      // Stand on a solid full-block floor beside the ladder column (matching y=-55 at (15359,-55,11501)).
      w.put({ x: Math.floor(lowerLanding.stand.x), y: footY - 1, z: Math.floor(lowerLanding.stand.z) }, 'cobblestone')
      w.setFeet({ x: lowerLanding.stand.x, y: footY, z: lowerLanding.stand.z })
    } else {
      w.setFeet(lowerLanding.stand)
    }
    const out = await reachLayer(w.ctx, w.branch, 'upper')
    assert.equal(out.status, 'completed', JSON.stringify(out))
    assert.equal(w.getBlock(shaft.ladder.x, footY, shaft.ladder.z).name, 'minecraft:ladder')
    assert.equal(w.getBlock(shaft.ladder.x, footY + 1, shaft.ladder.z).name, 'minecraft:ladder')
    assert.ok(Math.abs(w.feet().y - upperLanding.stand.y) <= 0.15, JSON.stringify({ feet: w.feet(), target: upperLanding.stand }))
  })
}

test('leaveMine from beside the lower shaft foot repairs missing bottom two rungs instead of skipping them', async t => {
  const w = createMineWorld(t), shaft = w.plan.shaft
  await upper(w)
  for (let i = 0; i < 20 && !w.branch.shaft?.landings?.lower; i++) {
    const out = await ensureShaft(w.ctx, w.branch, 'lower')
    assert.ok(['partial', 'completed'].includes(out.status), JSON.stringify(out))
  }
  const lowerLayer = w.plan.layers.find(p => p.id === 'lower')
  const lowerLanding = shaft.landings.find(p => p.layer === 'lower')
  const footY = lowerLayer.y
  w.put({ x: shaft.ladder.x, y: footY, z: shaft.ladder.z }, 'air')
  w.put({ x: shaft.ladder.x, y: footY + 1, z: shaft.ladder.z }, 'air')
  delete w.branch.shaft.landings.lower
  w.put({ x: Math.floor(lowerLanding.stand.x), y: footY - 1, z: Math.floor(lowerLanding.stand.z) }, 'cobblestone')
  w.setFeet({ x: lowerLanding.stand.x, y: footY, z: lowerLanding.stand.z })
  const out = await leaveMine(w.ctx, w.branch)
  assert.equal(out.status, 'completed', JSON.stringify(out))
  assert.equal(w.getBlock(shaft.ladder.x, footY, shaft.ladder.z).name, 'minecraft:ladder')
  assert.equal(w.getBlock(shaft.ladder.x, footY + 1, shaft.ladder.z).name, 'minecraft:ladder')
  assert.ok(Math.abs(w.feet().y - shaft.topY) <= 0.2, JSON.stringify(w.feet()))
})

// Live 2026-12-06 16:23 JST, shaft (15318,11382): after digging 1 block down, waitDescentLanding returned
// at |feet.y - targetY| <= 0.15 and confirmPosition ran once; when the server had not yet applied the fall
// tick, /testfor answered POSITION_NOT_FOUND and position_changed stalled for LOOK_AGAIN_MS (20s) every 1-15 rungs.
test('shaft descent waits for vertical settle and retries transient POSITION_NOT_FOUND without stalling', async t => {
  const w = createMineWorld(t), shaft = w.plan.shaft
  const baseFeet = w.ctx.getFeet, origConfirm = w.ctx.runtime.mineConfirmPosition
  let fallFrames = [], laggedCalls = 0
  const witnessedAt68 = []
  w.onMine(p => { if (p.y === 68 && p.x === shaft.ladder.x && p.z === shaft.ladder.z) fallFrames = [68.1, 68] })
  w.ctx.getFeet = () => {
    const f = baseFeet()
    return fallFrames.length ? { ...f, y: fallFrames.shift() } : f
  }
  w.ctx.runtime.mineConfirmPosition = async (to, options) => {
    if (Math.round(to.y) === 68) {
      witnessedAt68.push(to.y)
      if (++laggedCalls <= 2) return { serverConfirmed: false, reason: 'POSITION_NOT_FOUND' }
    }
    return origConfirm(to, options)
  }
  const out = await ensureShaft(w.ctx, w.branch, 'upper')
  assert.equal(out.code, 'MINE_SHAFT_READY', JSON.stringify(out))
  assert.equal(w.branch.shaft.depth, 66)
  assert.equal(laggedCalls, 3)
  assert.ok(witnessedAt68.every(y => Math.abs(y - 68) <= 0.05), `confirmPosition must not fire mid-air: ${JSON.stringify(witnessedAt68)}`)
})

test('persistent POSITION_NOT_FOUND during shaft descent still blocks without skipping proof and uses timed retry', async t => {
  const w = createMineWorld(t), shaft = w.plan.shaft
  const origConfirm = w.ctx.runtime.mineConfirmPosition
  let attempts = 0
  w.ctx.runtime.mineConfirmPosition = async (to, options) => {
    if (Math.round(to.y) === 69) {
      attempts++
      return { serverConfirmed: false, reason: 'POSITION_NOT_FOUND' }
    }
    return origConfirm(to, options)
  }
  const out = await ensureShaft(w.ctx, w.branch, 'upper')
  assert.equal(out.status, 'blocked', JSON.stringify(out))
  assert.equal(out.code, 'MINE_POSITION_UNCONFIRMED', JSON.stringify(out))
  assert.notEqual(out.serverConfirmed, true)
  assert.equal(out.retry?.kind, 'time')
  assert.ok(attempts >= 2, `expected bounded retries before blocking, got ${attempts}`)
  assert.notEqual(w.getBlock(shaft.ladder.x, 69, shaft.ladder.z).name, 'minecraft:ladder', 'must not place rung without server position confirmation')
})
