'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { uses, needsSpare, bestFirst } = require('../src/modes/stronghold/bow-reserve')
const bow = slot => ({ name: 'minecraft:bow', slot, known: true, count: 1, stackId: slot + 1 })
function raw (slot, damage) {
  return { has_stack_id: true, stack_id: slot + 1, count: 1, network_id: 123, metadata: 0,
    extra: { has_nbt: true, nbt: { nbt: { type: 'compound', value: { Damage: { type: 'int', value: damage } } } } } }
}
const runtime = { raw: () => ({ version: '1.26.70' }), dragonItems: {
  name: id => id === 123 ? 'minecraft:bow' : null, rawItem: slot => raw(slot, 359)
} }

test('Nether supply storage ranks the actual received bow stacks when the item list omits wear', () => {
  const { stashableStacks } = require('../src/modes/dragon-pack-stash')
  const durability = [20, 163, 100]
  const inventory = { known: true, items: durability.map((_, i) => bow(i)) }
  const ctx = { memory: { stage: 'nether' }, shared: {}, runtime: {
    ...runtime, dragonItems: { ...runtime.dragonItems, rawItem: slot => raw(slot, 384 - durability[slot]) }
  } }
  const stored = () => stashableStacks(ctx, inventory).map(item => item.slot).sort()
  assert.deepEqual(stored(), [0, 2])
  inventory.items[1].stackId += 40
  assert.deepEqual(stored(), [0, 1], 'the previous stack in slot 1 no longer proves its durability')
})

test('a single bow with 25 uses left asks for a spare, with room and an exact stack match', () => {
  const ctx = { runtime, shared: {} }
  assert.equal(uses(bow(5), raw(5, 359), runtime), 25)
  assert.equal(needsSpare(ctx, [bow(5)]), true)
  assert.equal(needsSpare(ctx, [bow(5), bow(6)]), false)
  assert.equal(needsSpare(ctx, [{ ...bow(5), stackId: 53 }]), false)
  assert.equal(uses(bow(5), { ...raw(5, 359), extra: {} }, runtime), null)
  assert.equal(needsSpare(ctx, [bow(5), ...Array.from({ length: 33 }, () => ({ count: 1 }))]), false)
})

test('only a stronger received bow with the same current item and stack is selected in the open chest', () => {
  const stacks = [0, 1, 2, 3, 4].map(bow)
  const slots = [raw(0, 369), raw(1, 100), raw(2, 13), raw(5, 0), { ...raw(4, 0), network_id: 124 }]
  const ctx = { runtime, operations: { chest: { rawItem: index => slots[index] } } }
  assert.deepEqual(bestFirst(ctx, stacks).map(i => i.slot), [2, 1])
})

test('bank duplicate bows only after two verified weapons and the full End shooting budget are retained', () => {
  const { surplus } = require('../src/modes/stronghold/refit')
  const inventory = { known: true, items: [0, 1, 2, 3].map(bow) }
  const remaining = [25, 90, 47, 41]
  const ctx = { shared: {}, runtime: { ...runtime, dragonItems: { ...runtime.dragonItems, rawItem: slot => raw(slot, 384 - remaining[slot]) } } }
  const spare = () => surplus(ctx, inventory).map(item => item.slot).sort()
  assert.deepEqual(spare(), [0, 3])
  remaining[1] = 70
  assert.deepEqual(spare(), [0])
  remaining[1] = 40
  assert.deepEqual(spare(), [])
  remaining[1] = 90
  inventory.items[2].stackId++
  assert.deepEqual(spare(), [0])
  ctx.shared.inventoryUncertain = true
  assert.deepEqual(spare(), [])
})
