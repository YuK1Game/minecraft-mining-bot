'use strict'

// A tree over the Waterguard plot is felled whole (src/modes/house/waterguard-canopy.js, taken up by dragon-tree.js).
// The ground is the plot received on the real Realm 2026-11-30 12:57 JST (test/fixtures/waterguard-plot-canopy.json,
// read through the local /blocks query; -1 = not received): the levelling had cut every tree part up to y 82 (floor
// y 78 + 4) and left the crowns above it, acacia logs at y 83 and oak logs at y 83-90, over half the plot.
// Before: nothing took those logs up (the levelling stops at +4, and the tree record began only on a gathered log).
// Stand-ins: the world is the fixture as received; no server, no walk (the felling itself is dragon-tree.js's tests).
const test = require('node:test')
const assert = require('node:assert/strict')
const { adoptPlotTree, plotLogs, REST_MS } = require('../src/modes/house/waterguard-canopy')
const { treeAt } = require('../src/modes/dragon-tree')
const fixture = require('./fixtures/waterguard-plot-canopy.json')

const ORIGIN = { x: 15325, y: 78, z: 11505, blueprint: 'waterguard-storage-rooftop', rotation: 0 }

function receivedPlot () {
  const { min, max, palette, runs } = fixture, cells = new Map()
  let x = min.x, y = min.y, z = min.z
  for (let i = 0; i < runs.length; i += 2) {
    for (let n = 0; n < runs[i + 1]; n++) {
      if (runs[i] >= 0) {
        const [name, props] = palette[runs[i]].split('|')
        cells.set(`${x},${y},${z}`, { known: true, name: `minecraft:${name}`, properties: props ? JSON.parse(props) : {}, extra: [] })
      }
      if (++z > max.z) { z = min.z; if (++y > max.y) { y = min.y; x++ } }
    }
  }
  return {
    cells,
    getBlock: (x, y, z) => cells.get(`${x},${y},${z}`) ?? { known: false },
    cut: at => cells.set(`${at.x},${at.y},${at.z}`, { known: true, name: 'minecraft:air', properties: {}, extra: [] })
  }
}

function context (world, feet = { x: 15333.5, y: 78, z: 11513.5 }) {
  const lines = []
  return { lines, ctx: { shared: { playerHouse: { origin: ORIGIN } }, getBlock: world.getBlock, getFeet: () => feet, log: line => lines.push(line) } }
}

test('the received plot holds the crowns the levelling left: logs only above floor + 4', () => {
  const logs = plotLogs(ORIGIN, receivedPlot().getBlock)
  assert.ok(logs.length >= 30, `${logs.length} logs`)
  assert.ok(logs.every(at => at.y >= ORIGIN.y + 5), 'every log under +5 was cut by the levelling')
  assert.ok(logs.some(at => at.x === 15325 && at.y === 83 && at.z === 11516), 'the acacia branch over the west of the plot')
})

test('a tree over the plot becomes the tree record, whole, and every one is taken in turn', () => {
  const world = receivedPlot(), { ctx, lines } = context(world)
  let now = 0
  const clock = () => now
  const taken = []
  for (let round = 0; round < 40 && plotLogs(ORIGIN, world.getBlock).length; round++) {
    assert.equal(adoptPlotTree(ctx, { now: clock }), true, `round ${round}`)
    const tree = ctx.shared.playerTree
    assert.equal(tree.by, 'waterguard-plot')
    // The record is the whole joined tree, upper logs included (treeAt), never a single log of a joined trunk.
    const whole = treeAt(world.getBlock, tree.logs[0])
    if (whole) assert.equal(tree.logs.length, whole.length)
    // While a record is in progress nothing else is taken.
    now += 60000
    assert.equal(adoptPlotTree(ctx, { now: clock }), false)
    // The felling (dragon-tree.js finishTree) takes every log; then the record goes.
    for (const at of tree.logs) world.cut(at)
    taken.push(tree.logs.length)
    delete ctx.shared.playerTree
  }
  assert.deepEqual(plotLogs(ORIGIN, world.getBlock), [])
  assert.ok(taken.length >= 2, `trees: ${taken.join(', ')}`)
  assert.ok(lines.every(line => /拠点の敷地にかかる木を最後まで伐ります/.test(line)))
  assert.deepEqual(ctx.shared.plotTrees.rest, {}, 'a felled tree leaves nothing to rest')
})

