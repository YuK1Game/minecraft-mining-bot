'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { predictedStrongholds, seedLeg, holdEye, TRIES, STILL_TRIES, KEEP_EYES, RETRY_MS } = require('../src/modes/stronghold/stronghold-seed')

const base = { x: 15325, y: 78, z: 11505 }

test('the prediction matches the seed tool for known seeds', () => {
  assert.deepEqual(predictedStrongholds(12345, base, 3), [{ x: 14856, z: 11336 }, { x: 16808, z: 14632 }, { x: 13704, z: 7384 }])
  assert.deepEqual(predictedStrongholds(424242, base, 1), [{ x: 16824, z: 8424 }])
})

test('a distant prediction only defers to an initial bearing around spawn with two spare eyes', () => {
  const at = { x: 10, z: 20 }, guess = { x: 4000, z: 20 }
  const record = () => ({ departed: true, kitReady: true, seedGuess: guess })
  assert.equal(seedLeg(record(), at, null, { eyes: 14 }), null)
  assert.equal(seedLeg(record(), at, null, { eyes: 13 }), guess)
  assert.equal(seedLeg(record(), { x: -1600, z: 20 }, null, { eyes: 14 }), guess)
  assert.equal(seedLeg({ ...record(), seedFeet: at }, at, null, { eyes: 14 }), guess)
  assert.equal(seedLeg({ ...record(), rays: [{ ...at, dx: 1, dz: 0 }] }, at, null, { eyes: 14 }), guess)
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
  const sway = i => ({ ...base, x: base.x + (i % 2) * 6 })
  for (let i = 0; i < TRIES; i++) assert.ok(seedLeg(s, sway(i), 12345))
  assert.equal(seedLeg(s, sway(TRIES), 12345), null)
  assert.equal(s.seedDone, 'given-up')
})

// Live 2026-12-12 02:11-02:17 JST: six plans on a snow stall, no step made, gave the guess up for the eyes.
test('short swim legs that cumulatively gain ground keep the seed route', () => {
  const s = { seedGuess: { x: 1000, z: 0 }, departed: true, kitReady: true }
  for (let n = 0; n < 20; n++) assert.ok(seedLeg(s, { x: 7*n, z: 0 }, 12345))
})

test('a Bot that did not move is not a miss of the guess until a long stall', () => {
  const s = {}
  for (let i = 0; i < STILL_TRIES; i++) assert.ok(seedLeg(s, base, 12345), String(i))
  assert.equal(seedLeg(s, base, 12345), null)
  assert.equal(s.seedDone, 'given-up')
})

// Live 2026-12-12 02:17 JST: the eye flew 33.85 deg east of south, the guess lay at 33.89 deg.
test('an eye that flew toward the guess sends the walk back to it, once per agreeing eye', () => {
  const guess = { x: 14856, z: 11336 }
  const from = { x: base.x, y: 70, z: base.z }
  const len = Math.hypot(guess.x - from.x, guess.z - from.z)
  const ray = { x: from.x, z: from.z, dx: (guess.x - from.x) / len, dz: (guess.z - from.z) / len }
  const s = { seedDone: 'given-up', rays: [ray] }
  assert.deepEqual(seedLeg(s, from, 12345), guess)
  assert.equal(s.seedDone, null)
  const off = { ...ray, dx: Math.cos(Math.atan2(ray.dz, ray.dx) + 0.2), dz: Math.sin(Math.atan2(ray.dz, ray.dx) + 0.2) }
  assert.equal(seedLeg({ rays: [off] }, from, 12345), null, '11 degrees off: the eyes lead')
  assert.equal(seedLeg({ rays: [ray], triangulated: true }, from, 12345), null, 'a crossing of two eyes leads')
})

test('a thrown eye that disagrees or a found portal wins over the guess', () => {
  assert.equal(seedLeg({ rays: [{ x: 0, z: 0, dx: 1, dz: 0 }] }, base, 12345), null)
  assert.equal(seedLeg({ surface: { x: 1, y: 2, z: 3 } }, base, 12345), null)
})

// Live 2026-12-12 02:17 JST: every stall that gave the agreeing guess up cost one more eye 3.7 km from home.
test('with the eyes down to the portal need, an agreeing guess given up is held, not thrown for', () => {
  const guess = { x: 14856, z: 11336 }
  const from = { x: base.x, y: 70, z: base.z }
  const len = Math.hypot(guess.x - from.x, guess.z - from.z)
  const ray = { x: from.x, z: from.z, dx: (guess.x - from.x) / len, dz: (guess.z - from.z) / len }
  const s = { rays: [ray], seedAgreed: 1, seedGuess: guess, seedDone: 'given-up', seedGaveUpAt: 1000 }
  assert.equal(holdEye(s, KEEP_EYES + 1), false, 'eyes to spare: throw')
  assert.equal(holdEye(s, KEEP_EYES), true)
  assert.equal(seedLeg(s, from, 12345, { eyes: KEEP_EYES, now: 1000 + RETRY_MS - 1 }), null, 'resting')
  assert.deepEqual(seedLeg(s, from, 12345, { eyes: KEEP_EYES, now: 1000 + RETRY_MS }), guess, 'taken up again')
  assert.equal(s.seedDone, null)
  assert.equal(seedLeg({ ...s, seedDone: 'given-up' }, from, 12345, { eyes: KEEP_EYES + 1, now: 1e9 }), null, 'eyes to spare: no retry')
  assert.equal(holdEye({ ...s, triangulated: true }, 3), false, 'a crossing leads')
})
