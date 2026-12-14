'use strict'
// One rule for what a target's failures say (src/modes/goal/target-memory.js).
const test = require('node:test')
const assert = require('node:assert/strict')
const { targetMemory, RESTS, LONG_MS } = require('../src/modes/goal/target-memory')

test('rests of 5 and 30 minutes, then out until a received block round it changes; an unreceived one changes nothing', () => {
  let t = 0
  const blocks = new Map(), unseen = new Set()
  const getBlock = (x, y, z) => unseen.has(`${x},${y},${z}`) ? { known: false } : { known: true, name: blocks.get(`${x},${y},${z}`) ?? 'minecraft:dirt' }
  const shared = {}
  const memory = () => targetMemory(shared, 'mineEntries', { getBlock, now: () => t })
  const entrance = { x: 10, y: 70, z: 10 }
  memory().fail('mine:a', entrance)
  assert.equal(memory().out('mine:a'), true)
  t += RESTS[0]
  assert.equal(memory().out('mine:a'), false)
  memory().fail('mine:a', entrance)
  t += RESTS[1]
  assert.equal(memory().out('mine:a'), false)
  memory().fail('mine:a', entrance)
  t += RESTS[1] * 3
  assert.equal(memory().out('mine:a'), true)
  unseen.add('10,69,10')
  assert.equal(memory().out('mine:a'), true, 'a cell not received now reads as it was')
  unseen.clear()
  blocks.set('10,69,10', 'minecraft:cobblestone')
  assert.equal(memory().out('mine:a'), false, 'the floor was mended')
  memory().clear('mine:a')
  assert.equal(memory().fails('mine:a'), 0)
  memory().fail('mine:b', entrance); memory().fail('mine:b', entrance); memory().fail('mine:b', entrance)
  t += LONG_MS
  assert.equal(memory().out('mine:b'), false, 'once more after the long rest')
})

test("the home's one fishing spot is never held out past the longest rest", () => {
  let t = 0
  const { cellRest } = require('../src/modes/supply-cell-rest')
  const shared = {}
  const spot = { x: 1, y: 62, z: 1 }
  const rest = () => cellRest(shared, 'overworld:fishing-spot', { now: () => t, getBlock: () => ({ known: true, name: 'minecraft:water' }) })
  for (let i = 0; i < 5; i++) { rest().miss(spot, 2, 2); assert.equal(rest().resting(spot), true); t += RESTS[RESTS.length - 1] }
  assert.equal(rest().resting(spot), false)
})

test('a provisional failure restores its displaced entry and does not roll back a newer attempt', () => {
  const shared = {}, memory = targetMemory(shared, 'test', { now: () => 100 })
  const cell = { x: 4, y: 0, z: 3 }
  for (let i = 0; i < 512; i++) memory.fail('old:' + i)
  const before = structuredClone(shared.test)
  const undo = memory.reserve('column', cell)
  assert.equal(memory.fails('column'), 1)
  assert.equal(Object.keys(shared.test).length, 512)
  assert.equal(undo(), true)
  assert.deepEqual(shared.test, before)
  assert.equal(undo(), false)
  const late = memory.reserve('column', cell)
  memory.fail('column', cell)
  assert.equal(late(), false)
  assert.equal(memory.fails('column'), 2)
  const after = memory.reserve('column', cell)
  shared.test = {}
  assert.equal(after(), false)
  assert.deepEqual(shared.test, {})
})

test('a rejected start restores partial progress, without restoring expired or superseded tries', () => {
  const { cellRest, REST_MS } = require('../src/modes/supply-cell-rest')
  const shared = {}, cell = { x: 6, y: 0, z: 4 }
  let t = 1
  const rest = cellRest(shared, 'overworld:wood-approach', { now: () => t })
  assert.equal(rest.miss(cell, 10, 7), false)
  const prior = structuredClone(shared)
  const release = rest.reserveMiss(cell)
  assert.equal(rest.resting(cell), true)
  assert.equal(rest.reserveMiss(cell), null)
  release()
  assert.deepEqual(shared, prior)
  const expired = rest.reserveMiss(cell)
  t += REST_MS
  expired()
  assert.deepEqual(shared.dragonCellTries, {})
  const replaced = rest.reserveMiss(cell)
  rest.reconsider(cell)
  assert.equal(rest.miss(cell, 9, 5), false)
  const later = structuredClone(shared)
  replaced()
  assert.deepEqual(shared, later)
})
