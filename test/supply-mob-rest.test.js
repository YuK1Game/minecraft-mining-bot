'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { mobRest, MISSES, REST_MS } = require('../src/modes/supply-mob-rest')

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
