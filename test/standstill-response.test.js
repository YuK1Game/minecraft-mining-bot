'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { createStandstillWatch } = require('../src/modes/standstill-watch')
const { createStandstillResponse, createStandstillStats, nameOf } = require('../src/modes/standstill-response')
const { asideTarget, standAside, request, TTL_MS } = require('../src/modes/standstill-aside')
const { createExpeditionRetry, LOOK_AGAIN_MS } = require('../src/modes/dragon-retry')

// The watch and the response together, as mode-runtime.js runs them: one tick a second.
function scene ({ snap = () => ({ playerReason: '整地する地面への足場と視線を確認します。' }), deliberate = () => false, activity = () => 1 } = {}) {
  let clock = 0
  const feet = { x: 0.5, y: 64, z: 0.5 }, calls = [], saved = []
  const watch = createStandstillWatch({ active: () => true, getFeet: () => feet, inspect: snap, now: () => clock })
  const stats = createStandstillStats({ save: doc => saved.push(JSON.parse(JSON.stringify(doc))), now: () => clock })
  const response = createStandstillResponse({ stats,
    look: () => { calls.push('look@' + clock / 1000) }, decide: () => { calls.push('decide@' + clock / 1000) },
    capture: () => { calls.push('capture@' + clock / 1000) }, aside: (report, turn) => { calls.push(`aside${turn}@` + clock / 1000) } })
  const pass = seconds => { for (let i = 0; i < seconds; i++) { clock += 1000; const report = watch.tick(); if (report) response.note(report, watch.state().since, { deliberate: deliberate(), activity: activity() }) } }
  return { feet, calls, saved, stats, pass, watch }
}

test('an idle standstill is looked at again at 30 s, decided again at 60 s and asked to stand elsewhere every 120 s', () => {
  const s = scene()
  s.watch.tick()
  s.pass(29)
  assert.deepEqual(s.calls, [])
  s.pass(1)
  assert.deepEqual(s.calls, ['look@30'])
  s.pass(30)
  assert.deepEqual(s.calls, ['look@30', 'capture@60', 'decide@60'])
  s.pass(60)
  assert.equal(s.calls.at(-1), 'aside1@120')
  s.pass(120)
  assert.equal(s.calls.at(-1), 'aside2@240')
  assert.equal(s.calls.filter(c => c.startsWith('look') || c.startsWith('decide')).length, 2, 'each of them once per standstill')
  // Having moved, the next standstill is answered from the start.
  s.feet.x += 3
  s.pass(31)
  assert.equal(s.calls.at(-1).split('@')[0], 'look')
})

test('a standstill with an operation in hand, a wait on purpose or a changing bag is counted and left alone', () => {
  for (const options of [{ snap: () => ({ playerReason: '精錬しています。', furnaceActive: true }) }, { deliberate: () => true }, { activity: (() => { let n = 0; return () => ++n })() }]) {
    const s = scene(options)
    s.watch.tick()
    s.pass(300)
    assert.deepEqual(s.calls, [])
    assert.equal(s.stats.top()[0].seconds, 300)
    assert.equal(s.stats.top()[0].episodes, 1)
  }
})

test('the table adds standstills up by their answer without its numbers, the longest first', () => {
  assert.equal(nameOf({ reason: '採掘場の資材を準備しています（planks 4/7）。' }), nameOf({ reason: '採掘場の資材を準備しています（planks 0/2）。' }))
  let reason = 'はしごと乗降する足場の状態を再確認しています。（開始前・行先Y15.5）'
  const s = scene({ snap: () => ({ playerReason: reason }) })
  s.watch.tick(); s.pass(120)
  s.feet.x += 3; reason = 'はしごと乗降する足場の状態を再確認しています。（開始前・行先Y64）'
  s.pass(61)
  s.feet.x += 3; reason = 'No safe route found'
  s.pass(31)
  const top = s.stats.top()
  assert.equal(top.length, 2)
  assert.deepEqual([top[0].episodes, top[0].seconds, top[0].longest, top[0].idle], [2, 180, 120, 180])
  assert.deepEqual([top[1].reason, top[1].seconds], ['No safe route found', 30])
  assert.deepEqual(s.saved.at(-1).rows['No safe route found'].last, [6, 64, 0])
  // A new copy of the code goes on from the saved table.
  const again = createStandstillStats({ load: () => s.saved.at(-1) })
  assert.equal(again.top()[0].seconds, 180)
})

test('every wait of the expedition is looked at again after LOOK_AGAIN_MS, also the kinds that waited for a receipt', () => {
  for (const kind of ['terrain_received', 'inventory_update', 'supplies_changed', 'container_update', 'build_free', 'cancelled', 'position_changed']) {
    let at = 0
    const retry = createExpeditionRetry({ raw: () => ({ position: { x: 1, y: 2, z: 3 }, inventory: { known: true, items: [] } }), lifeKey: () => 'life', legacyBusy: () => false, legacyIdle: () => true, loading: () => false, now: () => at })
    retry.arm({ status: 'blocked', retry: { kind } }, retry.snapshot())
    at = LOOK_AGAIN_MS - 1
    assert.equal(retry.ready(), false, kind)
    at = LOOK_AGAIN_MS
    assert.equal(retry.ready(), true, kind)
  }
  assert.ok(LOOK_AGAIN_MS <= 30000)
})

