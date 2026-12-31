'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { stepNether } = require('../src/modes/dragon-nether')
const { retrieve } = require('../src/modes/dragon-nether-route')

function scene () {
  const spawner = { x: 4, y: 60, z: 2 }
  const cells = new Map(), key = p => [p.x, p.y, p.z].join()
  const getBlock = (x, y, z) => {
    const override = cells.get([x, y, z].join())
    if (override === '?') return { known: false }
    const name = override ?? (x === 4 && y === 60 && z === 2 ? 'mob_spawner'
      : y < 60 || (x < 0 && (z !== 0 || y >= 62)) ? 'nether_brick' : 'air')
    return { name: 'minecraft:' + name, extra: [], known: true, boundingBox: name === 'air' ? 'empty' : 'block' }
  }
  const feet = { x: 0.5, y: 60, z: 0.5 }, dug = [], calls = []
  for (let x = -1; x >= -9; x--) for (const y of [60, 61]) dug.push([x, y, 0].join())
  const nether = { gate: { x: -100, y: 60, z: 0 }, fortress: { x: 2, y: 60, z: 1 }, sheltered: true,
    roundTrip: true, firstReturned: true, blazeSpawner: spawner, fortressTunnel: { dug, goal: { x: 2, z: 1 }, v: 4 } }
  const actors = [-4, 4].map((z, i) => ({ entityType: 'minecraft:blaze', kind: 'mob', hostile: true, distance: 6,
    positionKnown: true, dimension: 'nether', alive: true, runtimeId: String(i + 1), position: { x: 3.5, y: 60, z } }))
  const rod = { kind: 'item', name: 'minecraft:blaze_rod', dimension: 'nether', positionKnown: true, uniqueId: '20', count: 1,
    alive: true, distance: 3, position: { x: 3.5, y: 60, z: 0.5 } }
  const items = [{ name: 'minecraft:cooked_beef', count: 14 }, { name: 'minecraft:iron_sword', count: 1 }]
  const ctx = {
    memory: { stage: 'nether', nether }, shared: { expeditionStarterOnly: true }, getFeet: () => feet,
    where: () => ({ ...feet, y: feet.y + 1.62 }), cancelled: () => false, getBlock,
    hands: { walk: async p => { calls.push({ ...p }); Object.assign(feet, p); return true } },
    runtime: { raw: () => ({ dimension: 'nether', health: 19 }), inventory: () => ({ known: true, items }),
      host: () => ({ entities: { nearby: () => [...actors, rod] }, world: {} }) },
    supplies: { countPotion: () => 0 }
  }
  return { ctx, feet, actors, nether, rod, items, calls, cells, key }
}

test('two blazes covering a dropped rod send the hunt behind a received tunnel wall before pickup', async () => {
  const f = scene()
  const walk = f.ctx.hands.walk
  f.ctx.hands.walk = async (p, options) => {
    assert.equal(options.throughDamage, true)
    return walk(p)
  }
  const out = await stepNether(f.ctx)
  assert.equal(out.done, false)
  assert.match(out.reason, /射線/)
  assert.ok(f.feet.x < -0.5 && f.feet.z === 0.5, JSON.stringify(f.calls))
  assert.equal(f.items.some(item => item.name === 'minecraft:blaze_rod'), false)
  assert.equal(f.ctx.shared.gateRetreat, undefined)
})

test('the next hunt step cannot use the ordinary fortress approach to walk back into the same crossfire', async () => {
  const f = scene()
  f.feet.x = -2.5
  f.ctx.runtime.expeditionStrike = async () => ({ hitsRequested: 0 })
  const { blazeCover } = require('../src/modes/nether/blaze-cover')
  const guard = blazeCover(f.ctx, f.nether, f.actors)
  assert.equal(guard.exposure({ x: -3, y: 60, z: 0 }), 0)
  const out = await stepNether(f.ctx)
  assert.equal(out.done, false)
  assert.deepEqual(f.calls, [{ x: -1.5, y: 60, z: 0.5 }])
  for (const p of f.calls) assert.ok(guard.allow({ x: Math.floor(p.x), y: p.y, z: Math.floor(p.z) }), JSON.stringify({ out, p }))
  assert.match(out.reason, /射線/)
})

