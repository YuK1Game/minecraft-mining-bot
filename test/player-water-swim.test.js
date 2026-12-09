'use strict'
// Live 2026-11-19 05:02-05:31 JST: afloat in the middle of a pond west of the
// house, no ledge within five blocks; 「5マス以内に上がれる岸が見つかりません」
// 573 times in 20 minutes and the Bot did not move one cell.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { ledges } = require('../src/movement/water-ledges')
const { way, RANGE } = require('../src/movement/water-swim')
const { createPhysics } = require('../src/movement/physics')
const { planWaterExit, createWaterExitStepper } = require('../src/movement/water-exit')
const { createPlayerWater } = require('../src/modes/player-water')
const lake = require('./helpers/sunken-lake')

const FAR = { x: -4905.5, y: 62.3, z: -4873.5 }

test('from open water the way leads to the nearest shore of the received water, in a straight first leg', () => {
  assert.deepEqual(ledges(lake.getBlock, FAR), [], 'no ledge within the exit\'s reach')
  const found = way(lake.getBlock, FAR)
  assert.equal(found.shore.y, 63)
  assert.equal(found.shore.z, -4861.5)
  assert.equal(found.leg.y, 62, 'the leg is a surface water cell')
  assert.equal(lake.getBlock(Math.floor(found.leg.x), 62, Math.floor(found.leg.z)).name, 'minecraft:water')
  const length = Math.hypot(found.leg.x - FAR.x, found.leg.z - FAR.z)
  assert.ok(length > 3 && length <= 8, `leg ${length}`)
  assert.ok(RANGE >= 24)
})

test('no way from water that is not received around the body, on land, or in a closed pool', () => {
  assert.equal(way(lake.getBlock, { x: -4902.5, y: 63, z: -4861.5 }), null, 'on the shore')
  const pool = (x, y, z) => ({ known: true, name: y <= 60 || Math.abs(x) > 3 || Math.abs(z) > 3 ? 'minecraft:stone' : y <= 62 ? 'minecraft:water' : 'minecraft:air', boundingBox: y <= 60 || Math.abs(x) > 3 || Math.abs(z) > 3 ? 'block' : 'empty' })
  assert.equal(way(pool, { x: 0.5, y: 62.3, z: 0.5 }), null, 'walls all round, three blocks above the water')
  const dark = (x, y, z) => (Math.abs(x) > 2 || Math.abs(z) > 2 ? { known: false, name: 'minecraft:air', boundingBox: 'empty' } : { known: true, name: y <= 62 ? 'minecraft:water' : 'minecraft:air', boundingBox: 'empty' })
  assert.equal(way(dark, { x: 0.5, y: 62.3, z: 0.5 }), null, 'cells that were not received are neither water nor shore')
})

test('the real physics swims the legs across the lake and then onto the shore', () => {
  const physics = createPhysics({ world: { getBlock: lake.getBlock }, allowWater: true })
  for (const y of [61, 62.3]) {
    let state = physics.fromServer({ position: { x: FAR.x, y: y + 1.62, z: FAR.z }, gameMode: 'survival' })
    Object.assign(state, { isInWater: true, onGround: y === 61, velocity: { x: 0, y: 0, z: 0 } })
    let legs = 0
    while (!ledges(lake.getBlock, state.position).length) {
      assert.ok(++legs <= 4, 'a few legs')
      const found = way(lake.getBlock, state.position)
      const route = planWaterExit({ physics, initial: state, target: found.leg })
      assert.equal(route.ready, true, route.reason)
      assert.equal(route.waterExit.swim, true)
      const stepper = createWaterExitStepper({ route, initial: state, physics })
      let frame = stepper.next()
      for (let i = 0; i < 300 && frame.phase === 'moving'; i++) frame = stepper.next()
      assert.equal(frame.phase, 'awaiting_server_confirmation', frame.reason)
      assert.ok(Math.hypot(frame.predictedState.position.x - found.leg.x, frame.predictedState.position.z - found.leg.z) <= 0.7)
      state = frame.predictedState
    }
    const out = planWaterExit({ physics, initial: state, target: ledges(lake.getBlock, state.position)[0] })
    assert.equal(out.ready, true, out.reason)
    assert.equal(out.waterExit.swim, undefined)
    assert.equal(out.exitFrames.at(-1).state.position.y, 63)
  }
})

