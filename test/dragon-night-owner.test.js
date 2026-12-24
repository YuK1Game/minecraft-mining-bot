'use strict'

// Who has the player at night while the starter jobs (the first tools from logs) are due.
// Live 2026-12-24 18:51:08-19:01:34 JST: with no pickaxe after a death, the starter jobs had the player; at the received
// time 11639 their long trip dug its own night pit at (236, 117, 130), 7 m from the house bed (229, 118, 130), the
// expedition waited for it until the morning (「待ち OWNER は期限切れ」), and the bed was not used.
// Real: the expedition runtime (dragon-runtime.js), its saved record, the objective and the night rules (dragon-night.js).
// Stand-in: the received state (a bare inventory, the overworld), the received clock, the feet.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { createDragonRuntime } = require('../src/modes/dragon-runtime')
const { bedOf } = require('../src/modes/house/house-spawn')

function scene (t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'night-owner-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const origin = { x: 222, y: 118, z: 124 }, bed = bedOf(origin)
  const f = { time: 6000, bed, feet: { x: bed.x + 7.5, y: bed.y - 1, z: bed.z + 0.5 } }
  const inventory = { known: true, items: [] }
  const raw = () => ({ profile: 'test', realm: { id: 'r' }, dimension: 'overworld', connectionId: 'a', startedAt: 'start', runtimeEntityId: '1',
    lifecycle: { deathId: 0 }, phase: 'spawned', health: 20, inventory, position: { x: f.feet.x, y: f.feet.y + 1.62, z: f.feet.z } })
  f.shared = { playerHouse: { origin, done: true } }
  f.rt = createDragonRuntime({ now: () => 1e9, shared: f.shared, root, log: () => {}, getFeet: () => f.feet,
    getBlock: () => ({ known: true, name: 'minecraft:air', boundingBox: 'empty' }),
    runtime: { raw, inventory: () => inventory, armor: () => ({ known: true, worn: [] }),
      host: () => ({ getLife: () => ({ deathId: 0 }), meta: { startGame: { seed: 1 } } }),
      travel: () => ({ travelClock: () => ({ time: f.time, source: 'server_set_time' }) }) },
    active: () => true, legacyBusy: () => false, legacyIdle: () => true, stopLegacy: () => {}, lifeKey: () => 'a/0', loading: () => false,
    threatened: () => false, stepPorts: () => { throw Error('no step is run here') } })
  return f
}

test('by day the starter jobs have the player; from dusk near the house bed the expedition takes the night', t => {
  const f = scene(t)
  assert.equal(f.rt.objective()?.legacy, true, 'the first tools from logs are due')
  assert.equal(f.rt.owns(), false)
  f.time = 11639
  assert.equal(f.rt.owns(), true, 'at dusk 7 m from the bed')
  f.feet = { ...f.feet, x: f.bed.x + 80.5 }
  assert.equal(f.rt.owns(), false, 'farther than 64 m the starter jobs keep their own night, as before')
  f.feet = { ...f.feet, x: f.bed.x + 7.5 }
  f.time = 24000 + 100
  assert.equal(f.rt.owns(), false, 'the morning gives the player back')
})

test("the long trip's question at dusk: the line it ends with, once a night", t => {
  const f = scene(t)
  assert.equal(f.rt.tripNight(), null, 'by day')
  f.time = 11639
  assert.equal(f.rt.tripNight(), '夕方になったため、移動をやめて本拠点のベッドへ戻ります（ベッドまで 7m）')
  assert.equal(f.rt.tripNight(), null)
})
