'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { createRequire } = require('node:module')
const { setImmediate: turn } = require('node:timers/promises')
const { createWorld } = require('../src/host/world')
const { createMovement } = require('../src/movement/movement')
const { createPhysics } = require('../src/movement/physics')
const { createLongTravelRuntime } = require('../src/runtime/long-travel-runtime')
const { createLongTravel } = require('../src/travel/long-travel')
const nativeRequire = createRequire(path.resolve(__dirname, '../src/runtime.js'))

// Real packet-backed World, movement preparation and navigator. Only the
// long-travel controller factory is captured to invoke its actual Runtime port.
function receivedWorld () {
  const registry = require('prismarine-registry')('bedrock_1.26.60')
  const blocksByRuntimeId = Object.fromEntries(['air', 'stone'].map((name, i) => [i, { ...registry.blocksByName[name], stateId: registry.blocksByName[name].minStateId }]))
  const world = createWorld({ registry: { blocksByRuntimeId, blockStates: registry.blockStates, handleStartGame () {} } })
  world.applyPacket('start_game', { dimension: 'overworld' })
  const section = (x, y, z, block = 0) => world.applyPacket('subchunk', { dimension: 0, cache_enabled: false, origin: { x, y, z }, entries: [{ dx: 0, dy: 0, dz: 0, result: 'success', payload: Buffer.from([9, 1, y & 255, 1, block * 2]) }] })
  for (let x = -1; x <= 12; x++) for (let z = -2; z <= 2; z++) { section(x, 3, z, 1); section(x, 4, z) }
  return { world, section }
}

function runtimeScene (world, { position = { x: 0.5, y: 65.62, z: 0.5 }, onPreview } = {}) {
  let ports, reads = 0, runtimeLife = 0
  const calls = [], queued = [], requests = []
  const getBlock = world.getBlock
  world.getBlock = (...args) => { reads++; return getBlock(...args) }
  const state = { phase: 'spawned', health: 20, position, gameMode: 'survival', dimension: 'overworld', rotation: { yaw: -90, pitch: 0 },
    profile: 'offline', realm: { id: 'fixture' }, connectionId: 'connection-1', startedAt: '2026-12-01T00:00:00Z', runtimeEntityId: '1', lifecycle: { deathId: 0 }, inventory: { items: [] } }
  const snapshot = () => structuredClone(state)
  const rt = {
    host: { shared: {}, world, log () {} }, working: snapshot, raw: snapshot, quarryState: snapshot,
    allActors: () => [], actualLifeId: () => runtimeLife,
    require: name => name === './travel/long-travel' ? { createLongTravel: options => { ports = options; return { status: () => ({ busy: false }) } } } : nativeRequire(name),
    createChunkTravel: () => ({}), requireIdle () {},
    requestQuarryTerrain: async (...args) => { requests.push(args) },
    operations: { quarry: { requestTerrainAbove: async () => { requests.push('above') } }, mining: { start: () => assert.fail('planning started mining') } }
  }
  const movement = createMovement({ world, client: { queue: (...args) => queued.push(args) }, getState: () => rt.motionOrigin ?? snapshot(), startGame: { current_tick: 0 }, version: '1.26.60' })
  rt.movement = movement
  const previewAsync = movement.previewAsync
  movement.preview = () => assert.fail('a long-travel candidate used synchronous movement planning')
  movement.previewAsync = (target, options) => {
    calls.push({ target: { ...target }, waterExit: options.waterExit === true })
    onPreview?.({ calls, rt, state })
    return previewAsync(target, options)
  }
  createLongTravelRuntime(rt).ensureLongTravel()
  return { ports, rt, state, calls, queued, requests, reads: () => reads, changeRuntimeLife: () => { runtimeLife++ }, feet: () => ({ x: state.position.x, y: state.position.y - 1.62, z: state.position.z }) }
}