test('a swim target farther than ten blocks is refused', () => {
  const physics = createPhysics({ world: { getBlock: lake.getBlock }, allowWater: true })
  const state = physics.fromServer({ position: { x: FAR.x, y: FAR.y + 1.62, z: FAR.z }, gameMode: 'survival' })
  Object.assign(state, { isInWater: true, onGround: false, velocity: { x: 0, y: 0, z: 0 } })
  const out = planWaterExit({ physics, initial: state, target: { x: -4905.5, y: 62, z: -4862.5 } })
  assert.equal(out.ready, false)
  assert.match(out.reason, /within ten blocks/)
})

function player (move, extra = {}) {
  const logs = [], calls = []
  let feet = { ...FAR }, clock = 0
  const water = createPlayerWater({
    getMode: () => 'player', shared: { playerWanted: true }, getBlock: lake.getBlock, getPosition: () => feet,
    agent: { objective: {}, start: async () => calls.push('start'), stop: () => calls.push('stop'), settled: () => true },
    start: (target, options) => { calls.push({ target, swim: lake.getBlock(Math.floor(target.x), target.y, Math.floor(target.z)).name === 'minecraft:water', options }); feet = move(feet, target) },
    moving: () => false, why: () => 'Movement frame guard rejected the proposed input [threat]', log: line => logs.push(line), now: () => clock, sleep: async ms => { clock += ms }, ...extra
  })
  return { water, logs, calls, feet: () => feet, at: value => { clock = value }, put: value => { feet = value } }
}

test('the exit from open water swims toward the shore in legs, then climbs out', async () => {
  const run = player((feet, target) => ({ x: target.x, y: target.y === 62 ? 62.3 : target.y, z: target.z }))
  const out = await run.water.exit()
  assert.deepEqual(out, { ok: true })
  const swims = run.calls.filter(call => call.swim), exits = run.calls.filter(call => call.swim === false)
  assert.ok(swims.length >= 1 && swims.length <= 4)
  assert.equal(exits.length, 1)
  assert.ok(run.calls.every(call => call.options.waterExit === true && call.options.allowWater === true))
  assert.equal(run.feet().y, 63)
  assert.equal(run.logs.filter(line => /泳ぎます/.test(line)).length, 1)
  assert.match(run.logs.at(-1), /水から上がりました/)
})

test('two legs without progress end the try with the reason, and nothing more is sent', async () => {
  const run = player(feet => feet)
  const out = await run.water.exit()
  assert.equal(out.ok, false)
  assert.match(out.reason, /frame guard/)
  assert.equal(run.calls.length, 2)
  assert.match(run.logs.at(-1), /岸へ泳げません/)
})

test('a refused start counts as no progress; an abort stops before the next leg', async () => {
  const refused = player(() => { throw new Error('前の操作の終了処理を待ってください。') })
  assert.deepEqual(await refused.water.exit(), { ok: false, reason: '前の操作の終了処理を待ってください。' })
  const stopped = player(feet => feet)
  assert.deepEqual(await stopped.water.exit(() => true), { ok: false, reason: 'INTERRUPTED' })
  assert.equal(stopped.calls.length, 0)
})

