'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createDragonExpedition } = require('../src/modes/dragon-expedition')

function fixture (run = async () => ({ phase: 'working', reason: 'next' })) {
  const post = { x: -120, y: 62, z: -380 }
  const record = { stage: 'nether', nether: { blazeSpawner: post, fortress: { x: -121, y: 61, z: -381 } } }
  const raw = { dimension: 'nether', health: 20, phase: 'spawned', inventory: { known: true, items: [] } }
  const feet = { x: -123.5, y: 61, z: -386.5 }
  const block = { known: true, name: 'minecraft:mob_spawner' }
  const phases = [], stops = [], limits = []
  const job = createDragonExpedition({
    state: { observe: async () => {}, record: () => record, peek: () => record, save: async () => true },
    raw: () => raw, getFeet: () => feet, getBlock: (x, y, z) => x === post.x && y === post.y && z === post.z ? block : null,
    active: () => true, legacyBusy: () => false, legacyIdle: () => true, legacyNeeded: () => false,
    stopLegacy: (_, why) => stops.push(why), run: async (r, signal, recovering, live) => { phases.push(recovering); limits.push(live.recoveryAt); return run(signal) }
  })
  return { raw, block, feet, job, phases, stops, limits, record, tick: async () => { job.tick(); await job.settled() } }
}

test('in range of a received blaze spawner, stop chasing and start recovery while the tunnel is still reachable', async () => {
  const f = fixture()
  f.raw.health = 16
  await f.tick()
  assert.deepEqual(f.phases, [true])
  assert.equal(f.job.holdBlazePost(), true)
  f.raw.health = 17
  f.feet.y = 85
  await f.tick()
  assert.equal(f.limits[1], 16, 'the report retains the threshold from the start of the retreat')
  assert.match(require('../src/modes/dragon-judge').heal(f.raw.health, 20, f.limits[1])[2], /16 以下/)
  f.raw.health = 18
  await f.tick()
  assert.deepEqual(f.phases, [true, true, false])
})

test('a hit near a spawner stops the walk into the open before health falls to twelve', async () => {
  let release, active
  const ready = new Promise(resolve => { active = resolve })
  const f = fixture(signal => new Promise(resolve => { release = resolve; active(signal) }))
  f.job.tick()
  const signal = await ready
  f.raw.health = 15
  f.job.guard()
  release({ phase: 'working', reason: 'next' })
  await f.job.settled()
  assert.equal(signal.aborted, true)
  assert.equal(f.stops.some(s => s.hurtOnly === true), true)
})

test('the ordinary health threshold and pursuit remain elsewhere, including an unreceived spawner', async () => {
  for (const change of [f => { f.raw.dimension = 'overworld' }, f => { f.feet.y = 111 },
    f => { f.block.known = false }, f => { f.block.name = 'minecraft:air' },
    f => { f.record.stage = 'end' }, f => { delete f.record.nether.blazeSpawner }]) {
    const f = fixture()
    change(f)
    f.raw.health = 15
    await f.tick()
    assert.deepEqual(f.phases, [false])
    assert.equal(f.job.holdBlazePost(), false)
  }
})
