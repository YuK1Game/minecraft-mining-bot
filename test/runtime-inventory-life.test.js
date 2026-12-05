'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { performance } = require('node:perf_hooks')
const { createRuntime } = require('../src/runtime')
const { createState } = require('../src/host/state')
const { createSessionCache } = require('../src/host/session-cache')
const { createLifecycle } = require('../src/host/lifecycle')
const { createHostPacketReceiver } = require('../src/host/host')
const { resetLifeScope } = require('../src/common/shared-scopes')
const { createInventoryStore } = require('../src/inventory/inventory-store')

const air = () => ({ network_id: 0, count: 0, metadata: 0, has_stack_id: false, block_runtime_id: 0 })
const item = (id, stackId, count = 1) => ({ ...air(), network_id: id, count, has_stack_id: true, stack_id: stackId, extra: { has_nbt: 0, can_place_on: [], can_destroy: [] } })

// Real Host observations, lifecycle, Runtime and inventory controllers. Only
// transport and terrain are controlled; this never logs in or sends to a Realm.
function scene (t) {
  const parsed = createState('inventory_life_test')
  const shared = { botMode: 'quarry', autoWanted: false, loadingScreenEnded: true }
  const cache = createSessionCache({ onInventoryInvalidated: parsed.invalidateInventory })
  const sent = [], runtimes = []
  const client = { queue: (name, packet) => sent.push({ name, packet }) }
  const position = { x: 0.5, y: 66.62, z: 0.5 }
  const start = { runtime_entity_id: 1n, entity_id: 1n, current_tick: 1000n, player_position: position, rotation: { x: 0, z: 0 }, player_gamemode: 'survival', world_gamemode: 'survival', server_authoritative_inventory: true, server_authoritative_block_breaking: true, dimension: 'overworld' }
  const meta = { version: '1.26.60', startGame: start, startGameReceivedAt: performance.now() }
  const world = { applyPacket () {}, stats: () => ({ initialized: true, loadedSections: 27, version: '1.26.60' }), getBlock: (x, y, z) => ({ known: true, position: { x, y, z }, name: y < 65 ? 'minecraft:stone' : 'minecraft:air', properties: {}, boundingBox: y < 65 ? 'block' : 'empty', extra: [] }) }
  const entities = { applyPacket () {}, snapshot: () => [], nearby: () => [] }
  let current = null
  const lifecycle = createLifecycle({ client, getState: parsed.snapshot,
    onDeath: ({ deathId }) => {
      resetLifeScope(shared, `${parsed.state.connectionId}:${deathId}:dead`)
      cache.invalidateInventory()
      parsed.state.dead = true
      current?.stopActions('死亡を確認しました。')
    },
    onRespawn: result => {
      parsed.state.dead = false; parsed.state.spawnPending = false; parsed.state.health = result.health
      resetLifeScope(shared, `${parsed.state.connectionId}:${result.deathId}:alive`)
      parsed.applyPacket('server_post_move', { position: result.position })
    }
  })
  const host = {
    client, cache, world, entities, shared, meta, apiUrl: 'http://127.0.0.1:49999',
    getLife: () => ({ connectionId: parsed.state.connectionId, deathId: lifecycle.stats().deathId, dead: lifecycle.stats().dead }),
    getServerState: parsed.snapshot,
    getState: () => ({ ...parsed.snapshot(), rawSelectedSlot: parsed.state.selectedSlot, rawServerPosition: { ...parsed.state.position }, rawServerPositionUpdatedAt: parsed.state.positionUpdatedAt }),
    commitInventory: packet => { cache.observe('inventory_content', packet); parsed.applyPacket('inventory_content', packet) },
    allocate: () => -1, setPrediction () {}, setEquipmentPrediction () {}, setCapabilities: value => Object.assign(parsed.state.capabilities, value), noteProgress () {}, log () {}
  }
  const receiver = createHostPacketReceiver({ state: parsed.state, shared, meta, cache, applyState: parsed.applyPacket, world, entities, getLifecycle: () => lifecycle, getCurrent: () => current })
  const receive = receiver.receive
  receive('start_game', start)
  receive('item_registry', { itemstates: [{ runtime_id: 3, name: 'minecraft:dirt' }, { runtime_id: 47, name: 'minecraft:diamond_helmet' }, { runtime_id: 60, name: 'minecraft:shield' }] })
  receive('set_health', { health: 20 })
  Object.assign(parsed.state, { phase: 'spawned', version: '1.26.60', connectionId: 'same_socket' })
  const main = Array.from({ length: 36 }, (_, slot) => slot === 0 ? item(3, 101, 12) : air())
  receive('inventory_content', { window_id: 'inventory', input: main })
  receive('player_hotbar', { window_id: 'inventory', selected_slot: 0 })
  const create = () => { current = createRuntime(host); runtimes.push(current); return current }
  create()
  const equipment = () => {
    receive('inventory_content', { window_id: 'armor', input: [item(47, 201), air(), air(), air()] })
    receive('inventory_content', { window_id: 'offhand', input: [item(60, 202)] })
    receive('inventory_slot', { window_id: 'ui', slot: 0, item: air() })
  }
  equipment()
  const store = createInventoryStore({ shared })
  const respawn = () => {
    receive('set_health', { health: 20 })
    receive('entity_event', { runtime_entity_id: 1n, event_id: 'respawn' })
    receive('move_player', { runtime_id: 1n, position: { x: 8.5, y: 66.62, z: 8.5 }, pitch: 0, yaw: 0 })
    assert.equal(lifecycle.stats().lastResult?.serverConfirmed, true)
  }
  const reload = async () => { await current.dispose('hot_reload'); return create() }
  t.after(async () => { for (const runtime of runtimes) await runtime.dispose('test_cleanup') })
  return { host, parsed, store, cache, lifecycle, receive, respawn, reload, retire: () => current.dispose('hot_reload'), main, equipment, sent }
}

