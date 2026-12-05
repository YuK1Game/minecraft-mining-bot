'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { createWorld } = require('../src/host/world')
const { createWorldMapRecorder } = require('../src/host/world-map-recorder')

function scene (t) {
  const air = { stateId: 0, name: 'air', boundingBox: 'empty' }
  const stone = { stateId: 1, name: 'stone', boundingBox: 'block' }
  const world = createWorld({ registry: { blocksByRuntimeId: { 0: air, 1: stone }, blockStates: [{ name: 'air', states: {} }, { name: 'stone', states: {} }], handleStartGame () {} } })
  world.applyPacket('start_game', { dimension: 0 })
  let realm = '42'
  const writes = []
  const store = { get: () => ({ color: 1, height: 65, depth: 0 }), set: (...args) => { writes.push(args); return true }, flush () {} }
  const recorder = createWorldMapRecorder({ world, store, realmId: () => realm, flushMs: 0, schedule: () => {} })
  t.after(() => recorder.stop())
  function ground () {
    world.applyPacket('subchunk', { dimension: world.dimension(), cache_enabled: false, origin: { x: 0, y: 4, z: 0 }, entries: [{ dx: 0, dy: 0, dz: 0, result: 'success_all_air' }] })
    world.applyPacket('update_block', { position: { x: 1, y: 65, z: 1 }, block_runtime_id: 1, layer: 0 })
  }
  return { world, recorder, writes, ground, realm: value => { realm = value } }
}

for (const boundary of ['change_dimension', 'round_trip', 'start_game', 'respawn', 'realm']) {
  test(`queued map reads discard the previous world at ${boundary}`, t => {
    const f = scene(t)
    f.ground()
    assert.equal(f.recorder.pending(), 1)
    if (boundary === 'round_trip') {
      f.world.applyPacket('change_dimension', { dimension: 1 })
      f.world.applyPacket('change_dimension', { dimension: 0 })
    } else if (boundary === 'realm') f.realm('99')
    else f.world.applyPacket(boundary, { dimension: boundary === 'change_dimension' ? 1 : 0 })
    f.ground()
    f.recorder.drain()
    assert.equal(f.writes.length, 1, 'only terrain enqueued in the current world may be read')
    assert.equal(f.writes[0][0], boundary === 'realm' ? '99' : '42')
    assert.equal(f.writes[0][1], boundary === 'change_dimension' ? 'nether' : 'overworld')
  })
}

test('ordinary unrelated block updates do not invalidate queued map work', t => {
  const f = scene(t)
  f.ground()
  f.world.applyPacket('update_block', { position: { x: 99, y: 65, z: 99 }, block_runtime_id: 1, layer: 0 })
  f.recorder.drain()
  assert.equal(f.writes.length, 1)
  assert.deepEqual(f.writes[0].slice(0, 4), ['42', 'overworld', 1, 1])
})
