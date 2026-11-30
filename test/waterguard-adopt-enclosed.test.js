'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { builderWorld } = require('./helpers/waterguard-builder-world')
const { adoptEnclosed } = require('../src/modes/house/waterguard-stages')

const stateOf = (w, missing, ready = true) => ({ starter: { ready, owned: w.dry.temporarySteps.map(step => step.id).filter(id => !missing.includes(id)) } })

// Live 2026-11-30 13:06 JST: 113 of 114 temporary parts had a receipt; the door had none, and stood open.
test('an open starter door with no receipt, between walls the Bot placed, is the Bot\'s own', t => {
  const w = builderWorld(t, { built: true }), door = w.dry.temporarySteps.find(step => step.component === 'starter.door')
  const lower = w.getBlock(door.position.x, door.position.y, door.position.z)
  w.put(door.position, lower.name.replace(/^minecraft:/, ''), { ...lower.properties, open_bit: 1 })
  const state = stateOf(w, [door.id])
  assert.deepEqual(adoptEnclosed(state, w.dry, w.getBlock), [door.id])
  assert.ok(state.starter.owned.includes(door.id))
  assert.deepEqual(adoptEnclosed(state, w.dry, w.getBlock), [], 'once')
})

test('a part beside another part with no receipt is not adopted, nor anything before the starter is registered', t => {
  const w = builderWorld(t, { built: true }), door = w.dry.temporarySteps.find(step => step.component === 'starter.door')
  const beside = w.dry.temporarySteps.find(step => step !== door && step.cells.some(c => Math.abs(c.x - door.position.x) + Math.abs(c.y - door.position.y) + Math.abs(c.z - door.position.z) === 1))
  const state = stateOf(w, [door.id, beside.id])
  assert.equal(adoptEnclosed(state, w.dry, w.getBlock).includes(door.id), false)
  assert.deepEqual(adoptEnclosed(stateOf(w, [door.id], false), w.dry, w.getBlock), [])
})

test('a door cell that holds something else is not adopted', t => {
  const w = builderWorld(t, { built: true }), door = w.dry.temporarySteps.find(step => step.component === 'starter.door')
  w.put(door.position, 'cobblestone')
  assert.deepEqual(adoptEnclosed(stateOf(w, [door.id]), w.dry, w.getBlock), [])
})

test('a wall with no receipt keeps waiting for its exact receipt', t => {
  const w = builderWorld(t, { built: true }), wall = w.dry.temporarySteps.find(step => step.component === 'starter.wall')
  assert.deepEqual(adoptEnclosed(stateOf(w, [wall.id]), w.dry, w.getBlock), [])
})
