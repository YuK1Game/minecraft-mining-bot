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

// The 22:31 terrain in small: a water column (0, 70-74, 0) under cobblestone at y 75, the column beside it at x 1 open
// to the air over its top.
function lidded (x, y, z) {
  const position = { x, y, z }
  const at = name => ({ known: true, position, name: `minecraft:${name}`, properties: name === 'water' ? { liquid_depth: 0 } : {}, boundingBox: name === 'water' || name === 'air' ? 'empty' : 'block', extra: [] })
  if ((x === 0 || x === 1) && z === 0 && y >= 70 && y <= 74) return at('water')
  if (x === 0 && z === 0 && (y === 75 || y === 76)) return at('cobblestone')
  if (y >= 75) return at('air')
  return at('stone')
}

test('under a lid the open column beside is swum to first', async () => {
  const { openColumnBeside } = require('../src/modes/player-water')
  const feet = { x: 0.3, y: 73.2, z: 0.33 }
  assert.deepEqual(openColumnBeside(lidded, feet), { x: 1.5, y: 73, z: 0.5 })
  assert.equal(openColumnBeside(lidded, { x: 1.5, y: 73.2, z: 0.5 }), null, 'an open column needs no move')
  const starts = [], logs = []
  let time = 0
  const water = createPlayerWater({
    getMode: () => 'player', shared: { playerWanted: true }, log: text => logs.push(text), getBlock: lidded, getPosition: () => feet,
    agent: { objective: {}, start: async () => {}, stop () {}, settled: () => true },
    start: (target, options) => { starts.push(target); if (starts.length <= 3) assert.equal(options.waterExit, true) }, moving: () => false, getBreath: () => ({ current: 20, maximum: 300 }),
    now: () => time, sleep: async ms => { time += ms }
  })
  assert.equal(water.drowning(), true)
  await water.runStep()
  assert.deepEqual(starts.slice(0, 3), [{ x: 1.5, y: 73, z: 0.5 }, { x: 1.5, y: 73, z: 0.5 }, { x: 1.5, y: 73, z: 0.5 }], 'swum again while short of the column (the feet here never move)')
  assert.match(logs.join('\n'), /真上がふさがれた水の中のため/)
})
