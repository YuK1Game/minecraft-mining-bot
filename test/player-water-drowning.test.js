'use strict'
// Live 2026-12-11 22:31:44-22:31:53 JST, the base's dug ground (15343, 73, 11521): the head in a water column under a
// cobblestone lid, the breath ran out and the health went from 19.5 to none while the fight evaded a creeper 4.7 m off
// and the water exit waited its 15 s and the danger.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createPlayerWater } = require('../src/modes/player-water')
const pond = require('./helpers/bank-pond')

function setup ({ breath, feet = { ...pond.FEET, y: 61 } }) {
  let time = 100000
  const starts = [], logs = [], acquired = [], released = []
  let stopped = 0
  const shared = { playerWanted: true }
  const owner = { acquire: (who, options) => { acquired.push({ who, options }); return { acquired: true, lease: { release: () => released.push(who) } } } }
  const water = createPlayerWater({
    getMode: () => 'player', shared, log: text => logs.push(text), getBlock: pond.getBlock, getPosition: () => feet,
    agent: { objective: {}, start: async () => {}, stop () {}, settled: () => true },
    start: target => { starts.push(target) }, moving: () => false, getBreath: () => breath, owner,
    stopWork: () => { stopped++; return true }, blocked: () => true,
    now: () => time, sleep: async ms => { time += ms }
  })
  return { water, starts, logs, acquired, released, stopped: () => stopped }
}

test('out of breath with the head in water the exit starts at once, past the danger, holding the input', async () => {
  const f = setup({ breath: { current: 100, maximum: 300 } })
  assert.equal(f.water.drowning(), true)
  await f.water.runStep()
  assert.ok(f.starts.length >= 1, 'a move toward the shore was started')
  assert.deepEqual(f.acquired.map(a => [a.who, a.options.armed]), [['air', false]])
  assert.deepEqual(f.released, ['air'])
  assert.equal(f.stopped(), 1)
  assert.match(f.logs.join('\n'), /頭が水の中で息が続かないため/)
})

test('with breath left, or with the head out of the water, it waits as before', async () => {
  const full = setup({ breath: { current: 290, maximum: 300 } })
  assert.equal(full.water.drowning(), false)
  await full.water.runStep()
  assert.equal(full.starts.length, 0)
  const afloat = setup({ breath: { current: 50, maximum: 300 }, feet: pond.FEET })
  assert.equal(afloat.water.drowning(), false)
  await afloat.water.runStep()
  assert.equal(afloat.starts.length, 0)
  const unknown = setup({ breath: { current: null, maximum: null } })
  assert.equal(unknown.water.drowning(), false)
})
