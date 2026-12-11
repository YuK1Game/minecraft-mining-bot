'use strict'
// The base's build does not call the Bot home past the early stage (src/modes/house/build-away.js).
// Live 2026-12-11 21:31-21:43 JST: at the mine 120 m off with raw iron to smelt for the End kit's pickaxe,
// 「施工の続きへ戻っています」 held the expedition twelve minutes and walked it home.
const test = require('node:test')
const assert = require('node:assert/strict')
const { buildOptions } = require('../src/modes/house/build-away')
const { runWaterguard } = require('../src/modes/house/waterguard-runtime')

test('past the early stage and away from home only a leak where the Bot stands is asked, which calls no trip', async () => {
  const origin = { x: 15325, y: 78, z: 11505 }
  const shared = { waterguardAutoBuild: true, playerHouse: { origin } }
  const mine = { x: 15318.5, y: 101, z: 11384.5 }
  assert.deepEqual(buildOptions(shared, { stage: 'stronghold', feet: mine }), { urgentLeakOnly: true })
  assert.deepEqual(buildOptions(shared, { stage: 'early', feet: mine }), {}, 'the early stage builds the house')
  assert.deepEqual(buildOptions(shared, { stage: 'stronghold', feet: { x: 15334, y: 79, z: 11512 } }), {}, 'at home the build goes on')
  const ctx = {
    shared, cancelled: () => false, runtime: { raw: () => ({ dimension: 'overworld' }) },
    memory: { early: { waterguard: { origin, operational: true, done: true } } },
    getFeet: () => mine, travelTo: () => assert.fail('a trip home was asked for')
  }
  assert.equal(await runWaterguard(ctx, buildOptions(shared, { stage: 'stronghold', feet: mine })), null)
})
