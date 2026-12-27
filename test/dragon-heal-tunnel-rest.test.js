'use strict'

// The wait for health in the nether is taken inside the Bot's own tunnel when it can be (src/modes/nether/tunnel-rest.js).
// Before, health 12 or less sent the Bot back through the gate, some 650 m each way from the fortress.
const test = require('node:test')
const assert = require('node:assert/strict')
const { heal } = require('../src/modes/dragon-heal')

const solid = { known: true, name: 'minecraft:netherrack', boundingBox: 'block', extra: [] }
const air = { known: true, name: 'minecraft:air', boundingBox: 'empty', extra: [] }
// A 1x2 tunnel along x at feet Y40.
const getBlock = (x, y, z) => z === 1800 && [40, 41].includes(y) && x >= 1940 && x <= 1960 ? air : solid
function wait ({ dug = true, food = 10, hunger = 16, threatened = false, hitAgo = 60000, feet = { x: 1950.5, y: 40, z: 1800.5 }, mealReady = true, returning = 'supplies' } = {}) {
  const calls = []
  const record = { nether: { gate: { x: 1932, y: 73, z: 1456 }, returning: 'supplies', fortressTunnel: { dug: dug ? ['1949,40,1800', '1950,40,1800', '1951,40,1800'] : [] } }, recovery: null }
  record.nether.returning = returning
  const now = 1000000
  const out = heal({
    ctx: { getFeet: () => feet, getBlock, hands: { walk: async () => true },
      runtime: { inventory: () => ({ known: true, items: [{ name: 'minecraft:cooked_beef', count: food, slot: 0 }] }), raw: () => ({ health: 9, dimension: 'nether' }) },
      operations: { food: { preview: () => ({ ready: mealReady }), eat: async () => { calls.push('eat') }, snapshot: () => ({ hunger }) } } },
    record, dim: 'nether', shared: { travelLastDamageAt: now - hitAgo },
    runtime: { raw: () => ({ health: 9, dimension: 'nether' }), host: () => ({}), inventory: () => ({ known: true, items: [{ name: 'minecraft:cooked_beef', count: food, slot: 0 }] }) },
    threatened: () => threatened, supplies: {}, nether: async () => { calls.push('gate'); return { phase: 'waiting', reason: 'gate' } }, recover: async () => null, now: () => now
  })
  return out.then(result => ({ result, calls, record }))
}

test('an injury on the way home never converts an existing cargo goal to a temporary health retreat', async () => {
  for (const returning of ['secure_pearls', 'secure_rods', 'pearls', 'rods']) {
    for (const dug of [true, false]) {
      const { calls, record } = await wait({ returning, dug })
      assert.deepEqual(calls, [dug ? 'eat' : 'gate'])
      assert.equal(record.nether.returning, returning)
      assert.equal(record.nether.returningFor, undefined)
    }
  }
})

test('fed, unseen and in its own tunnel, the Bot eats and waits there', async () => {
  const { result, calls, record } = await wait()
  assert.deepEqual(calls, ['eat'])
  assert.match(result.reason, /地下通路の中で/)
  assert.equal(record.nether.returning, null, 'the walk home for health is let go')
})

// The tunnel here is three cells long. One of sixteen cells and more is a refuge also with an enemy about (test/nether-tunnel-refuge.test.js).
test('outside the tunnel, or in a tunnel just begun with an enemy near, just hit, or short of food, the walk to the gate is taken as before', async () => {
  for (const [why, options] of [['not in the tunnel', { dug: false }], ['an enemy near', { threatened: true }], ['hit two seconds ago', { hitAgo: 2000 }],
    ['food under the turn-back line', { food: 3 }], ['nothing ready to eat and hungry', { mealReady: false, hunger: 10 }]]) {
    const { calls, record } = await wait(options)
    assert.deepEqual(calls, ['gate'], why)
    assert.equal(record.nether.returning, 'supplies', why)
  }
})
