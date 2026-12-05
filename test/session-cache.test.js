'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createSessionCache } = require('../src/host/session-cache')

test('behaviour reload can replay current server recipes, stack IDs and open inventory without reconnecting', () => {
  const cache = createSessionCache()
  cache.observe('start_game', { runtime_entity_id: 41n })
  cache.observe('item_registry', { itemstates: [{ runtime_id: 162, name: 'minecraft:acacia_log' }] })
  cache.observe('crafting_data', { clear_recipes: true, shaped_recipes: [{ network_id: 3466 }] })
  cache.observe('inventory_content', { window_id: 'inventory', input: [{ network_id: 162, count: 3, stack_id: 4 }] })
  cache.observe('inventory_slot', { window_id: 'inventory', slot: 0, item: { network_id: 162, count: 2, stack_id: 6 } })
  cache.observe('inventory_slot', { window_id: 'container', slot: 0, item: { network_id: 99 } })
  cache.observe('container_open', { window_id: 2, window_type: 'inventory' })
  const events = []
  cache.replay((name, packet) => events.push({ name, packet }))
  assert.equal(events.find(e => e.name === 'start_game').packet.runtime_entity_id, 41n)
  assert.equal(events.find(e => e.name === 'crafting_data').packet.shaped_recipes[0].network_id, 3466)
  assert.equal(events.find(e => e.name === 'inventory_content').packet.input[0].stack_id, 6)
  assert.equal(events.at(-1).name, 'container_open')
  cache.observe('container_close', { window_id: 2 })
  assert.equal(cache.snapshot().openContainer, null)
  cache.observe('start_game', { runtime_entity_id: 42n })
  assert.equal(cache.snapshot().inventoryKnown, false)
  assert.equal(cache.snapshot().recipePackets, 0)
})

test('a life boundary clears stack IDs, selection and open containers while keeping connection observations', () => {
  let invalidated = 0
  const cache = createSessionCache({ onInventoryInvalidated: () => { invalidated++ } })
  cache.observe('start_game', { runtime_entity_id: 41n })
  cache.observe('item_registry', { itemstates: [{ runtime_id: 3, name: 'minecraft:dirt' }] })
  cache.observe('crafting_data', { clear_recipes: true, shaped_recipes: [{ network_id: 3466 }] })
  cache.observe('inventory_content', { window_id: 'inventory', input: [{ network_id: 3, count: 2, stack_id: 6 }] })
  cache.observe('player_hotbar', { window_id: 'inventory', selected_slot: 0 })
  cache.observe('container_open', { window_id: 2, window_type: 'inventory' })
  cache.invalidateInventory()
  const events = []
  cache.replay((name, packet) => events.push({ name, packet }))
  assert.deepEqual(events.map(event => event.name), ['start_game', 'item_registry', 'crafting_data'])
  assert.equal(cache.snapshot().inventoryKnown, false)
  assert.equal(cache.snapshot().openContainer, null)
  assert.equal(invalidated, 1)
})

test('a partial inventory is replayed as received slots until a full snapshot or a new connection replaces it', () => {
  const cache = createSessionCache()
  const replay = () => { const events = []; cache.replay((name, packet) => events.push({ name, packet })); return events }
  const slot = (index, stackId) => cache.observe('inventory_slot', { window_id: 'inventory', slot: index, item: { network_id: 3, count: 2, stack_id: stackId } })
  slot(8, 6); slot(8, 7); slot(-1, 8); slot(36, 9)
  assert.deepEqual(replay(), [{ name: 'inventory_slot', packet: { window_id: 'inventory', slot: 8, item: { network_id: 3, count: 2, stack_id: 7 } } }])
  assert.equal(cache.snapshot().inventoryKnown, false)
  cache.observe('inventory_content', { window_id: 'inventory', input: [] })
  assert.deepEqual(replay().map(event => event.name), ['inventory_content'])
  cache.invalidateInventory()
  slot(8, 10)
  cache.observe('start_game', { runtime_entity_id: 42n })
  assert.deepEqual(replay().map(event => event.name), ['start_game'])
})
