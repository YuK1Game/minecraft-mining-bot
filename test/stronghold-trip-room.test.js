'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { createWorld } = require('./helpers/dragon-goal-world')
const { createDragonState } = require('../src/modes/dragon-state')
const { onSurfaceTrip, makeRoom } = require('../src/modes/stronghold/trip-room')

const land = (x, y) => y === 69
  ? { known: true, name: 'minecraft:stone', boundingBox: 'block' }
  : { known: true, name: 'minecraft:air', boundingBox: 'empty' }
function bag (used) {
  const rows = ['ender_eye', 'granite', 'tuff', 'andesite', 'cooked_beef', 'stone_pickaxe', 'stone_sword', 'diamond_pickaxe', 'stone_sword', 'iron_sword']
  return Array.from({ length: used }, (_, slot) => ({ name: 'minecraft:' + (rows[slot] ?? 'diamond'), slot, count: slot === 0 ? 14 : 1 }))
}
function scene (used = 35) {
  const items = bag(used), dropped = [], lines = []
  let feet = { x: 0.5, y: 70, z: 0.5 }
  const ctx = {
    getBlock: land, getFeet: () => feet, shared: {}, memory: { stage: 'stronghold', stronghold: { departed: true }, early: {} },
    cancelled: () => false, log: line => lines.push(line), runtime: { raw: () => ({ dimension: 'overworld', positionSource: 'move_player', position: { ...feet, y: feet.y + 1.62 } }), inventory: () => ({ known: true, items }) },
    cells: () => new Map([['a', { x: 4, y: 70, z: 0 }]]),
    walk: async p => { feet = p; return true },
    operations: { inventory: { discard: async slot => { dropped.push(items.splice(items.findIndex(i => i.slot === slot), 1)[0].name); return { phase: 'completed', serverConfirmed: true } } } }
  }
  ctx.drop = ctx.operations.inventory.discard
  return { ctx, dropped, lines, items }
}

test('expedition tick makes room before a stronghold trip instead of starting a storage return at 35 slots', async t => {
  const s = scene()
  const w = await createWorld(t, { getBlock: land, items: s.items, ports: (signal, shared) => ({ ...s.ctx, shared, cancelled: () => signal.aborted }) })
  const seed = createDragonState({ root: w.root, shared: {}, getState: () => w.raw, getWorldId: () => 1 })
  const record = seed.record()
  record.stage = 'stronghold'; record.stronghold.departed = true
  assert.equal(await seed.save(record), true)
  w.boot({})
  await w.pass(1)
  assert.deepEqual(s.dropped, ['minecraft:granite'], w.lines.join('\n'))
  assert.equal(w.shared.dragonStashPending, undefined)
  assert.equal(s.items.length, 34)
})

test('free at most two slots; construction and active supply take precedence, even with a full inventory', async () => {
  const s = scene(36)
  s.ctx.memory.early.waterguard = { carry: { keep: { granite: 1 } } }
  s.ctx.shared.mineFetch = { name: 'tuff', target: 1 }
  await makeRoom(s.ctx, () => false)
  assert.deepEqual(s.dropped, ['minecraft:andesite'])
  const full = scene(36)
  await makeRoom(full.ctx, () => false)
  assert.equal(full.dropped.length, 2)
  const ok = scene(34)
  await makeRoom(ok.ctx, () => false)
  assert.equal(ok.dropped.length, 0)
})

test('wet, missing, unsafe and newly threatened ground prevent dropping even after a walk', async () => {
  for (const bad of [{ known: false }, { known: true, name: 'minecraft:water' }, { known: true, name: 'minecraft:lava' }]) {
    const s = scene()
    s.ctx.getBlock = (x, y, z) => y === 70 ? bad : land(x, y, z)
    await makeRoom(s.ctx, () => false)
    assert.equal(s.dropped.length, 0)
    assert.ok(s.lines.length)
  }
  const s = scene()
  await makeRoom(s.ctx, () => s.ctx.getFeet().x > 3)
  assert.equal(s.dropped.length, 0)
})

test('when gravel cannot be mined with 36 slots in the field, use only an allowed leftover with no chest option', async () => {
  for (const reason of ['full', 'oneFree', 'reserved', 'storage', 'chest', 'changed']) {
    const s = scene(reason === 'oneFree' ? 35 : 36)
    s.items.splice(1, 6, ...['leather', 'bone', 'arrow', 'feather', 'gravel', 'brown_mushroom']
      .map((name, n) => ({ slot: n + 1, name: 'minecraft:' + name, count: n === 1 ? 4 : 1 })))
    if (reason === 'reserved') s.ctx.shared.mineFetch = { name: 'bone', target: 1 }
    if (reason === 'storage') s.ctx.storage = { canMakeChest: () => true }
    if (reason === 'chest') s.ctx.getBlock = (x, y, z) => x === 1 && y === 70 && z === 0 ? { known: true, name: 'minecraft:chest', boundingBox: 'block' } : land(x, y, z)
    if (reason === 'changed') {
      const walk = s.ctx.walk
      s.ctx.walk = async p => { s.items[2].name = 'minecraft:ender_pearl'; return walk(p) }
    }
    await makeRoom(s.ctx, () => false)
    assert.deepEqual(s.dropped, reason === 'full' ? ['minecraft:bone'] : [], reason)
  }
})

test('no disposable stacks: preserve all tools, valuables and food without repeating the reason', async () => {
  const s = scene()
  s.items.splice(1, 3, ...[1, 2, 3].map(slot => ({ slot, name: 'minecraft:iron_sword', count: 1 })))
  await makeRoom(s.ctx, () => false)
  await makeRoom(s.ctx, () => false)
  assert.equal(s.dropped.length, 0)
  assert.equal(s.lines.length, 1)
})

