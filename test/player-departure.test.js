'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createPlayerWater } = require('../src/modes/player-water')
const { dryStart } = require('../src/modes/travel-dry-start')
const { departPlayer } = require('../src/modes/player-departure')
const { createRuntimeOperations } = require('../src/runtime/runtime-operations')

function deferred () {
  let resolve, reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

// The departure uses the real Runtime travel operation, including its saved
// route read and cancellation check. Only unrelated mode attachment, disk I/O
// and the final travel actor are replaced; no Bot or Realm is involved.
function fixture (options = {}) {
  const shared = { botMode: 'player', playerWanted: true }, events = [], starts = []
  const input = { destination: { x: 96, y: 64, z: 0 } }
  const saved = { destination: { ...input.destination }, phase: 'moving', legs: 2 }
  const aborted = () => shared.playerWanted !== true
  const runtime = {
    host: { shared },
    require: name => {
      if (name === './runtime/runtime-ports') return require('../src/runtime/runtime-ports')
      if (name === './modes/mode-runtime') return { attachModeOperations () {} }
      if (name === './modes/dragon-ports') return { createDragonRuntimePorts: () => ({}) }
      if (name === './modes/player-workstation-runtime') return { createPlayerWorkstationRuntime: () => ({}) }
      assert.fail('Unexpected module ' + name)
    },
    travelRuntime: { storage: { scope: () => 'fixture', load: async () => { events.push('read-route'); return options.read ? JSON.parse(await options.read()) : saved } } },
    ensureLongTravel: () => ({ start: request => { events.push('start-travel'); starts.push(request); return { busy: true } } })
  }
  const { operations } = createRuntimeOperations(runtime)
  const ports = {
    input, aborted,
    canPack: () => options.canPack !== false,
    pack: async () => { events.push('pack'); return options.pack?.() },
    leave: async () => { events.push('leave'); return options.leave?.() },
    stillInside: () => options.stillInside === true,
    dry: async () => { events.push('dry'); return options.dry?.() },
    waterNeeded: () => options.waterNeeded === true,
    travel: (target, travelOptions) => {
      events.push('request-travel')
      assert.equal(target, input, 'The original destination request reaches Runtime')
      assert.equal(travelOptions.aborted, aborted, 'Runtime receives the same live cancellation predicate')
      return operations.quarry.travelTo(target, travelOptions)
    }
  }
  return { shared, events, starts, saved, ports, run: () => departPlayer(ports) }
}

test('player departure packs, leaves and dries once before actual Runtime travel resumes its saved route', async () => {
  const f = fixture()
  assert.deepEqual(await f.run(), { busy: true })
  assert.deepEqual(f.events, ['pack', 'leave', 'dry', 'request-travel', 'read-route', 'start-travel'])
  assert.equal(f.starts.length, 1)
  assert.deepEqual(f.starts[0], { destination: f.ports.input.destination, resume: f.saved, scope: 'fixture' })
})

test('manual stop during the final station recovery save prevents all departure operations', async () => {
  const entered = deferred(), saved = deferred()
  const f = fixture({ pack: () => { entered.resolve(); return saved.promise } })
  const pending = f.run()
  await entered.promise
  // Recovery has picked the table up and is awaiting its final durable save.
  // A completed recovery result after /stop must not authorize a new trip.
  f.shared.playerWanted = false
  saved.resolve([{ phase: 'completed', collected: true, serverConfirmed: true }])
  await assert.rejects(pending, { code: 'LONG_TRAVEL_CANCELLED' })
  assert.deepEqual(f.events, ['pack'], 'No leave, dry, travel request or travel actor starts after stop')
  assert.equal(f.starts.length, 0)
})

for (const stage of ['leave', 'dry']) {
  test(`manual stop while ${stage} is pending prevents the next departure operation`, async () => {
    const entered = deferred(), finished = deferred()
    const f = fixture({ [stage]: () => { entered.resolve(); return finished.promise } })
    const pending = f.run()
    await entered.promise
    f.shared.playerWanted = false
    finished.resolve(true)
    await assert.rejects(pending, { code: 'LONG_TRAVEL_CANCELLED' })
    assert.deepEqual(f.events, stage === 'leave' ? ['pack', 'leave'] : ['pack', 'leave', 'dry'])
    assert.equal(f.starts.length, 0)
  })
}

test('manual stop during actual Runtime saved-route loading cannot start the travel actor', async () => {
  const entered = deferred(), loaded = deferred()
  const f = fixture({ read: () => { entered.resolve(); return loaded.promise } })
  const pending = f.run()
  await entered.promise
  f.shared.playerWanted = false
  loaded.resolve(JSON.stringify(f.saved))
  await assert.rejects(pending, { code: 'LONG_TRAVEL_CANCELLED' })
  assert.deepEqual(f.events, ['pack', 'leave', 'dry', 'request-travel', 'read-route'])
  assert.equal(f.starts.length, 0)
})

test('an already stopped player starts no packing, exit, water or travel work', async () => {
  const f = fixture()
  f.shared.playerWanted = false
  await assert.rejects(f.run(), { code: 'LONG_TRAVEL_CANCELLED' })
  assert.deepEqual(f.events, [])
  assert.equal(f.starts.length, 0)
})

test('an emergency departure skips optional station packing and still starts travel once', async () => {
  const f = fixture({ canPack: false, pack: () => assert.fail('An emergency must not wait for a table') })
  assert.deepEqual(await f.run(), { busy: true })
  assert.deepEqual(f.events, ['leave', 'dry', 'request-travel', 'read-route', 'start-travel'])
  assert.equal(f.starts.length, 1)
})

test('an ordinary house exit refusal still permits departure, while a stop during that refusal does not', async () => {
  const exitError = new Error('house exit is unavailable')
  const normal = fixture({ leave: () => { throw exitError } })
  assert.deepEqual(await normal.run(), { busy: true })
  assert.equal(normal.starts.length, 1)

  const entered = deferred(), refused = deferred()
  const stopped = fixture({ leave: () => { entered.resolve(); return refused.promise } })
  const pending = stopped.run()
  await entered.promise
  stopped.shared.playerWanted = false
  refused.reject(exitError)
  await assert.rejects(pending, { code: 'LONG_TRAVEL_CANCELLED' })
  assert.deepEqual(stopped.events, ['pack', 'leave'])
  assert.equal(stopped.starts.length, 0)
})

test('remaining in water after the exit blocks the actual travel request', async () => {
  const f = fixture({ waterNeeded: true })
  await assert.rejects(f.run(), { code: 'WATER_EXIT_FAILED' })
  assert.deepEqual(f.events, ['pack', 'leave', 'dry'])
  assert.equal(f.starts.length, 0)
})

test('remaining inside the house after leave fails blocks the actual travel request', async () => {
  const f = fixture({ leave: () => false, stillInside: true })
  await assert.rejects(f.run(), { code: 'HOUSE_EXIT_FAILED' })
  assert.deepEqual(f.events, ['pack', 'leave'])
  assert.equal(f.starts.length, 0)
})
// A synthetic pool, one dry bank and independent movement and server poses.
// Exercise water.exit -> dryStart -> departure -> the Runtime route loader.
function shore (failure) {
  const f = fixture()
  let feet = { x: 0.5, y: 63.9, z: 0.5 }, received = feet, life = 1, elapsed = 0, swims = 0
  let unknown = null
  const getBlock = (x, y) => {
    if (x >= 3 && y === unknown) return { known: false }
    const name = y >= 64 ? 'air' : x >= 3 ? 'dirt' : 'water'
    return { known: true, name: 'minecraft:' + name, boundingBox: name === 'dirt' ? 'block' : 'empty' }
  }
  const sleep = async ms => {
    elapsed += ms
    if (failure === 'late' && elapsed >= 1300) received = feet
    if (failure === 'respawn' && elapsed >= 1000) life = 2
  }
  const water = createPlayerWater({
    getMode: () => 'player', shared: f.shared, agent: {}, moving: () => false, sleep,
    getBlock, getPosition: () => feet, getConfirmedPosition: () => received,
    start (target) {
      swims++
      feet = target
      if (failure === 'missing') received = null
      if (failure === 'apart') received = { ...feet, x: feet.x + 1 }
      if (failure === 'head' || failure === 'floor') {
        received = feet
        unknown = failure === 'head' ? 65 : 63
      }
    }
  })
  const landing = { scope: () => life, confirmedDry: water.confirmedDry }
  f.ports.landing = landing
  f.ports.canPack = () => !water.needed()
  f.ports.waterNeeded = water.needed
  f.ports.ground = () => f.events.push('leave-island')
  f.ports.dry = () => dryStart({ needed: water.needed, exit: () => water.exit(), sleep })
  return {
    ...f, water, swims: () => swims,
    reenter () { feet = received = { x: 0.5, y: 63.9, z: 0.5 }; failure = 'late'; elapsed = 0 },
    settle () { received = feet; unknown = null }
  }
}

for (const failure of ['missing', 'apart', 'head', 'floor']) {
  test('unconfirmed shore (' + failure + ') holds island work and travel across a dry-looking retry', async () => {
    const f = shore(failure)
    await assert.rejects(f.run(), { code: 'WATER_EXIT_FAILED' })
    assert.equal(f.water.needed(), false, 'neither pose shows water')
    assert.equal(f.water.confirmedDry(), false, 'no confirmed dry stand')
    await assert.rejects(f.run(), { code: 'WATER_EXIT_FAILED' })
    assert.deepEqual(f.events, ['leave'], 'no repeated work or island dig/stack, no route read')
    assert.equal(f.starts.length, 0)
    f.settle()
    assert.equal(f.water.confirmedDry(), true)
    await f.run()
    assert.equal(f.swims(), 1)
    assert.deepEqual(f.events.slice(-4), ['leave-island', 'request-travel', 'read-route', 'start-travel'])
    assert.equal(f.starts.length, 1)
  })
}

test('a late bank receipt within the usual settling window starts travel exactly once', async () => {
  const f = shore('late')
  await f.run()
  assert.equal(f.water.confirmedDry(), true)
  assert.equal(f.swims(), 1)
  assert.equal(f.starts.length, 1)
})

test('a wet receipt cannot start travel; a later dry one releases the hold without a second swim', async () => {
  const f = shore('wet')
  await assert.rejects(f.run(), { code: 'WATER_EXIT_FAILED' })
  assert.equal(f.water.needed(), true)
  f.settle()
  await f.run()
  assert.equal(f.swims(), 1)
  assert.equal(f.starts.length, 1)
})

test('an exit for an old life cannot release a trip or block an unrelated departure in the next life', async () => {
  const f = shore('respawn')
  await assert.rejects(f.run(), { code: 'LONG_TRAVEL_CANCELLED' })
  assert.equal(f.starts.length, 0)
  f.settle()
  await f.run()
  assert.equal(f.starts.length, 1)
})

test('without a landing observer an explicit unconfirmed exit still fails closed', async () => {
  const f = fixture({ dry: async () => ({ ok: false, reason: 'DRY_POSITION_UNCONFIRMED' }) })
  await assert.rejects(f.run(), { code: 'WATER_EXIT_FAILED' })
  assert.equal(f.starts.length, 0)
})

test('only a current scoped dry volume releases a pending landing with two dry but separated poses', async () => {
  const { confirmDeparture } = require('../src/modes/player-departure')
  const { observedScope } = require('../src/movement/server-position-verifier')
  for (const variant of ['safe', 'wet', 'missing', 'rejected', 'moved', 'old-life', 'changed-packet']) {
    const f = fixture()
    const state = { profile: 'p', realm: { id: 'r' }, startedAt: 'a', runtimeEntityId: '2', dimension: 'overworld',
      health: 18, phase: 'spawned', connectionId: 'a', lifecycle: { deathId: 0 }, positionUpdatedAt: 1 }
    const feet = { x: 6.48, y: 73, z: 3.46 }
    const ctx = { getFeet: () => feet, cancelled: f.ports.aborted,
      getBlock: (x, y, z) => ({ known: variant !== 'missing', name: y < 73 ? 'minecraft:stone' : variant === 'wet' ? 'minecraft:water' : 'minecraft:air', boundingBox: y < 73 ? 'block' : 'empty' }),
      runtime: { mineState: () => state, raw: () => state, mineConfirmPosition: async (point, { radius }) => {
        const scope = observedScope(state)
        if (variant === 'old-life') state.lifecycle.deathId++
        if (variant === 'changed-packet') state.positionUpdatedAt++
        if (variant === 'moved') feet.x++
        return { serverConfirmed: variant !== 'rejected', feet: point, scope, radius, kind: 'server_position_volume', receivedAt: Date.now(), requestId: 'pos' }
      } } }
    f.ports.landing = { scope: () => 1, pending: 1, confirmedDry: () => false, confirmStand: () => confirmDeparture(ctx) }
    if (variant === 'safe') await f.run()
    else await assert.rejects(f.run(), { code: 'WATER_EXIT_FAILED' })
    assert.equal(f.starts.length, variant === 'safe' ? 1 : 0, variant)
  }
})

test('returning to the water during a hold still allows the usual swim onto a confirmed bank', async () => {
  const f = shore('missing')
  await assert.rejects(f.run(), { code: 'WATER_EXIT_FAILED' })
  f.reenter()
  await f.run()
  assert.equal(f.swims(), 2)
  assert.equal(f.starts.length, 1)
  assert.equal(f.water.confirmedDry(), true)
})

test('a prior life cannot hold the new life on land', async () => {
  const f = shore('missing')
  await assert.rejects(f.run(), { code: 'WATER_EXIT_FAILED' })
  f.settle()
  f.ports.landing.scope = () => 2
  f.ports.landing.confirmedDry = () => assert.fail('do not carry a hold between lives')
  await f.run()
  assert.equal(f.starts.length, 1)
})
