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
  const clock = { name: 'minecraft:overworld', source: 'server_sync_world_clocks', time: 6000 }
  const f = { clock, bed, feet: { x: bed.x + 7.5, y: bed.y - 1, z: bed.z + 0.5 } }
  const inventory = { known: true, items: [] }
  const raw = () => ({ profile: 'test', realm: { id: 'r' }, dimension: 'overworld', connectionId: 'a', startedAt: 'start', runtimeEntityId: '1',
    lifecycle: { deathId: 0 }, phase: 'spawned', health: 20, inventory, position: { x: f.feet.x, y: f.feet.y + 1.62, z: f.feet.z } })
  f.shared = { playerHouse: { origin, done: true }, worldClocks: { 0: clock } }
  f.rt = createDragonRuntime({ now: () => 1e9, shared: f.shared, root, log: () => {}, getFeet: () => f.feet,
    getBlock: () => ({ known: true, name: 'minecraft:air', boundingBox: 'empty' }),
    runtime: { raw, inventory: () => inventory, armor: () => ({ known: true, worn: [] }),
      host: () => ({ getLife: () => ({ deathId: 0 }), meta: { startGame: { seed: 1 } } }),
      // Not there while the runtime is being built (live 2026-12-24 19:27:33 JST): the owner never reads it.
      travel: () => { throw new ReferenceError("Cannot access 'travelRuntime' before initialization") } },
    active: () => true, legacyBusy: () => false, legacyIdle: () => true, stopLegacy: () => {}, lifeKey: () => 'a/0', loading: () => false,
    threatened: () => false, stepPorts: () => { throw Error('no step is run here') } })
  return f
}

test('by day the starter jobs have the player; from dusk near the house bed the expedition takes the night', t => {
  const f = scene(t)
  assert.equal(f.rt.objective()?.legacy, true, 'the first tools from logs are due')
  assert.equal(f.rt.owns(), false)
  f.clock.time = 11639
  assert.equal(f.rt.owns(), true, 'at dusk 7 m from the bed')
  f.feet = { ...f.feet, x: f.bed.x + 80.5 }
  assert.equal(f.rt.owns(), false, 'farther than 64 m the starter jobs keep their own night, as before')
  f.feet = { ...f.feet, x: f.bed.x + 7.5 }
  f.clock.time = 24000 + 100
  assert.equal(f.rt.owns(), false, 'the morning gives the player back')
})

test("the long trip's question at dusk: the line it ends with, once a night", t => {
  const f = scene(t)
  assert.equal(f.rt.tripNight(), null, 'by day')
  f.clock.time = 11639
  assert.equal(f.rt.tripNight(), '夕方になったため、移動をやめて本拠点のベッドへ戻ります（ベッドまで 7m）')
  assert.equal(f.rt.tripNight(), null)
})

// Live 2026-12-24 19:27:33 JST: the hot reload of #518 was refused, 「ReferenceError: Cannot access 'travelRuntime'
// before initialization」 at attachModeOperations (mode-runtime.js reads the owner when it is attached mid-recovery,
// `shared.playerRecovering`), while runtime.js has not made its travel and quarry runtimes yet.
test('attached mid-recovery while the runtime is still being built: the owner is read without the travel or quarry runtime', async t => {
  const { attachModeOperations } = require('../src/modes/mode-runtime')
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'night-attach-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  fs.mkdirSync(path.join(root, '.local'), { recursive: true })
  fs.writeFileSync(path.join(root, '.local', 'mode.json'), JSON.stringify({ version: 1, mode: 'player' }))
  const origin = { x: 222, y: 118, z: 124 }, bed = bedOf(origin), feet = { x: bed.x + 7.5, y: bed.y - 1, z: bed.z + 0.5 }
  const inventory = { known: true, items: [] }
  const state = () => ({ profile: 'bot', realm: { id: '42' }, dimension: 'overworld', connectionId: 'one', startedAt: 's', runtimeEntityId: '1', lifecycle: { deathId: 0 },
    phase: 'spawned', loadingScreenEnded: true, health: 20, inventory, position: { x: feet.x, y: feet.y + 1.62, z: feet.z } })
  for (const time of [6000, 13000]) {
    const shared = { playerRecovering: true, playerWanted: true, playerHouse: { origin, done: true }, worldClocks: { 0: { name: 'minecraft:overworld', source: 'server_sync_world_clocks', time } } }
    const host = { shared, log: () => {}, getLife: () => ({ deathId: 0 }), meta: { startGame: { seed: 1 } }, world: { getBlock: () => ({ known: true, name: 'minecraft:air', boundingBox: 'empty' }) } }
    const operations = { quarry: { travelStatus: () => ({ busy: false }), status: () => null, start () {}, resume () {} }, agent: { start () {}, stop () {} }, safety: { start () {} } }
    const unready = name => () => { throw new ReferenceError(`Cannot access '${name}' before initialization`) }
    const rt = { host: () => host, autonomy: () => ({ snapshot: () => ({ running: false, phase: 'idle', reason: '' }) }), chunkMoveHeld: () => false, resetHeld: () => false,
      manualChestStorage: () => null, raw: state, inventory: () => inventory, armor: () => ({ known: true, worn: [] }), position: () => state().position,
      travel: unready('travelRuntime'), mineState: unready('quarryRuntime') }
    let mode = null
    assert.doesNotThrow(() => { mode = attachModeOperations(operations, rt, { root }) }, `time ${time}`)
    assert.equal(mode.get(), 'player')
    assert.equal(shared.playerRecovering, false)
    mode.dispose?.()
  }
})