test('a tree given up on rests twenty minutes, then is taken again', () => {
  const world = receivedPlot(), { ctx } = context(world)
  let now = 0
  const clock = () => now
  assert.equal(adoptPlotTree(ctx, { now: clock }), true)
  const first = ctx.shared.playerTree.logs
  delete ctx.shared.playerTree // given up with every log standing ("届かない原木が … 残りました")
  now += 20000
  const next = adoptPlotTree(ctx, { now: clock }) ? ctx.shared.playerTree.logs : []
  const key = p => `${p.x},${p.y},${p.z}`
  assert.ok(!next.some(at => first.some(p => key(p) === key(at))), 'another tree, not the one just given up')
  delete ctx.shared.playerTree
  now += REST_MS
  let again = false
  for (let i = 0; i < 40 && !again; i++) {
    now += 20000
    if (!adoptPlotTree(ctx, { now: clock })) continue
    again = ctx.shared.playerTree.logs.some(at => key(at) === key(first[0]))
    if (!again) { for (const at of ctx.shared.playerTree.logs) world.cut(at) }
    delete ctx.shared.playerTree
  }
  assert.ok(again, 'the rested tree is taken up again after the rest')
})

test('far from the plot, or with no Waterguard house, nothing is taken', () => {
  const world = receivedPlot()
  const far = context(world, { x: 15333.5 + 40, y: 78, z: 11513.5 })
  assert.equal(adoptPlotTree(far.ctx), false)
  const none = context(world)
  none.ctx.shared.playerHouse = { origin: { x: 15325, y: 78, z: 11505 } }
  assert.equal(adoptPlotTree(none.ctx), false)
  assert.equal(none.ctx.shared.playerTree, undefined)
})

test('a log the tree record gave up on becomes one Waterguard cut step, lowest first, two tries a rest', () => {
  const { restedLogStep, noteCut, CUT_TRIES } = require('../src/modes/house/waterguard-canopy')
  const world = receivedPlot(), { ctx } = context(world)
  let now = 0
  const clock = () => now
  assert.equal(restedLogStep(ctx, ORIGIN, { now: clock }), null, 'nothing given up yet')
  assert.equal(adoptPlotTree(ctx, { now: clock }), true)
  const first = ctx.shared.playerTree.logs
  assert.equal(restedLogStep(ctx, ORIGIN, { now: clock }), null, 'not while the record is in progress')
  delete ctx.shared.playerTree
  now += 1000
  adoptPlotTree(ctx, { now: clock }) // the given-up tree rests (and the scan waits)
  const step = restedLogStep(ctx, ORIGIN, { now: clock })
  const lowest = [...first].sort((a, b) => a.y - b.y || a.x - b.x || a.z - b.z)[0]
  assert.deepEqual(step.position, lowest)
  assert.equal(step.kind, 'cut')
  for (let i = 0; i < CUT_TRIES; i++) noteCut(ctx, restedLogStep(ctx, ORIGIN, { now: clock }), { status: 'blocked', code: 'WATERGUARD_CUT_UNREACHED' }, { now: clock })
  const next = restedLogStep(ctx, ORIGIN, { now: clock })
  assert.ok(!next || next.position.x !== lowest.x || next.position.y !== lowest.y || next.position.z !== lowest.z, 'a log missed twice waits')
  if (next) { world.cut(next.position); noteCut(ctx, next, { status: 'completed' }, { now: clock }) }
  assert.equal(ctx.shared.plotTrees.rest[`${next?.position.x},${next?.position.y},${next?.position.z}`], undefined)
})