for (const [name, packet] of [
  ['set_health', { health: 0 }],
  ['update_attributes', { runtime_entity_id: 1n, attributes: [{ name: 'minecraft:health', current: 0 }] }],
  ['entity_event', { runtime_entity_id: 1n, event_id: 'death_animation' }]
]) {
  test(`Host-confirmed ${name} death retires every inventory view without death_info and reload cannot resurrect it`, async t => {
    const s = scene(t), record = s.host.shared.inventoryStore, map = s.store.map('main')
    assert.equal(map.has(0), true)
    s.receive(name, packet)
    assert.equal(s.lifecycle.stats().deathId, 1)
    assert.strictEqual(s.host.shared.inventoryStore, record, 'existing consumers retain the same cleared record')
    assert.equal(map.has(0), false)
    assert.equal(s.store.missing(['main', 'armor', 'offhand', 'cursor']).length, 42)
    assert.equal(s.parsed.state.inventory.known, false)
    assert.deepEqual(s.parsed.state.inventory.items, [])
    assert.equal(s.parsed.state.heldItem, null)
    assert.equal(s.cache.snapshot().inventoryKnown, false)
    s.respawn()
    assert.equal(s.lifecycle.stats().dead, false)
    await s.reload()
    assert.equal(s.store.known('main'), false)
    assert.equal(s.store.known('armor'), false)
    assert.equal(s.store.known('offhand'), false)
    assert.equal(s.parsed.state.inventory.known, false)
    assert.deepEqual(s.sent, [], 'the boundary is observation-only')
  })
}

test('same-life reload and the joining respawn packet preserve observations; keepInventory still needs a new-life receipt', async t => {
  const s = scene(t)
  s.receive('respawn', { runtime_entity_id: 1n, state: 1, position: { x: 0.5, y: 66.62, z: 0.5 } })
  assert.equal(s.lifecycle.stats().deathId, 0)
  await s.reload()
  assert.equal(s.store.raw('main', 0).stack_id, 101)
  assert.equal(s.store.known('armor'), true)
  s.receive('set_health', { health: 0 })
  assert.equal(s.store.known('main'), false)
  // A keepInventory world may send these while preparing the respawn. They
  // belong to the new life and must survive the later positive-health event.
  s.receive('inventory_content', { window_id: 'inventory', input: s.main })
  s.equipment()
  s.respawn()
  assert.equal(s.store.known('main'), true)
  assert.equal(s.store.known('armor'), true)
  await s.reload()
  assert.equal(s.store.raw('main', 0).stack_id, 101)
  assert.equal(s.store.raw('offhand', 0).stack_id, 202)
  assert.equal(s.parsed.state.inventory.known, true)
})

test('individual slots received after death survive reload without inventing a full inventory', async t => {
  const s = scene(t)
  s.receive('set_health', { health: 0 })
  s.respawn()
  s.receive('inventory_slot', { window_id: 'inventory', slot: 8, item: item(3, 401, 2) })
  await s.reload()
  assert.equal(s.store.raw('main', 8)?.stack_id, 401)
  assert.equal(s.store.received('main', 0), false)
  assert.equal(s.store.known('main'), false)
  assert.equal(s.parsed.state.inventory.known, false)
  assert.equal(s.cache.snapshot().inventoryKnown, false)
})

for (const delayed of [false, true]) {
  test(`${delayed ? 'late' : 'standalone'} death_info cannot leave replayable inventory behind`, async t => {
    const s = scene(t)
    if (delayed) {
      s.receive('set_health', { health: 0 })
      s.respawn()
      s.receive('inventory_content', { window_id: 'inventory', input: s.main })
      s.equipment()
    }
    s.receive('death_info', { cause: 'test', messages: [] })
    assert.equal(s.store.known('main'), false)
    assert.equal(s.parsed.state.inventory.known, false)
    assert.equal(s.cache.snapshot().inventoryKnown, false)
    await s.reload()
    assert.equal(s.store.missing(['main', 'armor', 'offhand', 'cursor']).length, 42)
    assert.deepEqual(s.parsed.state.inventory.items, [])
  })
}

test('a new connection clears Host slots and replay cache as well as the shared store', async t => {
  const s = scene(t)
  s.parsed.state.connectionId = 'next_socket'
  s.receive('start_game', { ...s.host.meta.startGame, runtime_entity_id: 2n, entity_id: 2n })
  assert.equal(s.store.missing(['main', 'armor', 'offhand', 'cursor']).length, 42)
  assert.equal(s.parsed.state.inventory.known, false)
  assert.deepEqual(s.parsed.state.inventory.items, [])
  assert.equal(s.cache.snapshot().inventoryKnown, false)
  await s.reload()
  assert.equal(s.store.received('main', 0), false)
  s.receive('inventory_slot', { window_id: 'inventory', slot: 8, item: item(3, 501, 2) })
  assert.equal(s.store.raw('main', 8).stack_id, 501)
  assert.equal(s.store.received('main', 0), false)
})

test('death confirmed after the old Runtime retires is applied before the replacement reads shared equipment', async t => {
  const s = scene(t)
  const record = s.host.shared.inventoryStore
  await s.retire()
  s.receive('set_health', { health: 0 })
  s.respawn()
  await s.reload()
  assert.strictEqual(s.host.shared.inventoryStore, record)
  assert.equal(s.store.missing(['main', 'armor', 'offhand', 'cursor']).length, 42)
  assert.equal(s.parsed.state.inventory.known, false)
})