test('no shore in the received water is said once a minute and nothing is sent', async () => {
  const dark = (x, y, z) => (Math.abs(x) > 2 || Math.abs(z) > 2 ? { known: false, name: 'minecraft:air', boundingBox: 'empty' } : { known: true, name: y <= 62 ? 'minecraft:water' : 'minecraft:air', boundingBox: 'empty' })
  const run = player(feet => feet, { getBlock: dark })
  run.put({ x: 0.5, y: 62.3, z: 0.5 })
  for (let i = 0; i < 5; i++) assert.deepEqual(await run.water.exit(), { ok: false, reason: 'NO_LEDGE' })
  assert.equal(run.logs.length, 1)
  run.at(61000)
  await run.water.exit()
  assert.equal(run.logs.length, 2)
  assert.equal(run.calls.length, 0)
})

test('stuck afloat for 15 s in open water: the tick stops the autonomy, swims out and plays on', async () => {
  const run = player((feet, target) => ({ x: target.x, y: target.y === 62 ? 62.3 : target.y, z: target.z }))
  assert.equal(await run.water.tick(), null)
  run.at(16000)
  assert.equal(await run.water.tick(), true)
  assert.equal(run.calls[0], 'stop')
  assert.equal(run.calls.at(-1), 'start')
  assert.equal(run.feet().y, 63)
})

test('a pond under leaves: the way swims under the canopy to the shore (live 2026-12-09 21:02-21:55 JST)', () => {
  // Water y60-62 for z > 0, a dirt shore at y62 for z <= 0, oak leaves at y64 over x -3..3, z 3..12; the Bot at z 10.
  const getBlock = (x, y, z) => {
    const b = (name, boundingBox) => ({ known: true, position: { x, y, z }, name, boundingBox, properties: name === 'minecraft:water' ? { liquid_depth: 0 } : /leaves/.test(name) ? { persistent_bit: 0, update_bit: 1 } : {}, extra: [] })
    if (y <= 59) return b('minecraft:dirt', 'block')
    if (z <= 0) return y <= 62 ? b('minecraft:dirt', 'block') : b('minecraft:air', 'empty')
    if (y <= 62) return b('minecraft:water', 'empty')
    if (y === 64 && Math.abs(x) <= 3 && z >= 3 && z <= 12) return b('minecraft:oak_leaves', 'block')
    return b('minecraft:air', 'empty')
  }
  const feet = { x: 0.9, y: 62.3, z: 10.6 }
  assert.deepEqual(ledges(getBlock, feet), [])
  const found = way(getBlock, feet)
  assert.ok(found, 'a way under the leaves')
  assert.equal(found.shore.y, 63)
  assert.equal(found.shore.z, 0.5)
  const lava = (x, y, z) => y === 64 && Math.abs(x) <= 3 && z >= 3 && z <= 12 ? { known: true, name: 'minecraft:magma', boundingBox: 'block' } : getBlock(x, y, z)
  assert.equal(way(lava, feet), null, 'not under magma')
  const physics = createPhysics({ world: { getBlock }, allowWater: true })
  let state = physics.fromServer({ position: { x: feet.x, y: feet.y + 1.62, z: feet.z }, gameMode: 'survival' })
  Object.assign(state, { isInWater: true, onGround: false, velocity: { x: 0, y: 0, z: 0 } })
  let legs = 0
  while (!ledges(getBlock, state.position).length) {
    assert.ok(++legs <= 4, 'a few legs')
    const leg = way(getBlock, state.position).leg
    const route = planWaterExit({ physics, initial: state, target: leg })
    assert.equal(route.ready, true, route.reason)
    const stepper = createWaterExitStepper({ route, initial: state, physics })
    let frame = stepper.next()
    for (let i = 0; i < 300 && frame.phase === 'moving'; i++) frame = stepper.next()
    assert.equal(frame.phase, 'awaiting_server_confirmation', frame.reason)
    state = frame.predictedState
  }
  const out = planWaterExit({ physics, initial: state, target: ledges(getBlock, state.position)[0] })
  assert.equal(out.ready, true, out.reason)
})