test('the expedition step cuts a given-up log before taking another tree, and counts its misses', async () => {
  const { plotTreeStep, CUT_TRIES } = require('../src/modes/house/waterguard-canopy')
  const world = receivedPlot(), { ctx, lines } = context(world)
  let now = 0
  const clock = () => now
  const sent = []
  const execute = async (c, step, options) => { sent.push(step); assert.equal(await options.beforeAction({}), true); return { status: 'blocked', code: 'WATERGUARD_CUT_UNREACHED' } }
  assert.equal(await plotTreeStep(ctx, { now: clock, execute }), null, 'the first look takes a tree up as the record')
  const given = ctx.shared.playerTree.logs
  delete ctx.shared.playerTree // the record gave up on every log
  for (let i = 0; i < CUT_TRIES; i++) {
    now += 1000
    const out = await plotTreeStep(ctx, { now: clock, execute })
    assert.equal(out.phase, 'working')
    assert.equal(ctx.shared.playerTree, undefined, 'no other tree is taken while a given-up log is due')
  }
  assert.deepEqual(sent.map(s => s.position), [given[0], given[0]])
  assert.ok(lines.some(line => /拠点の上に残った木の原木 .* を伐れませんでした（WATERGUARD_CUT_UNREACHED）/.test(line)))
  // A cut that lands: the log is gone from the rest.
  now += 1000
  const landing = async (c, step) => { world.cut(step.position); return { status: 'completed', serverConfirmed: true } }
  const next = await plotTreeStep(ctx, { now: clock, execute: landing })
  if (given.length > 1) {
    assert.equal(next.phase, 'working')
    assert.ok(lines.some(line => /拠点の上に残った木の原木を伐りました/.test(line)))
  }
  // Far from the plot nothing is done.
  const far = context(world, { x: 15333.5 + 40, y: 78, z: 11513.5 })
  assert.equal(await plotTreeStep(far.ctx, { now: clock, execute }), null)
})

test('the tries outlive a restart (the saved record), and a log missed again rests twice as long', async () => {
  const { plotTreeStep, CUT_TRIES } = require('../src/modes/house/waterguard-canopy')
  const world = receivedPlot(), memory = {}
  let now = 1_000_000
  const clock = () => now
  const sent = []
  const execute = async (c, step) => { sent.push(`${step.position.x},${step.position.y},${step.position.z}`); return { status: 'blocked', code: 'WATERGUARD_CUT_UNREACHED' } }
  const live = () => { const { ctx } = context(world); ctx.memory = memory; return ctx }
  let ctx = live()
  await plotTreeStep(ctx, { now: clock, execute })
  const given = ctx.shared.playerTree.logs[0], cell = `${given.x},${given.y},${given.z}`
  delete ctx.shared.playerTree
  for (let i = 0; i < CUT_TRIES; i++) { now += 30000; await plotTreeStep(ctx, { now: clock, execute }) }
  assert.equal(sent.filter(c => c === cell).length, CUT_TRIES)
  // Reconnect: new shared state, the same saved record. The log is not tried again within its rest.
  for (const restart of [1, 2, 3]) {
    ctx = live()
    now += 30000
    await plotTreeStep(ctx, { now: clock, execute })
    delete ctx.shared.playerTree
    assert.equal(sent.filter(c => c === cell).length, CUT_TRIES, `restart ${restart}`)
  }
  JSON.parse(JSON.stringify(memory)) // plain JSON
  // After the first rest: two more tries; then the rest doubles.
  now += REST_MS
  for (let i = 0; i < 4; i++) { now += 30000; await plotTreeStep(ctx, { now: clock, execute }); delete ctx.shared.playerTree }
  assert.equal(sent.filter(c => c === cell).length, 2 * CUT_TRIES)
  now += REST_MS + 60000
  for (let i = 0; i < 4; i++) { now += 30000; await plotTreeStep(ctx, { now: clock, execute }); delete ctx.shared.playerTree }
  assert.equal(sent.filter(c => c === cell).length, 2 * CUT_TRIES, 'the second rest is forty minutes')
  now += REST_MS
  for (let i = 0; i < 4; i++) { now += 30000; await plotTreeStep(ctx, { now: clock, execute }); delete ctx.shared.playerTree }
  assert.equal(sent.filter(c => c === cell).length, 3 * CUT_TRIES)
})