test('a shot from cover is aimed at the exposed blaze, even with a closer one behind the wall', async () => {
  const f = scene()
  f.feet.x = -2.5
  f.actors[0].position = { x: -2.5, y: 60, z: -4 }
  f.actors[1].position = { x: 3.5, y: 60, z: 0.5 }
  const shots = []
  f.ctx.runtime.expeditionStrike = async (a, weapon) => { shots.push([a.runtimeId, weapon]); return { shotsRequested: 1 } }
  f.items.push({ name: 'minecraft:bow', count: 1 }, { name: 'minecraft:arrow', count: 12 })
  const out = await stepNether(f.ctx)
  assert.equal(out.done, false)
  assert.deepEqual(shots, [['2', 'bow']])
  assert.deepEqual(f.calls, [])
  assert.equal(f.items.some(i => i.name === 'minecraft:blaze_rod'), false)
})

test('unbroken crossfire eventually sends the hunter back through the tunnel without claiming a drop', async () => {
  const f = scene()
  f.feet.x = -2.5
  let now = 5000
  f.ctx.now = () => now
  f.ctx.hands.walk = async () => false
  for (let i = 0; i < 10; i++) {
    await stepNether(f.ctx)
    now += 5000
  }
  assert.equal(f.nether.returning, 'supplies')
  assert.equal(f.nether.returningFor, 'crossfire')
  assert.equal(f.ctx.shared.blazeCorner, undefined)
  assert.equal(f.ctx.shared.gateRetreat, undefined)
  assert.equal(f.items.some(i => i.name === 'minecraft:blaze_rod'), false)
})

// Live 2027-01-01 05:52-06:00 JST: 500 m home and back at health 19.9 for blazes whose lines had overlapped.
test('the walk back from overlapping fire turns round in the tunnel, three times a crossing, only while healthy and fed', () => {
  const { resumeHunting } = require('../src/modes/nether/blaze-cover')
  const feet = { x: 10.5, y: 60, z: 0.5 }, ctx = { getFeet: () => feet }
  const n = { blazeSpawner: { x: 0, y: 60, z: 0 }, departure: { sequence: 4 } }
  const go = (extra = {}, reason = 'crossfire') => { n.returning = 'supplies'; n.returningFor = reason; return resumeHunting(ctx, n, { health: 20, fed: true, ...extra }) }
  assert.equal(go(), false, 'still within their reach')
  feet.x = 40.5
  assert.equal(go({ health: 15 }), false)
  assert.equal(go({ fed: false }), false)
  assert.equal(go({}, undefined), false, 'a walk back for supplies goes on')
  for (let i = 0; i < 3; i++) { assert.equal(go(), true); assert.equal(n.returning, null) }
  assert.equal(go(), false, 'then home, as before')
  assert.equal(n.returning, 'supplies')
  n.departure = { sequence: 6 }
  assert.equal(go(), true)
})

test('a stand between two shooters is skipped until the field clears, without counting the rod', async () => {
  const f = scene()
  const guard = require('../src/modes/nether/blaze-cover').blazeCover(f.ctx, f.nether, f.actors)
  assert.equal(await retrieve(f.ctx, f.nether, [f.rod], guard), null)
  assert.deepEqual(f.calls, [])
  f.actors.length = 0
  const quiet = require('../src/modes/nether/blaze-cover').blazeCover(f.ctx, f.nether, f.actors)
  const got = await retrieve(f.ctx, f.nether, [f.rod], quiet)
  assert.equal(got.done, false)
  assert.equal(f.calls.length, 1)
})

test('a rod screened at the far side of an open crossing is not approached through the gunfire', async () => {
  const f = scene()
  f.feet.x = -2.5
  f.rod.position = { x: 5.5, y: 60, z: 0.5 }
  for (const z of [-1, 1]) for (let x = 4; x <= 7; x++) for (const y of [60, 61]) {
    f.cells.set([x, y, z].join(), 'nether_brick')
  }
  const guard = require('../src/modes/nether/blaze-cover').blazeCover(f.ctx, f.nether, f.actors)
  assert.equal(guard.exposure({ x: 5, y: 60, z: 0 }), 0)
  assert.equal(await retrieve(f.ctx, f.nether, [f.rod], guard), null)
  assert.deepEqual(f.calls, [])
  assert.equal(f.ctx.shared.netherDropWait, undefined)
  f.rod.position.x = -0.5
  const nearby = await retrieve(f.ctx, f.nether, [f.rod], guard)
  assert.equal(nearby?.done, false)
  assert.deepEqual(f.calls, [{ x: -1.5, y: 60, z: 0.5 }])
})

test('an unprotected expedition with a rod already in the bag returns rather than chase another through crossfire', async () => {
  const f = scene()
  f.nether.banked = true
  f.items.push({ name: 'minecraft:blaze_rod', count: 1 })
  const out = await stepNether(f.ctx)
  assert.equal(f.nether.returning, 'secure_rods')
  assert.equal(out.done, false)
  assert.deepEqual(f.calls, [])
  assert.equal(f.nether.fortressReturn, undefined)
})

