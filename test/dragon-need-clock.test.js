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

test('a thing asked for an hour with its count where it was is named, and again after each further hour', () => {
  const { STUCK_MS } = require('../src/modes/goal/need-clock')
  let clock = 0
  const lines = [], shared = {}
  const needs = createNeedClock({ shared, now: () => clock, say: line => { if (/進んでいません/.test(line)) lines.push(line) } })
  const judge = expeditionJudge({ journal: { note () {} }, clock: needs, now: () => clock, later: () => null })
  const step = (name, have, ms) => { const leave = judge.need(name, have, 4); clock += ms; leave() }
  for (let i = 0; i < 11; i++) { step('golden_boots', 0, 5 * 60000); step('food', i, 60000) }
  assert.deepEqual(lines, [], 'under an hour, and food rises')
  step('golden_boots', 0, 5 * 60000)
  assert.deepEqual(lines, ['調達が進んでいません: golden_boots に合計 60 分使い、手元の数は 0 のままです'])
  for (let i = 0; i < 12; i++) step('golden_boots', 0, 5 * 60000)
  assert.equal(lines.length, 2)
  assert.match(lines[1], /合計 120 分/)
  assert.equal(STUCK_MS, 60 * 60000)
})

test('a count that rises starts the hour again; one that falls (food eaten) does not', () => {
  let clock = 0
  const lines = [], shared = {}
  const needs = createNeedClock({ shared, now: () => clock, say: line => { if (/進んでいません/.test(line)) lines.push(line) } })
  for (let i = 0; i < 11; i++) { clock += 5 * 60000; needs.add('iron_ingot', 5 * 60000, 2) }
  clock += 5 * 60000; needs.add('iron_ingot', 5 * 60000, 3)
  for (let i = 0; i < 10; i++) { clock += 5 * 60000; needs.add('iron_ingot', 5 * 60000, 3) }
  assert.deepEqual(lines, [], 'the count rose inside the hour')
  for (let i = 0; i < 12; i++) { clock += 5 * 60000; needs.add('food', 5 * 60000, 12 - i) }
  assert.equal(lines.length, 1)
  assert.match(lines[0], /food に合計 60 分使い、手元の数は 1 のまま/)
})
