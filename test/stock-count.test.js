'use strict'
// One count of what the Bot has (src/modes/stock-count.js).
const test = require('node:test')
const assert = require('node:assert/strict')
const stock = require('../src/modes/stock-count')

const origin = { x: 100, y: 64, z: 100 }
const slots = rows => [...rows.map(([name, count]) => ({ name: 'minecraft:' + name, count })), ...Array(54 - rows.length).fill(null)]

test('a large chest remembered under both halves is counted once; a single chest beside with other slots counts too', () => {
  const pair = slots([['gold_nugget', 8], ['cooked_beef', 3]])
  const shared = { playerHouse: { origin }, playerChestMemory: { seen: new Map([
    ['103,64,103', pair], ['104,64,103', pair.map(slot => slot && { ...slot })],
    ['103,64,105', slots([['gold_nugget', 15], ['bread', 2]])],
    ['900,64,900', slots([['gold_nugget', 50]])]
  ]) } }
  assert.equal(stock.stored(shared, 'gold_nugget', { home: true }), 23)
  assert.equal(stock.stored(shared, 'gold_nugget'), 73)
  // Kinds as the supplies ask them: `food` is any cooked food.
  assert.equal(stock.stored(shared, 'food', { home: true }), 5)
  assert.equal(stock.chests(shared, { home: true }).length, 2)
})

test('the home asked from the nether is read from the chest index file; the nether memory is not the home', () => {
  const fs = require('fs'), path = require('path')
  const realm = 'test-stock-' + process.pid
  const file = require('../src/modes/player-chest-index').indexFile(path.join(__dirname, '..'), realm)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify({ version: 1, realmId: realm, chests: {
    'overworld:103,64,103': { dimension: 'overworld', position: { x: 103, y: 64, z: 103 }, items: { 'minecraft:gold_ingot': 2, 'minecraft:cooked_cod': 4, 'minecraft:bread': 1 } },
    'overworld:900,64,900': { dimension: 'overworld', position: { x: 900, y: 64, z: 900 }, items: { 'minecraft:gold_ingot': 9 } }
  } }))
  try {
    const shared = { playerHouse: { origin }, playerChestMemory: { seen: new Map([['103,64,103', slots([['gold_ingot', 40]])]]) } }
    const ctx = { shared, runtime: { raw: () => ({ dimension: 'nether', realm: { id: realm } }), inventory: () => ({ known: true, items: [{ slot: 0, name: 'minecraft:gold_ingot', count: 1 }] }) } }
    assert.equal(stock.stored(shared, 'gold_ingot', { home: true, ctx }), 2)
    assert.equal(stock.stored(shared, 'food', { home: true, ctx }), 5)
    assert.equal(stock.total(ctx, 'gold_ingot', { home: true }), 3)
  } finally { fs.rmSync(file, { force: true }) }
})

test('the wood reserve counts a large chest once', () => {
  const pair = slots([['oak_log', 6], ['oak_planks', 8]])
  const seen = new Map([['103,64,103', pair], ['103,64,104', pair]])
  assert.equal(require('../src/modes/wood-reserve').woodAtHand([], seen, origin), 8)
})