for (const change of ['unrelated', 'read_section', 'position', 'life', 'runtime_life', 'cancel']) {
  test(`live relay coarse search yields and handles ${change} before local planning`, async t => {
    const { world, section } = receivedWorld(), controller = new AbortController(), f = runtimeScene(world)
    let clock = 0, changed = false, readsAtChange
    t.mock.method(Date, 'now', () => ++clock)
    setImmediate(() => {
      changed = true
      if (change === 'unrelated') section(100, 4, 100)
      else if (change === 'read_section') world.applyPacket('update_block', { position: { x: 0, y: 64, z: 0 }, block_runtime_id: 1, layer: 0 })
      else if (change === 'position') f.state.position.x += 0.1
      else if (change === 'life') f.state.lifecycle.deathId++
      else if (change === 'runtime_life') f.changeRuntimeLife()
      else controller.abort()
      readsAtChange = f.reads()
    })
    const pending = f.ports.findPoint(f.feet(), { x: 180, z: 0 }, { signal: controller.signal })
    if (change === 'unrelated') {
      const point = await pending
      assert.ok(point?.x > 0.5)
      assert.ok(f.calls.length > 0, 'the actual coarse route reached ordinary movement preparation')
    } else {
      await assert.rejects(pending, error => change === 'cancel' ? error.name === 'AbortError' : error.code === (change === 'read_section' ? 'COARSE_ROUTE_STALE' : 'NAVIGATION_CONTEXT_CHANGED'))
      assert.deepEqual(f.calls, [], 'an invalid coarse route cannot start local candidates')
      assert.equal(f.reads(), readsAtChange)
      if (change === 'read_section') {
        assert.ok(Number.isFinite(f.rt.host.shared.longTravelStaleAt))
        assert.equal(f.rt.host.shared.longTravelLenientUntil, undefined, 'one rejected plan counts only once')
      }
    }
    assert.equal(changed, true, 'the search yielded to the received update')
    assert.deepEqual(f.queued, [])
    assert.deepEqual(f.requests, [])
  })
}

for (const change of ['unrelated', 'read_section', 'position', 'cancel']) {
  test(`live relay ordinary movement slices handle ${change} without a later candidate`, async t => {
    const { world, section } = receivedWorld(), controller = new AbortController()
    let clock = 0, changed = false, readsAtChange
    // Deterministic planning time: force a slice inside the real local search.
    t.mock.method(performance, 'now', () => (clock += 0.5))
    const f = runtimeScene(world, { onPreview: () => {
      if (f.calls.length !== 1) return
      setImmediate(() => {
        changed = true
        if (change === 'unrelated') section(100, 4, 100)
        else if (change === 'read_section') world.applyPacket('update_block', { position: { x: 0, y: 64, z: 0 }, block_runtime_id: 1, layer: 0 })
        else if (change === 'position') f.state.position.x += 0.1
        else controller.abort()
        readsAtChange = f.reads()
      })
    } })
    const pending = f.ports.findPoint(f.feet(), { x: 30, z: 0 }, { signal: controller.signal })
    if (change === 'unrelated') assert.ok((await pending)?.x > 0.5)
    else {
      await assert.rejects(pending, error => change === 'cancel' ? error.name === 'AbortError' : error.code === (change === 'read_section' ? 'COARSE_ROUTE_STALE' : 'NAVIGATION_CONTEXT_CHANGED'))
      assert.equal(f.reads(), readsAtChange, 'invalidated search performs no more terrain reads')
    }
    assert.equal(changed, true)
    assert.equal(f.calls.length, 1)
    await turn()
    assert.equal(f.calls.length, 1, 'no late candidate is published or started')
    assert.deepEqual(f.queued, [])
    assert.deepEqual(f.requests, [])
  })
}