test('later trips without item retention bank each pair even in a lull', async () => {
  const f = scene()
  f.actors.length = 0
  f.nether.banked = true
  f.items.push({ name: 'minecraft:blaze_rod', count: 2 })
  const out = await stepNether(f.ctx)
  assert.equal(f.nether.returning, 'secure_rods')
  assert.equal(out.done, false)
})

test('unknown walls do not count as cover and a rejected retreat releases the combat hand', async () => {
  const { blazeCover } = require('../src/modes/nether/blaze-cover')
  const f = scene()
  const rear = { x: -5, y: 60, z: 0 }
  assert.equal(blazeCover(f.ctx, f.nether, f.actors).exposure(rear), 0)
  f.ctx.hands.walk = async () => false
  await blazeCover(f.ctx, f.nether, f.actors).retreat()
  assert.equal(f.ctx.shared.gateRetreat, undefined)
  for (let x = -6; x < 0; x++) for (let y = 60; y <= 62; y++) for (let z = -5; z <= 5; z++) {
    if (z) f.cells.set([x, y, z].join(), '?')
  }
  assert.equal(blazeCover(f.ctx, f.nether, f.actors).exposure(rear), 2)
})

test('hurt while combat owns the hands, sprint behind a wall before trying a meal even against one blaze', async () => {
  const { createDragonExpedition } = require('../src/modes/dragon-expedition')
  const { escape } = require('../src/modes/nether/blaze-escape')
  const { ctx, calls, actors, feet, nether } = scene()
  actors.length = 1
  const raw = { dimension: 'nether', phase: 'spawned', health: 15.82, inventory: { known: true } }
  let busy = true, now = 5000
  const original = ctx.hands.walk
  ctx.hands.walk = async (p, opts) => {
    assert.equal(opts.sprint, true)
    assert.equal(opts.throughDamage, true, 'each burn tick must not interrupt the retreat')
    assert.ok(ctx.shared.gateRetreat.until > now)
    return original(p)
  }
  const job = createDragonExpedition({
    state: { peek: () => ctx.memory, record: () => ctx.memory, observe: async () => {}, save: async () => true },
    getBlock: ctx.getBlock, getFeet: ctx.getFeet, shared: ctx.shared, runtime: ctx.runtime, raw: () => raw,
    now: () => now, active: () => true, legacyBusy: () => busy, legacyIdle: () => true,
    run: async (_, signal, healing) => {
      assert.equal(healing, true)
      return escape(ctx, now)
    }
  })
  job.guard()
  assert.ok(ctx.shared.gateRetreat.until > now)
  assert.equal(calls.length, 0)
  busy = false
  now += 500
  job.guard()
  await job.settled()
  assert.deepEqual(calls, [{ x: -3.5, y: 60, z: 0.5 }])
  assert.ok(nether.fortressTunnel.dug.includes([Math.floor(feet.x), 60, 0].join()))
  assert.equal(ctx.shared.gateRetreat, undefined)
  assert.equal(job.status().phase, 'recovering')
  now += 3000
  job.guard()
  assert.equal(ctx.shared.gateRetreat, undefined, 'already protected')
})

test('a blocked escape returns control immediately and an unverified exit never takes it', async () => {
  const { escape, requestEscape } = require('../src/modes/nether/blaze-escape')
  const f = scene()
  assert.equal(requestEscape(f.ctx, 100), true)
  f.cells.set('-1,60,0', '?')
  assert.equal(await escape(f.ctx, 120), null)
  assert.deepEqual(f.calls, [])
  assert.equal(f.ctx.shared.gateRetreat, undefined)
  assert.equal(requestEscape(f.ctx, 4000), false)
  f.cells.clear()
  f.ctx.hands.walk = async () => false
  assert.equal(await escape(f.ctx, 5000), null)
  assert.equal(f.ctx.shared.gateRetreat, undefined)
  assert.equal(f.nether.returning, undefined)
  f.cells.set('4,60,2', '?')
  assert.equal(requestEscape(f.ctx, 6000), false)
  assert.equal(f.ctx.shared.gateRetreat, undefined)
})

test('a cancelled blaze retreat cannot release a later owner or report progress', async () => {
  const { escape } = require('../src/modes/nether/blaze-escape')
  const f = scene(), next = { until: 10100 }
  f.ctx.hands.walk = async () => {
    f.ctx.shared.gateRetreat = next
    throw new Error('cancelled by the next owner')
  }
  await assert.rejects(escape(f.ctx, 5000), /cancelled/)
  assert.equal(f.ctx.shared.gateRetreat, next)
  assert.equal(f.nether.returning, undefined)
  assert.equal(f.nether.route, undefined)
})
