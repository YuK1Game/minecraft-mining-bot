'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { createEntities } = require('../src/host/entities')
const { createWorkingStateReader } = require('../src/runtime/working-state')

function reader (entities) {
  let builds = 0
  return createWorkingStateReader({ host: {
    entities, shared: { inventoryStore: { revision: 0 } },
    getServerFields: () => ({}),
    getState: () => ({ build: ++builds })
  } })
}

test('the working-state fingerprint uses received revisions, not a scan or a headcount', () => {
  const entities = createEntities()
  entities.applyPacket('add_entity', { runtime_id: 4, unique_id: 5, entity_type: 'zombie', position: { x: 0, y: 64, z: 0 } })
  const read = reader({ ...entities, stats: () => assert.fail('the fast path must not scan entities') })
  assert.equal(read().build, 1)
  assert.equal(read().build, 1)
  entities.applyPacket('move_entity', { runtime_entity_id: 4, position: { x: 1, y: 64, z: 0 } })
  assert.equal(entities.stats().size, 1)
  assert.equal(read().build, 2, 'the same actor moved between synchronous reads')
  assert.equal(read().build, 2)
  entities.applyPacket('change_dimension', { dimension: 1 })
  assert.equal(read().build, 3)
})

test('working-state supports unversioned adapters with either count field', () => {
  for (const key of ['size', 'total']) {
    let count = 2
    const read = reader({ stats: () => ({ [key]: count }) })
    assert.equal(read().build, 1)
    assert.equal(read().build, 1)
    count++
    assert.equal(read().build, 2)
  }
})

test('world, connection and same-count replacements refresh even when the counter restarts', () => {
  const fields = { connectionId: 'c1', dimension: 'overworld' }
  let builds = 0
  const host = {
    shared: { inventoryStore: { revision: 0 } }, entities: createEntities(), world: {},
    getServerFields: () => fields, getState: () => ({ build: ++builds, id: host.entities.get(4)?.uniqueId })
  }
  const spawn = id => host.entities.applyPacket('add_entity', { runtime_id: 4, unique_id: id, entity_type: 'zombie', position: { x: 2, y: 64, z: 0 } })
  const read = createWorkingStateReader({ host })
  spawn(5)
  assert.equal(read().id, '5')
  spawn(6)
  assert.equal(read().id, '6')
  assert.equal(read().build, 2)
  host.entities = createEntities()
  spawn(7); spawn(8)
  assert.equal(read().id, '8', 'new store, same revision')
  assert.equal(read().build, 3)
  fields.connectionId = 'c2'
  assert.equal(read().build, 4)
  fields.dimension = 'nether'
  assert.equal(read().build, 5)
  host.world = {}
  assert.equal(read().build, 6)
  host.entities.applyPacket('start_game', { dimension: 0 })
  assert.equal(read().id, undefined)
})

test('no new packet: a quiet track ages and a stale actor expires while the revision stays fixed', async t => {
  let now = Date.parse('2026-01-01T00:00:00Z')
  t.mock.method(Date, 'now', () => now)
  const entities = createEntities({ clock: () => new Date(now).toISOString(), now: () => now })
  const { createActorReader } = require('../src/runtime/runtime-observation-views')
  const { evaluateThreats } = require('../src/combat/threats')
  const actors = createActorReader(entities)
  const state = { dimension: 'overworld', position: { x: 0, y: 64, z: 0 }, health: 20 }
  let builds = 0
  const read = createWorkingStateReader({ host: {
    entities, shared: { inventoryStore: { revision: 0 } },
    getServerFields: () => state, getState: () => ({ ...state, build: ++builds })
  } })
  entities.applyPacket('start_game', { dimension: 0 })
  entities.applyPacket('add_entity', { runtime_id: 4, unique_id: 5, entity_type: 'creeper', position: { x: 5.2, y: 64, z: 0 } })
  now += 50
  entities.applyPacket('move_entity', { runtime_entity_id: 4, position: { x: 5, y: 64, z: 0 } })
  const version = entities.version()
  const lastHeard = actors()[0].updatedAt
  assert.equal(evaluateThreats(read(), actors()).threats.length, 1)
  assert.equal(entities.motion(4).stationary, false)
  now += 301
  assert.equal(entities.motion(4).ageMs, 301)
  assert.equal(entities.motion(4).stationary, true)
  await Promise.resolve()
  now += 6 * 60 * 1000
  const threats = evaluateThreats(read(), actors())
  assert.equal(builds, 2, 'the working state is never retained into the next turn')
  assert.equal(entities.version(), version)
  assert.equal(entities.motion(4).ageMs, 360301)
  assert.equal(threats.threats.length, 0)
  assert.equal(threats.ignored[0].reason, 'stale')
  assert.equal(threats.ignored[0].lastHeardAt, lastHeard)
})