for (const change of ['idle_metadata', 'velocity']) {
  test(`native idle ticks ${change === 'idle_metadata' ? 'preserve' : 'invalidate'} a yielded relay: ${change}`, async t => {
    const { world } = receivedWorld()
    let clock = 0, updating = true, ticks = 0, physical
    t.mock.method(performance, 'now', () => (clock += 0.5))
    const physics = createPhysics({ world, allowWater: true })
    const f = runtimeScene(world, { onPreview: () => {
      if (f.calls.length === 1) setImmediate(advance)
    } })
    physical = physics.step(physics.fromServer(f.state), {})
    f.state.position = physics.toServerPosition(physical)
    f.state.positionSource = 'client_prediction'
    f.state.predicted = { position: { ...f.state.position }, physicsState: physical }
    function advance () {
      if (!updating) return
      ticks++
      physical = physics.step(physical, {})
      if (change === 'velocity') physical.velocity.x = 0.1
      physical.tick = ticks
      physical.updatedAt = `idle-tick-${ticks}`
      physical.contactAdjustment = { diagnosticTick: ticks }
      f.state.position = physics.toServerPosition(physical)
      f.state.positionUpdatedAt = `idle-tick-${ticks}`
      f.state.predicted = { position: { ...f.state.position }, physicsState: physical, updatedAt: f.state.positionUpdatedAt }
      if (change === 'idle_metadata') setImmediate(advance)
    }
    try {
      const pending = f.ports.findPoint(f.feet(), { x: 30, z: 0 })
      if (change === 'velocity') await assert.rejects(pending, { code: 'NAVIGATION_CONTEXT_CHANGED' })
      else { assert.ok((await pending)?.x > 0.5); assert.ok(ticks >= 2, 'multiple native idle ticks ran during ordinary movement planning') }
      assert.equal(f.calls.length, 1)
      assert.deepEqual(f.queued, [])
    } finally { updating = false }
  })
}

test('a pre-cancelled live relay never reads terrain or queues input', async () => {
  const { world } = receivedWorld(), f = runtimeScene(world), controller = new AbortController()
  controller.abort()
  const before = f.reads()
  await assert.rejects(f.ports.findPoint(f.feet(), { x: 180, z: 0 }, { signal: controller.signal }), { code: 'LONG_TRAVEL_CANCELLED' })
  assert.equal(f.reads(), before)
  assert.deepEqual(f.calls, [])
  assert.deepEqual(f.queued, [])
})

test('fast failed relay candidates yield, deduplicate and retain unsupported-origin safety', async t => {
  const { world } = receivedWorld()
  let clock = 0, attemptsAtTurn = null
  t.mock.method(performance, 'now', () => (clock += 0.5))
  const f = runtimeScene(world, { position: { x: 0.5, y: 65.92, z: 0.5 }, onPreview: () => {
    if (f.calls.length === 1) setImmediate(() => { attemptsAtTurn = f.calls.length })
  } })
  assert.equal(await f.ports.findPoint(f.feet(), { x: 30, z: 0 }), null)
  assert.ok(f.calls.length > 20, 'the actual search exhausted local and sampled fallback candidates')
  assert.ok(attemptsAtTurn > 0 && attemptsAtTurn < f.calls.length, 'short failed previews also let macrotasks run')
  assert.equal(new Set(f.calls.map(c => JSON.stringify(c))).size, f.calls.length)
  assert.deepEqual(f.queued, [])
  assert.deepEqual(f.requests, [])
})

test('the live shore branch uses real asynchronous water-exit physics', async () => {
  const world = { revision: () => 1, getBlock: (x, y, z) => {
    const name = y <= 62 || z >= 1 && y <= 64 ? 'stone' : z < 1 && y <= 64 ? 'water' : 'air'
    return { known: true, name: `minecraft:${name}`, boundingBox: name === 'stone' ? 'block' : 'empty', properties: name === 'water' ? { liquid_depth: 0 } : {}, extra: [] }
  } }
  const f = runtimeScene(world, { position: { x: 0.5, y: 65.72, z: 0.5 } })
  const point = await f.ports.findPoint(f.feet(), { x: 0.5, z: 30 })
  assert.deepEqual(point, { x: 0.5, y: 65, z: 1.5, waterExit: true })
  assert.equal(f.calls.length, 1)
  assert.equal(f.calls[0].waterExit, true)
  assert.deepEqual(f.queued, [])
})

test('real relay selection keeps both armed and empty-handed travellers away from shooters', async () => {
  for (const armed of [false, true]) {
    const { world } = receivedWorld(), f = runtimeScene(world)
    const enemy = { hostile: true, alive: true, entityType: 'minecraft:skeleton', position: { x: 8.5, y: 65.62, z: 0.5 } }
    f.rt.allActors = () => [enemy]
    f.state.emptyHandedPrep = !armed
    f.state.inventory.items = armed ? [{ name: 'minecraft:diamond_sword', count: 1 }] : []
    const point = await f.ports.findPoint(f.feet(), { x: 30, z: 0.5 })
    assert.ok(point, `armed=${armed}`)
    assert.ok(Math.hypot(point.x - enemy.position.x, point.z - enemy.position.z) >= 6)
    assert.deepEqual(f.queued, [])
  }
})

