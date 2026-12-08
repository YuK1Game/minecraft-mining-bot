'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { predictedStrongholds, seedLeg, TRIES } = require('../src/modes/stronghold/stronghold-seed')

const base = { x: 15325, y: 78, z: 11505 }

test('the prediction matches the seed tool for known seeds', () => {
  assert.deepEqual(predictedStrongholds(12345, base, 3), [{ x: 14856, z: 11336 }, { x: 16808, z: 14632 }, { x: 13704, z: 7384 }])
  assert.deepEqual(predictedStrongholds(424242, base, 1), [{ x: 16824, z: 8424 }])
})

test('no seed, no guess', () => {
  assert.deepEqual(predictedStrongholds(null, base), [])
  const s = {}
  assert.equal(seedLeg(s, base, null), null)
  assert.equal(s.seedGuess, null)
})

test('the walk goes to the guess, then the eyes take over when near', () => {
  const s = {}
  assert.deepEqual(seedLeg(s, base, 12345), { x: 14856, z: 11336 })
  assert.equal(seedLeg(s, { x: 14870, y: 70, z: 11340 }, 12345), null)
  assert.equal(s.seedDone, 'reached')
  assert.equal(seedLeg(s, base, 12345), null)
})

test('walks that bring the Bot no nearer give the guess up', () => {
  const s = {}
  for (let i = 0; i < TRIES; i++) assert.ok(seedLeg(s, base, 12345))
  assert.equal(seedLeg(s, base, 12345), null)
  assert.equal(s.seedDone, 'given-up')
})

test('a thrown eye or a found portal wins over the guess', () => {
  assert.equal(seedLeg({ rays: [{ x: 0, z: 0, dx: 1, dz: 0 }] }, base, 12345), null)
  assert.equal(seedLeg({ surface: { x: 1, y: 2, z: 3 } }, base, 12345), null)
})
