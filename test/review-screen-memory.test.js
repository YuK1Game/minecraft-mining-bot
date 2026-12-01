'use strict'

// Live 2026-12-02 05:35-05:48 JST: a reload of the behaviour code in the middle of a swap; the server kept the
// inventory screen, the new crafting instance had never seen it, and every swap timed out at its opening.
const test = require('node:test')
const assert = require('node:assert/strict')
const { createCrafting } = require('../src/actions/crafting')

function instance (screenMemory) {
  const sent = []
  const client = { queue: (name, packet) => sent.push([name, packet]) }
  const crafting = createCrafting({ client, getState: () => ({ phase: 'spawned', gameMode: 'survival', runtimeEntityId: '41', health: 20 }), ...(screenMemory ? { screenMemory } : {}) })
  return { crafting, sent }
}

test('the last inventory screen is remembered across a reload and closed when an opening gets no answer', () => {
  const memory = {}
  const before = instance(memory)
  before.crafting.applyPacket('container_open', { window_id: 37, window_type: 'inventory', coordinates: { x: 0, y: 0, z: 0 } })
  assert.deepEqual(memory.inventoryScreen, { id: 37, type: 'inventory' })
  // The reload: a new instance, the same memory, and no screen open as far as it knows.
  const after = instance(memory)
  assert.equal(after.crafting.forgetServerScreen(), true)
  assert.deepEqual(after.sent, [['container_close', { window_id: 37, window_type: 'inventory', server: false }]])
})

test('without a memory, or with none recorded, nothing is closed', () => {
  assert.equal(instance(null).crafting.forgetServerScreen(), false)
  const empty = instance({})
  assert.equal(empty.crafting.forgetServerScreen(), false)
  assert.deepEqual(empty.sent, [])
  // A chest is no inventory screen: it is not remembered.
  const memory = {}, chest = instance(memory)
  chest.crafting.applyPacket('container_open', { window_id: 5, window_type: 'container', coordinates: { x: 0, y: 0, z: 0 } })
  assert.equal(memory.inventoryScreen, undefined)
})