test('the trip restarts invalidated planning from fresh feet without stale chunk or dig fallbacks', async () => {
  let resolveWait, resume, nextPlan, attempts = 0
  const waiting = new Promise(resolve => { resolveWait = resolve })
  const release = new Promise(resolve => { resume = resolve })
  const plannedAgain = new Promise(resolve => { nextPlan = resolve })
  const state = { phase: 'spawned', health: 20, position: { x: 0.5, y: 65.62, z: 0.5 } }, starts = []
  const travel = createLongTravel({ getState: () => state,
    chunkTravel: { start: async () => { starts.push('chunk') }, status: () => ({ busy: false }), cancel: async () => {} },
    walkTo: async () => { starts.push('walk'); return { ok: true } },
    detour: async () => { starts.push('detour') },
    findPoint: async (feet, destination, { signal }) => {
      if (++attempts === 1) throw Object.assign(new Error('received terrain changed'), { code: 'COARSE_ROUTE_STALE' })
      nextPlan(feet)
      return new Promise(resolve => signal.addEventListener('abort', () => resolve(null), { once: true }))
    },
    sleep: async () => { resolveWait(); await release }
  })
  travel.start({ destination: { x: 100, z: 0 } })
  await waiting
  assert.deepEqual(starts, [])
  assert.equal(travel.status().failures, 0)
  state.position.x = 4.5
  resume()
  assert.equal((await plannedAgain).x, 4.5)
  await travel.cancel()
  assert.deepEqual(starts, [])
})

test('the relay has one deadline and resumes local candidates rather than repeating wide search', async t => {
  const { world } = receivedWorld()
  const f = runtimeScene(world)
  const requirePort = f.rt.require
  let clock = 0, plans = 0
  t.mock.method(performance, 'now', () => clock)
  f.rt.require = name => name === './travel/coarse-route' ? { planCoarseRouteAsync: async options => {
    plans++
    assert.ok(options.maxMs <= 20)
    clock += 21
    options.cancelled()
  } } : requirePort(name)
  const goal = { x: 35, z: 0.5 }
  await assert.rejects(f.ports.findPoint(f.feet(), goal, { budgetMs: 20 }), { code: 'RELAY_PLAN_BUDGET' })
  assert.equal(f.calls.length, 0)
  let first
  f.rt.movement.previewAsync = async target => {
    if (!first) { first = target; clock += 21 }
    return { ready: true }
  }
  await assert.rejects(f.ports.findPoint(f.feet(), goal, { budgetMs: 20 }), { code: 'RELAY_PLAN_BUDGET' })
  const next = await f.ports.findPoint(f.feet(), goal, { budgetMs: 20 })
  assert.notDeepEqual(next, first, 'the timed-out candidate cannot starve later candidates')
  assert.equal(plans, 1)
  assert.equal(f.queued.length, 0)
})
// Narrow water channel at y=63. While the body bobs 0.7 above that
// surface, nearer low ground beyond the banks is too far down for an exit.
// There is one open end four cells east. No network input is sent.
const swimmer = { x: 0.5, y: 63.7, z: 0.5 }
const landing = { x: 4.5, y: 64, z: 0.5 }
function channel (x, y, z) {
  const water = x >= 0 && x < 4 && z === 0
  const wall = !water && x >= -1 && x < 4 && Math.abs(z) <= 1
  const floor = wall ? 66 : x >= 4 ? 64 : 63
  const name = water && y === 63 ? 'water' : y < floor ? 'stone' : 'air'
  return { known: true, name: 'minecraft:' + name, boundingBox: name === 'stone' ? 'block' : 'empty', properties: name === 'water' ? { liquid_depth: 0 } : {}, extra: [] }
}

