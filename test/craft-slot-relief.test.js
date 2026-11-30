'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { relieveFullBag } = require('../src/modes/craft-slot-relief')

// Live 2026-12-01 04:51-05:10 JST: every slot taken, a stone pickaxe refused for want of a slot 230 times.
function scene (names) {
  let items = names.map((name, slot) => ({ slot, name: 'minecraft:' + name, count: /cobblestone|slab/.test(name) ? 60 : 1 }))
  const dropped = [], logs = []
  let feet = { x: 0.5, y: 64, z: 0.5 }
  const ctx = { shared: { dragonPackAt: Date.now() + 60000 }, memory: { early: {} }, cancelled: () => false, log: line => logs.push(line),
    runtime: { inventory: () => ({ known: true, items }) }, getFeet: () => feet, cells: () => new Map([['a', { x: 4, y: 64, z: 0 }]]),
    walk: async to => { feet = { ...to }; return true }, hands: { why: () => null },
    drop: async (slot, count) => { dropped.push(items.find(item => item.slot === slot).name); items = items.filter(item => item.slot !== slot); return { phase: 'completed', count } } }
  return { ctx, dropped, logs, count: () => items.length }
}
// Nothing the ordinary discard throws: ingots, one piece of leather armour, a pickaxe.
const full = [...Array.from({ length: 34 }, () => 'iron_ingot'), 'leather_leggings', 'stone_pickaxe']

test('a craft refused for want of a slot frees one at once, even inside the pack room\'s rest', async () => {
  const s = scene(full)
  assert.equal(await relieveFullBag(s.ctx, 'クラフト結果を置く空きスロットがありません。'), true)
  assert.deepEqual(s.dropped, ['minecraft:leather_leggings'])
  assert.equal(s.count(), 35)
})

test('another refusal, or a bag with nothing to give up, changes nothing', async () => {
  const s = scene(full)
  assert.equal(await relieveFullBag(s.ctx, '材料が不足しています'), false)
  assert.deepEqual(s.dropped, [])
  const none = scene([...full.slice(0, 34), 'iron_ingot', 'stone_pickaxe'])
  assert.equal(await relieveFullBag(none.ctx, 'クラフト結果を置く空きスロットがありません。'), false)
  assert.deepEqual(none.dropped, [])
})
