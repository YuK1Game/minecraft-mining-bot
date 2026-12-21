'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { observedScope } = require('../src/movement/server-position-verifier')
const { surfaceRoute } = require('../src/modes/stronghold/surface-route')
const { createDragonStronghold } = require('../src/modes/dragon-stronghold')
const goal = { x: 400, z: 0 }
const failure = { phase: 'stopped', ended: 'finished', reason: 'LONG_TRAVEL_NO_PROGRESS' }

function scene () {
  const raw = { phase: 'spawned', health: 20, dimension: 'overworld', profile: 'p', realm: { id: 'r' },
    connectionId: 's', startedAt: 'start', runtimeEntityId: '12', lifecycle: { deathId: 0 } }
  const feet = { x: 0, y: 66, z: 0 }, proof = {}
  const calls = []
  const ctx = { shared: {}, getFeet: () => ({ ...feet }), cancelled: () => false,
    getBlock: () => ({ known: true, name: 'minecraft:air', boundingBox: 'empty' }),
    runtime: { raw: () => raw, mineState: () => raw, inventory: () => ({ known: true, items: [{ name: 'minecraft:ender_eye', count: 13 }] }),
      mineConfirmPosition: async (at, options) => ({ serverConfirmed: true, scope: observedScope(raw), kind: 'server_position_volume',
        radius: options.radius, feet: at, requestId: 'req', receivedAt: Date.now(), ...proof }) },
    operations: { quarry: { travelStatus: () => ({ busy: false }) } }, hands: {},
    travelTo: async ({ destination }) => { calls.push(destination); return failure } }
  const route = () => surfaceRoute(ctx, goal)
  return { ctx, raw, feet, proof, calls, route }
}

test('a verified, repeated stall uses a flank and then returns to the original eye bearing', async () => {
  const { feet, route } = scene()
  await route().note(failure)
  assert.deepEqual(route().target, goal)
  await route().note(failure)
  const first = route()
  assert.ok(first.via && first.target.z > 40)
  Object.assign(feet, first.target)
  await first.note({ ended: 'stalled' })
  const second = route()
  assert.ok(second.via && second.target.x > first.target.x)
  await second.note({ phase: 'arrived', ended: 'finished', reason: 'LONG_TRAVEL_ARRIVED', destination: second.target })
  assert.deepEqual(route().target, goal)
})

test('no turn from an unverified pose, another life, a cancelled trip, an unrelated failure or ordinary progress', async () => {
  const { route, raw, proof, feet } = scene()
  for (const bad of [{ serverConfirmed: false }, { scope: 'old' }, { receivedAt: 4 }, { radius: 1 }, { feet: { ...feet, z: 22 } }]) {
    Object.assign(proof, bad)
    await route().note({ ended: 'spent' })
    assert.equal(route().via, false)
    for (const k of Object.keys(bad)) delete proof[k]
  }
  await route().note({ ...failure, ended: 'cancelled' })
  await route().note({ ...failure, reason: 'LONG_TRAVEL_BUSY' })
  await route().note(failure)
  feet.x += 51
  await route().note(failure)
  assert.equal(route().via, false)
  await route().note(failure)
  assert.equal(route().via, true)
  raw.lifecycle.deathId++
  assert.equal(route().via, false)
})

test('the stronghold step sends its alternate route through ordinary long travel without changing the eye fix', async () => {
  const { ctx, calls } = scene()
  const record = { stage: 'stronghold', stronghold: { departed: true, destination: { ...goal }, triangulated: true } }
  for (let i = 0; i < 3; i++) await createDragonStronghold(ctx).step(record)
  assert.deepEqual(calls.slice(0, 2), [goal, goal])
  assert.ok(calls[2].z > 40)
  assert.deepEqual(record.stronghold.destination, goal)
  assert.equal(record.stronghold.portal, undefined)
})
