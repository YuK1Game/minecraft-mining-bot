'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { receivedItem, damageOf } = require('../src/inventory/response-delta')

const helmet = damage => ({ network_id: 7, count: 1, metadata: 0, has_stack_id: true, stack_id: 40, block_runtime_id: 0,
  extra: { has_nbt: true, nbt: { version: 1, nbt: { type: 'compound', name: '', value: { Damage: { type: 'int', value: damage } } } }, can_place_on: [], can_destroy: [] } })
const row = correction => ({ slot: 0, hotbar_slot: 0, count: 1, item_stack_id: 77, custom_name: '', filtered_custom_name: '', durability_correction: correction })

// Live 2026-12-05 22:01-22:04 JST: every equip of the spare iron armor answered with its damage as the correction,
// 「受理応答のアイテム補正には実スロットの再受信が必要です」, and the Bot walked on with no armor worn.
test('a correction equal to the damage the item already carries is taken; any other is still refused', () => {
  assert.equal(damageOf(helmet(12)), 12)
  assert.deepEqual(receivedItem(helmet(12), row(12)), { ...helmet(12), stack_id: 77 })
  assert.deepEqual(receivedItem(helmet(0), row(0)), { ...helmet(0), stack_id: 77 })
  assert.throws(() => receivedItem(helmet(12), row(13)), /再受信/)
  assert.throws(() => receivedItem(helmet(0), row(5)), /再受信/)
  const plain = { ...helmet(0), extra: { has_nbt: false, can_place_on: [], can_destroy: [] } }
  assert.throws(() => receivedItem(plain, row(3)), /再受信/)
})
