'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createLongTravel } = require('../src/travel/long-travel')
const { createLongTravelRuntime } = require('../src/runtime/long-travel-runtime')

const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r }); return { promise, resolve } }
const state = () => ({ phase: 'spawned', health: 20, position: { x: 0.5, y: 65.62, z: 0.5 } })

for (const found of [null, { x: 10.5, y: 64, z: 0.5 }]) test(`cancelling a pending relay search starts no later walk or chunk (${found ? 'found' : 'no point'})`, async () => {
  const entered = deferred(), point = deferred(), starts = []
  const travel = createLongTravel({
    getState: state,
    chunkTravel: { start: async () => { starts.push('chunk') }, status: () => ({ busy: false }), cancel: async () => {} },
    findPoint: async () => { entered.resolve(); return point.promise },
    walkTo: async () => { starts.push('walk'); return { ok: true } }, sleep: async () => {}
  })
  travel.start({ destination: { x: 100, z: 0 } })
  await entered.promise
  const stopping = travel.cancel()
  point.resolve(found)
  await stopping
  assert.deepEqual(starts, [])
  assert.equal(travel.status().phase, 'cancelled')
})

test('cancelling a pending terrain request does not start the next chunk leg', async () => {
  const entered = deferred(), terrain = deferred(), starts = []
  const travel = createLongTravel({ getState: state,
    requestTerrain: async () => { entered.resolve(); return terrain.promise },
    chunkTravel: { start: async () => { starts.push('chunk') }, status: () => ({ busy: false }), cancel: async () => {} }
  })
  travel.start({ destination: { x: 100, z: 0 } })
  await entered.promise
  const stopping = travel.cancel(); terrain.resolve()
  await stopping
  assert.deepEqual(starts, [])
})

