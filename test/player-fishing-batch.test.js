'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { fishOn, noteCatch, BATCH, FRESH_MS } = require('../src/modes/fishing/fishing-batch')

test('after a fresh catch the Bot fishes on until a batch of raw fish is carried', () => {
  const state = {}
  noteCatch(state, 1000)
  assert.equal(fishOn({ state, raw: 1, wanted: 32, cooked: 0, at: 2000 }), true)
  assert.equal(fishOn({ state, raw: BATCH - 1, wanted: 32, cooked: 0, at: 2000 }), true)
  assert.equal(fishOn({ state, raw: BATCH, wanted: 32, cooked: 0, at: 2000 }), false)
})

test('the batch is no larger than the food still wanted', () => {
  const state = {}
  noteCatch(state, 1000)
  assert.equal(fishOn({ state, raw: 2, wanted: 6, cooked: 4, at: 2000 }), false)
  assert.equal(fishOn({ state, raw: 1, wanted: 6, cooked: 4, at: 2000 }), true)
  assert.equal(fishOn({ state, raw: 1, wanted: 6, cooked: 5, at: 2000 }), false)
})

test('a hurt or hungry Bot, an old catch, a resting water or no raw fish all go to the furnace rule', () => {
  const state = {}
  assert.equal(fishOn({ state, raw: 1, wanted: 32, cooked: 0, at: 2000 }), false)
  noteCatch(state, 1000)
  assert.equal(fishOn({ state, raw: 1, wanted: 32, cooked: 0, at: 2000, hurt: true }), false)
  assert.equal(fishOn({ state, raw: 1, wanted: 32, cooked: 0, at: 2000, hungry: true }), false)
  assert.equal(fishOn({ state, raw: 0, wanted: 32, cooked: 0, at: 2000 }), false)
  assert.equal(fishOn({ state, raw: 1, wanted: 32, cooked: 0, at: 1000 + FRESH_MS }), false)
  assert.equal(fishOn({ state: { ...state, restUntil: 5000 }, raw: 1, wanted: 32, cooked: 0, at: 2000 }), false)
})