test('ordinary storage remains eligible before the kit is ready and on arrival', () => {
  const record = { stage: 'stronghold', stronghold: {} }
  const feet = { x: 0, y: 70, z: 0 }
  assert.equal(onSurfaceTrip(record, feet), false)
  record.stronghold.departed = true
  assert.equal(onSurfaceTrip(record, feet), true)
  record.stronghold.surface = { x: 1, z: 1 }
  assert.equal(onSurfaceTrip(record, feet), false)
  record.stronghold.resumeSurface = true
  assert.equal(onSurfaceTrip(record, feet), false)
  assert.equal(onSurfaceTrip(record, { ...feet, z: 100 }), true)
  record.recovery = {}
  assert.equal(onSurfaceTrip(record, { ...feet, z: 100 }), false)
})

test('35 protected stacks do not turn a confirmed departure into a storage trip', async t => {
  const s = scene()
  s.items.splice(1, 3, ...[1, 2, 3].map(slot => ({ slot, name: 'minecraft:iron_sword', count: 1 })))
  const trips = []
  const w = await createWorld(t, { getBlock: land, items: s.items, ports: (signal, shared) => ({
    ...s.ctx, shared, cancelled: () => signal.aborted, operations: { quarry: { travelStatus: () => ({ busy: false }) } },
    travelTo: async input => trips.push(input.destination)
  }) })
  const seed = createDragonState({ root: w.root, shared: {}, getState: () => w.raw, getWorldId: () => 1 })
  const record = seed.record()
  record.stage = 'stronghold'
  record.stronghold = { departed: true, destination: { x: 100, z: 100 } }
  assert.equal(await seed.save(record), true)
  w.boot({})
  await w.pass(1)
  assert.deepEqual(s.dropped, [])
  assert.deepEqual(trips, [{ x: 100, z: 100 }], JSON.stringify(w.rt.status()) + w.lines.join('\n'))
  assert.equal(w.shared.dragonStashPending, undefined)
})

test('a walk result without actual displacement or a slot swapped during the walk does not authorize a throw', async () => {
  const still = scene()
  still.ctx.walk = async () => true
  await makeRoom(still.ctx, () => false)
  assert.deepEqual(still.dropped, [])
  const swapped = scene()
  const walk = swapped.ctx.walk
  swapped.ctx.walk = async target => { swapped.items[1].name = 'minecraft:diamond'; return walk(target) }
  await makeRoom(swapped.ctx, () => false)
  assert.deepEqual(swapped.dropped, [])
})

test('a predicted walk cannot authorize discarding without safe matching received feet', async () => {
  for (const change of [{ position: null }, { positionSource: 'client_prediction' },
    { position: { x: 0.5, y: 71.62, z: 0.5 } }, { position: { x: 5.5, y: 71.62, z: 0.5 } },
    { position: { x: 4.5, y: 72.62, z: 0.5 } }, { dimension: 'nether' }]) {
    const s = scene()
    const raw = s.ctx.runtime.raw
    s.ctx.runtime.raw = () => ({ ...raw(), ...(s.ctx.getFeet().x > 3 ? change : {}) })
    await makeRoom(s.ctx, () => false)
    assert.deepEqual(s.dropped, [], JSON.stringify(change))
  }
})

test('a new narrow position receipt at each dry centre can bound the walk while the movement packet is stale', async () => {
  const { observedScope } = require('../src/movement/server-position-verifier')
  for (const scenario of ['confirmed', 'unknown', 'changed', 'cancelled', 'edge', 'wrong-scope']) {
    const s = scene(36)
    const raw = { ...s.ctx.runtime.raw(), phase: 'spawned', profile: 'p', realm: { id: 'r' }, connectionId: 'c',
      startedAt: 's', runtimeEntityId: '1', health: 20, lifecycle: { deathId: 0 }, positionUpdatedAt: 'old' }
    raw.position.x = -4.5
    s.ctx.runtime.raw = s.ctx.runtime.mineState = () => raw
    const walk = s.ctx.walk
    if (scenario === 'edge') s.ctx.walk = p => walk({ ...p, x: p.x - 0.35 })
    s.ctx.runtime.mineConfirmPosition = async (feet, { radius }) => {
      assert.equal(radius, 0.12)
      const scope = observedScope(raw)
      if (feet.x > 3 && scenario === 'changed') raw.positionUpdatedAt = 'new'
      if (feet.x > 3 && scenario === 'cancelled') s.ctx.cancelled = () => true
      return { kind: 'server_position_volume', serverConfirmed: scenario !== 'unknown', radius, feet, receivedAt: Date.now(),
        requestId: 'stand', scope: scenario === 'wrong-scope' ? 'other' : scope }
    }
    await makeRoom(s.ctx, () => false)
    assert.equal(s.dropped.length, scenario === 'confirmed' ? 2 : 0, scenario)
  }
})

test('no second discard or walk after cancellation; a busy slot must not be retried blindly', async () => {
  const s = scene(36)
  s.ctx.cancelled = () => s.dropped.length > 0
  await makeRoom(s.ctx, () => false)
  assert.deepEqual(s.dropped, ['minecraft:granite'])
  assert.equal(s.ctx.getFeet().x, 4.5)
  const busy = scene()
  busy.ctx.operations.inventory.discard = async () => { throw Error('持ち物を確認しています') }
  await makeRoom(busy.ctx, () => false)
  assert.deepEqual(busy.dropped, [])
})