test('a body half in the column of a lily pad is centred in the next cell first, then swims on (live 2026-12-09 22:03-22:05 JST)', () => {
  const getBlock = (x, y, z) => {
    const b = (name, boundingBox) => ({ known: true, position: { x, y, z }, name, boundingBox, properties: name === 'minecraft:water' ? { liquid_depth: 0 } : /leaves/.test(name) ? { persistent_bit: 0, update_bit: 1 } : {}, extra: [] })
    if (y <= 59) return b('minecraft:dirt', 'block')
    if (z <= 0) return y <= 62 ? b('minecraft:dirt', 'block') : b('minecraft:air', 'empty')
    if (y <= 62) return b('minecraft:water', 'empty')
    if (y === 63 && x === 0 && z === 9) return b('minecraft:waterlily', 'block')
    if (y === 64 && Math.abs(x) <= 3 && z >= 3 && z <= 12) return b('minecraft:oak_leaves', 'block')
    return b('minecraft:air', 'empty')
  }
  const feet = { x: 0.92, y: 62.2, z: 10.59 }
  const first = way(getBlock, feet)
  assert.deepEqual([first.leg.x, first.leg.z], [1.5, 10.5], 'the cell beside, out of the lily pad\'s column')
  const physics = createPhysics({ world: { getBlock }, allowWater: true })
  let state = physics.fromServer({ position: { x: feet.x, y: feet.y + 1.62, z: feet.z }, gameMode: 'survival' })
  Object.assign(state, { isInWater: true, onGround: false, velocity: { x: 0, y: 0, z: 0 } })
  let legs = 0
  while (!ledges(getBlock, state.position).length) {
    assert.ok(++legs <= 5, 'a few legs')
    const from = { ...state.position }
    const route = planWaterExit({ physics, initial: state, target: way(getBlock, state.position).leg })
    assert.equal(route.ready, true, route.reason)
    const stepper = createWaterExitStepper({ route, initial: state, physics })
    let frame = stepper.next()
    for (let i = 0; i < 300 && frame.phase === 'moving'; i++) frame = stepper.next()
    assert.equal(frame.phase, 'awaiting_server_confirmation', frame.reason)
    state = frame.predictedState
    assert.ok(Math.hypot(state.position.x - from.x, state.position.z - from.z) >= 0.4, `leg ${legs} moved`)
  }
  assert.ok(state.position.z < 6, `near the shore: ${state.position.z}`)
})

test('a ledge 5 m off is reached by swimming beside it first, then climbing out (live 2026-12-09 22:20-22:32 JST)', async () => {
  const run = player((feet, target) => ({ x: target.x, y: target.y === 62 ? 62.3 : target.y, z: target.z }))
  // Start 4.6 m north-west... of a shore ledge: in reach of the exit, but farther than CLOSE.
  const ledge = { x: -4902.5, y: 63, z: -4861.5 }
  run.put({ x: ledge.x, y: 62.3, z: ledge.z - 4.6 })
  const before = ledges(lake.getBlock, run.feet())
  assert.ok(before.length && before.every(l => Math.hypot(l.x - run.feet().x, l.z - run.feet().z) > 4), 'only far ledges at the start')
  const out = await run.water.exit()
  assert.deepEqual(out, { ok: true })
  const swims = run.calls.filter(call => call.swim), exits = run.calls.filter(call => call.swim === false)
  assert.ok(swims.length >= 1, 'swam nearer first')
  assert.equal(exits.length, 1)
  assert.match(run.logs.at(-1), /水から上がりました/)
})

test('a failed exit marks water trouble, and the trip planner then keeps out of water much harder (live 2026-12-09 22:54 JST)', async () => {
  const shared = { playerWanted: true }
  const run = player(feet => feet, { shared })
  const out = await run.water.exit()
  assert.equal(out.ok, false)
  assert.ok(Number.isFinite(shared.waterTroubleAt))
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '../src/runtime/travel-relay-planner.js'), 'utf8')
  assert.match(src, /waterMultiplier: Date\.now\(\) - \(rt\.host\.shared\.waterTroubleAt \?\? -Infinity\) < 3600000 \? 200 : 10/)
})
