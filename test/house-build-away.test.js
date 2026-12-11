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

// Live 2026-12-11 21:51-21:57 JST: the build's stand in the house's dug ground drew the Bot in among creepers and a
// bogged, and it died there.
test('a death at the base rests the build there for ten minutes past the early stage', () => {
  const { DEATH_REST_MS } = require('../src/modes/house/build-away')
  const origin = { x: 15325, y: 78, z: 11505 }
  const shared = { playerHouse: { origin } }
  const home = { x: 15334, y: 79, z: 11512 }
  const death = { at: 1e9, dimension: 'overworld', position: { x: 15339, y: 69, z: 11523 } }
  assert.deepEqual(buildOptions(shared, { stage: 'stronghold', feet: home, death, now: 1e9 + 60000 }), { urgentLeakOnly: true })
  assert.deepEqual(buildOptions(shared, { stage: 'stronghold', feet: home, death, now: 1e9 + DEATH_REST_MS }), {})
  assert.deepEqual(buildOptions(shared, { stage: 'stronghold', feet: home, death: { ...death, position: { x: 15453, y: 64, z: 11656 } }, now: 1e9 + 60000 }), {}, 'a death far off does not hold the build')
  assert.deepEqual(buildOptions(shared, { stage: 'early', feet: home, death, now: 1e9 + 60000 }), {})
})
