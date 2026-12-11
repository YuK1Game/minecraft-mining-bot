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