function swimmerExit (getBlock) {
  const { createPlayerWater } = require('../src/modes/player-water')
  const { planWaterExit } = require('../src/movement/water-exit')
  const physics = createPhysics({ world: { getBlock }, allowWater: true })
  const from = physics.fromServer({ position: { ...swimmer, y: swimmer.y + 1.62 }, gameMode: 'survival' })
  Object.assign(from, { isInWater: true, onGround: false, velocity: { x: 0, y: 0, z: 0 } })
  let feet = swimmer
  const calls = []
  const water = createPlayerWater({
    getMode: () => 'player', shared: { playerWanted: true }, agent: {}, moving: () => false, sleep: async () => {},
    getBlock, getPosition: () => feet, getConfirmedPosition: () => swimmer,
    start (target) {
      const route = planWaterExit({ physics, initial: from, target })
      calls.push({ target, ready: route.ready })
      if (!route.ready) throw new Error(route.reason)
      feet = route.exitFrames.at(-1).state.position
    }
  })
  return { calls, exit: () => water.exit() }
}

test('a viable bank reaches the eight player attempts without confirming a predicted landing', async () => {
  const f = swimmerExit(channel)
  const out = await f.exit()
  assert.deepEqual(f.calls, [{ target: landing, ready: true }])
  assert.deepEqual(out, { ok: false, reason: 'DRY_POSITION_UNCONFIRMED' })
})

test('a viable bank reaches the twelve relay previews before ordinary route fallback', async () => {
  const f = runtimeScene({ revision: () => 1, getBlock: channel }, { position: { ...swimmer, y: swimmer.y + 1.62 } })
  const point = await f.ports.findPoint(f.feet(), { x: 40, z: 0.5 })
  assert.deepEqual(point, { ...landing, waterExit: true })
  assert.deepEqual(f.calls, [{ target: landing, waterExit: true }])
  assert.deepEqual(f.queued, [])
})

test('without a received bank neither budget expands, nor does a low candidate become passable', async () => {
  const getBlock = (x, y, z) => x >= 4 ? { known: false } : channel(x, y, z)
  const player = swimmerExit(getBlock)
  const out = await player.exit()
  assert.equal(out.ok, false)
  assert.match(out.reason, /within six blocks/)
  assert.equal(player.calls.length, 8)
  assert.ok(player.calls.every(call => !call.ready && call.target.y === 63))
  const f = runtimeScene({ revision: () => 1, getBlock }, { position: { ...swimmer, y: swimmer.y + 1.62 } })
  const point = await f.ports.findPoint(f.feet(), { x: 40, z: 0.5 })
  assert.notEqual(point?.waterExit, true)
  assert.equal(f.calls.filter(call => call.waterExit).length, 12)
  assert.deepEqual(f.queued, [])
})
test('shore ranking retains the exact horizontal, ascent and descent limits of the tape', () => {
  const { withinExitRange } = require('../src/movement/water-ledges')
  const origin = { x: 0.5, y: 0, z: 0.5 }
  // The tape measures from the actual feet to the centre of an integer cell.
  const target = { x: 6, y: 0, z: 0 }
  assert.ok(withinExitRange(origin, 0, target))
  assert.ok(!withinExitRange({ ...origin, x: 0.499 }, 0, target))
  assert.ok(withinExitRange({ ...origin, y: 0.6 }, 0, target))
  assert.ok(!withinExitRange({ ...origin, y: 0.601 }, 0, target))
  assert.ok(withinExitRange({ ...origin, y: 0.4 }, 0, { ...target, y: 2 }))
  assert.ok(!withinExitRange({ ...origin, y: 0.399 }, 0, { ...target, y: 2 }))
  assert.ok(withinExitRange(origin, 5, { ...target, y: 6 }), 'sunken: ascent starts at the surface')
})

test('equal-distance banks retain the relay direction tie-break but the player keeps its stable order', () => {
  const { ledges } = require('../src/movement/water-ledges')
  const both = (x, y, z) => channel(Math.abs(x), y, z)
  const west = { x: -3.5, y: 64, z: 0.5 }
  assert.deepEqual(ledges(both, swimmer)[0], west)
  assert.deepEqual(ledges(both, swimmer, { toward: { x: 40, z: 0.5 } })[0], landing)
  assert.deepEqual(ledges(both, swimmer, { toward: { x: -40, z: 0.5 } })[0], west)
})