// A flat floor of 21×21 cells at y 64 around the origin.
const floor = () => { const cells = new Map(); for (let x = -10; x <= 10; x++) for (let z = -10; z <= 10; z++) cells.set(`${x},${z}`, { x, y: 64, z }); return cells }
const airAbove = (x, y, z) => ({ known: true, name: y >= 64 ? 'minecraft:air' : 'minecraft:stone' })

test('the place to stand instead is a walkable cell 4 to 10 blocks away, in a heading that turns with each request', () => {
  const feet = { x: 0.5, y: 64, z: 0.5 }
  const targets = [1, 2, 3, 4].map(turn => asideTarget({ cells: floor(), feet, turn, getBlock: airAbove }))
  assert.ok(targets[0].x >= 4 && targets[1].z >= 4 && targets[2].x <= -4 && targets[3].z <= -4)
  for (const t of targets) assert.ok(Math.hypot(t.x + 0.5 - feet.x, t.z + 0.5 - feet.z) <= 10)
  // Water is not a place to stand, and where only one side is open that side is taken whatever the heading.
  const east = new Map([...floor()].filter(([, c]) => c.x >= 0))
  assert.ok(asideTarget({ cells: east, feet, turn: 3, getBlock: airAbove }).x >= 0)
  assert.equal(asideTarget({ cells: floor(), feet, turn: 1, getBlock: (x, y, z) => ({ known: true, name: 'minecraft:water' }) }), null)
  assert.equal(asideTarget({ cells: new Map([['0,0', { x: 0, y: 64, z: 0 }]]), feet, turn: 1, getBlock: airAbove }), null)
})

test('the step walks aside once per request, not where it is not allowed, and not for a request that is too old', async () => {
  let clock = 1000
  const walks = [], shared = {}, feet = { x: 0.5, y: 64, z: 0.5 }
  const ctx = { shared, getFeet: () => feet, cells: floor, getBlock: airAbove, cancelled: () => false, log: () => {},
    walk: async target => { walks.push(target); feet.x = target.x; feet.z = target.z; return true } }
  assert.equal(await standAside(ctx, { now: () => clock }), null)
  request(shared, { reason: '整地', now: () => clock })
  assert.equal(shared.standstillAside.turn, 1)
  assert.equal(await standAside(ctx, { allowed: false, now: () => clock }), null)
  assert.equal(walks.length, 0)
  assert.ok(shared.standstillAside, 'kept while it may not be done')
  const out = await standAside(ctx, { now: () => clock })
  assert.equal(out.phase, 'working')
  assert.equal(walks.length, 1)
  assert.equal(shared.standstillAside, undefined)
  assert.equal(await standAside(ctx, { now: () => clock }), null)
  request(shared, { now: () => clock })
  assert.equal(shared.standstillAside.turn, 2, 'the heading turns with every request')
  clock += TTL_MS + 1
  assert.equal(await standAside(ctx, { now: () => clock }), null)
  assert.equal(walks.length, 1)
  assert.equal(shared.standstillAside, undefined)
})

test('boxed in a pit, the place to stand instead is the nearest open ground, reached by the way that digs and stacks', async () => {
  const { outTarget } = require('../src/modes/standstill-aside')
  // Stone up to y 77, a 3×3 pit down to y 68.
  const getBlock = (x, y, z) => { const pit = x >= 0 && x <= 2 && z >= 0 && z <= 2 && y >= 68; return y <= 77 && !pit ? { known: true, name: 'minecraft:stone', boundingBox: 'block', extra: [] } : { known: true, name: 'minecraft:air', boundingBox: 'empty', extra: [] } }
  const feet = { x: 1.5, y: 68, z: 1.5 }
  const pit = new Map(); for (let x = 0; x <= 2; x++) for (let z = 0; z <= 2; z++) pit.set(`${x},${z}`, { x, y: 68, z })
  const out = outTarget({ cells: pit, feet, getBlock })
  assert.equal(out.y, 78)
  assert.ok(Math.hypot(out.x - 1, out.z - 1) <= 4, 'the rim of the pit, not somewhere far')
  assert.equal(outTarget({ cells: pit, feet, getBlock: () => ({ known: false }) }), null, 'nothing unreceived is a place to stand')
  const walks = [], shared = {}
  let at = { ...feet }
  const hands = { feet: () => at, block: getBlock, walk: async target => { walks.push(target); at = { x: target.x, y: target.y, z: target.z }; return true }, canMine: () => true, mine: async () => true, fill: () => 0 }
  request(shared, { now: () => 0 })
  const answer = await standAside({ shared, hands, getFeet: () => at, cells: () => pit, getBlock, cancelled: () => false, log: () => {}, walk: hands.walk }, { now: () => 0 })
  assert.equal(answer?.phase, 'working')
  assert.ok(at.y > 68, 'it left the bottom of the pit')
})
