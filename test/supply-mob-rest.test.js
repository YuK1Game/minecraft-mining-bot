'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { mobRest, MISSES, REST_MS } = require('../src/modes/supply-mob-rest')

test('a spider below the starter is ignored and a surface spider is approached before engaging', async () => {
  const { mobInView, collect } = require('../src/modes/dragon-supply-gather')
  let feet = { x: 17.6, y: 96, z: -10.5 }
  const spiders = [{ entityType: 'minecraft:spider', runtimeId: 1, position: { x: 27, y: 63, z: -7 } }]
  const calls = []
  const ctx = {
    shared: {}, memory: {}, getFeet: () => feet, getBlock: () => ({ known: true, name: 'minecraft:air', extra: [] }),
    runtime: { raw: () => ({ dimension: 'overworld' }) }, cancelled: () => false,
    hands: { approach: async p => { calls.push(['walk', p.x]); return true } },
    operations: { perception: { entities: () => spiders }, combat: { engage: async id => { calls.push(['engage', id]) } } }
  }
  assert.equal(mobInView(ctx, 'string'), false)
  spiders.push({ entityType: 'minecraft:spider', runtimeId: 2, position: { x: 30, y: 96, z: -10.5 } })
  assert.equal(mobInView(ctx, 'string'), true)
  await collect(ctx, 'string', { localOnly: true })
  assert.deepEqual(calls, [['walk', 30]])
  feet = { ...feet, x: 29 }
  await collect(ctx, 'string', { localOnly: true })
  assert.deepEqual(calls[1], ['engage', 2])
})

test('an animal the walk did not reach three times rests five minutes, then is tried again', () => {
  let clock = 0
  const shared = {}, rest = () => mobRest(shared, { now: () => clock })
  for (let i = 1; i < MISSES; i++) { assert.equal(rest().miss(7), false); assert.equal(rest().resting(7), false); clock += 2000 }
  assert.equal(rest().miss(7), true)
  assert.equal(rest().resting(7), true)
  assert.equal(rest().resting(8), false, 'another animal is not held back')
  clock += REST_MS + 1
  assert.equal(rest().resting(7), false)
  // Misses far apart are not added up.
  assert.equal(rest().miss(9), false); clock += REST_MS + 1
  assert.equal(rest().miss(9), false); assert.equal(rest().miss(9), false)
  assert.equal(rest().resting(9), false)
})