function runtimeScene () {
  let ports
  const starts = [], equip = deferred(), entered = deferred()
  const current = { ...state(), inventory: { items: [{ name: 'minecraft:stone_pickaxe', slot: 0, count: 1 }] } }
  const rt = {
    host: { shared: {}, world: { getBlock: () => ({ known: true, name: 'minecraft:stone', boundingBox: 'block' }) }, log: () => {} },
    require: name => name === './travel/long-travel' ? { createLongTravel: options => { ports = options; return { status: () => ({ busy: false }) } } } : name.startsWith('node:') ? require(name) : require('../src/' + name.replace(/^\.\//, '')), working: () => current, raw: () => current,
    createChunkTravel: () => ({}), requireIdle: () => {}, startMotion: () => starts.push('move'),
    inventory: { equipForMining: async () => { entered.resolve(); await equip.promise } },
    operations: { mining: { start: () => starts.push('mine') } }
  }
  createLongTravelRuntime(rt).ensureLongTravel()
  return { ports, starts, equip, entered, rt, current }
}

test('the runtime relay executor rejects cancellation before mining or movement starts', async () => {
  const f = runtimeScene(), controller = new AbortController(); controller.abort()
  for (const dig of [undefined, [{ x: 1, y: 64, z: 0, name: 'minecraft:stone' }]]) {
    const result = await f.ports.walkTo({ x: 1.5, y: 64, z: 0.5, dig }, { signal: controller.signal })
    assert.equal(result.code, 'LONG_TRAVEL_CANCELLED')
  }
  assert.deepEqual(f.starts, [])
})

test('the runtime relay executor rechecks cancellation after equipping and before mining', async () => {
  const f = runtimeScene(), controller = new AbortController()
  const moving = f.ports.walkTo({ x: 1.5, y: 64, z: 0.5, dig: [{ x: 1, y: 64, z: 0, name: 'minecraft:stone' }] }, { signal: controller.signal })
  await f.entered.promise; controller.abort(); f.equip.resolve()
  assert.equal((await moving).code, 'LONG_TRAVEL_CANCELLED')
  assert.deepEqual(f.starts, [])
})

test('a stopped trip interrupts the actual per-leg supply instead of starting another attack', async () => {
  const { createRuntimeOperations } = require('../src/runtime/runtime-operations')
  const entered = deferred(), calls = []
  const current = { ...state(), connectionId: 'c', dimension: 'overworld', inventory: { items: [] } }
  const rt = {
    host: { shared: { vitals: { hunger: 8 } }, log: () => {} },
    raw: () => current, working: () => current, allActors: () => [{ kind: 'mob', hostile: false, alive: true, entityType: 'minecraft:cow', runtimeId: 1, position: { x: 1, y: 64, z: 0.5 } }],
    require: name => require('../src/' + name.replace(/^\.\//, '')),
    combat: { animalAttack: async (id, { signal }) => {
      calls.push(id)
      entered.resolve()
      await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }))
    } }
  }
  const { operations } = createRuntimeOperations(rt)
  const travel = createLongTravel({
    getState: () => current,
    chunkTravel: { start: () => assert.fail('a stopped trip cannot start moving'), status: () => ({ busy: false }) },
    beforeLeg: ({ signal }) => operations.quarry.prepGather({ logs: 0, maxMs: 90000, signal })
  })
  travel.start({ destination: { x: 100, z: 0 } })
  await entered.promise
  await travel.cancel()
  assert.deepEqual(calls, [1])
  assert.equal(travel.status().phase, 'cancelled')
})

test('relay walking keeps waiting for an actual position after the prediction reached its target', async t => {
  const f = runtimeScene()
  const position = { x: 10.5, y: 65.62, z: 0.5 }, relay = { x: position.x, y: 64, z: position.z }
  // This scene captures the real walkTo port; separate predicted and received
  // poses simulate the host without making or sending Bedrock packets.
  f.current.positionUpdatedAt = 'old'
  f.rt.working = () => ({ ...f.current, position, positionSource: 'client_prediction' })
  f.rt.movement = { snapshot: () => ({ phase: 'awaiting_server_confirmation', running: false }) }
  let waits = 0
  t.mock.method(globalThis, 'setTimeout', cb => {
    if (++waits === 3) { f.current.position = position; f.current.positionUpdatedAt = 'new' }
    return setImmediate(cb)
  })
  assert.deepEqual(await f.ports.walkTo(relay), { ok: true })
  assert.equal(waits, 3)
})

test('a predicted destination does not complete the trip or save a trail', async () => {
  const entered = deferred(), continued = deferred(), saved = [], origins = [], legs = []
  const predicted = { ...state(), position: { x: 100, y: 65.62, z: 0.5 } }
  const confirmed = state()
  const travel = createLongTravel({
    getState: () => predicted, getConfirmedState: () => confirmed,
    chunkTravel: { start: () => assert.fail('the saved pose is received before movement'), status: () => ({ busy: false }) },
    findPoint: async () => { entered.resolve(); await continued.promise; return null },
    walkTo: () => assert.fail('no relay was selected'),
    detour: async () => ({ ok: false, code: 'WAIT_FOR_CONFIRMATION' }), chunkTries: 0,
    trail: { begin: p => origins.push(p), arrive: p => saved.push(p) }, record: leg => legs.push(leg), sleep: async () => {}
  })
  travel.start({ destination: { x: 100, z: 0.5 } })
  await entered.promise
  assert.equal(saved.length, 0)
  assert.equal(travel.status().remaining, 100)
  assert.deepEqual(origins, [{ x: 0.5, y: 64, z: 0.5 }])
  assert.notEqual(travel.status().phase, 'arrived')
  confirmed.position.x = 100
  continued.resolve()
  for (let i = 0; i < 30 && travel.status().busy; i++) await new Promise(resolve => setImmediate(resolve))
  assert.equal(travel.status().phase, 'arrived')
  assert.equal(saved.length, 1)
  assert.equal(legs[0].from.x, 1)
  assert.equal(legs[0].remainingBefore, 100)
})
