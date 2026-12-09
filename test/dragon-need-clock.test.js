'use strict'

// The time spent under each thing the expedition set out to get is said every thirty minutes
// (src/modes/goal/need-clock.js): seven hours of kit work on 2026-12-09 had no stall to be seen by.
const test = require('node:test')
const assert = require('node:assert/strict')
const { createNeedClock, WINDOW_MS } = require('../src/modes/goal/need-clock')
const { expeditionJudge } = require('../src/modes/decision-journal')

test('the outermost thing asked for is charged the time of its steps, and one line names the largest', () => {
  let clock = 0
  const lines = [], shared = {}
  const needs = createNeedClock({ shared, now: () => clock, say: line => lines.push(line) })
  const judge = expeditionJudge({ journal: { note () {} }, clock: needs, now: () => clock, later: () => null })
  const step = (names, ms) => { const leaves = names.map(name => judge.need(name, 0, 1)); clock += ms; leaves.reverse().forEach(leave => leave()) }
  for (let i = 0; i < 9; i++) step(['golden_boots', 'gold_ingot', 'raw_gold'], 2 * 60000)
  for (let i = 0; i < 7; i++) step(['food'], 60000)
  step(['shield'], 20000)
  assert.deepEqual(lines, [])
  step(['food'], 5 * 60000)
  assert.equal(lines.length, 1)
  assert.equal(lines[0], 'この 30 分の調達: golden_boots 18 分・food 12 分')
  assert.deepEqual(shared.needClock.spent, {}, 'a new window begins')
  assert.equal(WINDOW_MS, 30 * 60000)
})

test('the book is in shared so a reload goes on counting, and a jumped clock is capped', () => {
  let clock = 0
  const shared = {}
  createNeedClock({ shared, now: () => clock }).add('food', 60000)
  const again = createNeedClock({ shared, now: () => clock })
  again.add('food', 5 * 3600000)
  assert.equal(shared.needClock.spent.food, 60000 + 10 * 60000)
})
