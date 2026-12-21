'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { createPlayerWater } = require('../src/modes/player-water')
const { confirmDeparture } = require('../src/modes/player-departure')
const { observedScope } = require('../src/movement/server-position-verifier')

function bank (issue) {
  let time = 10000, stamp = 'packet1', checks = 0, starts = 0
  const ground = { x: 16195.49, y: 63, z: 12584.50 }
  const wet = { x: 16195.49, y: 63.07, z: 12585.28 }
  const getBlock = (x, y, z) => {
    if (issue === 'gap' && y === 59) return { known: false }
    const name = y >= 64 ? 'air' : y === 63 ? (issue === 'solid' ? 'stone' : 'leaf_litter') :
      y === 62 && z >= 12585 ? 'water' : y < 59 ? 'stone' : issue === 'floating' && y === 59 ? 'air' : 'sand'
    return { known: true, name: 'minecraft:' + name, boundingBox: ['leaf_litter', 'air', 'water'].includes(name) ? 'empty' : 'block',
      extra: issue === 'waterlogged' && y === 63 ? [{ name: 'minecraft:water' }] : [] }
  }
  const raw = { phase: 'spawned', dimension: 'overworld', profile: 'bot', realm: { id: 'r' }, health: 20, connectionId: 'a',
    startedAt: 's', lifecycle: { deathId: 1 }, runtimeEntityId: '12' }
  const proof = (at, { radius }) => {
    checks++
    if (issue === 'changed') { stamp = 'packet2'; raw.positionUpdatedAt = stamp }
    return { serverConfirmed: issue !== 'rejected', feet: { ...at }, scope: observedScope(raw), requestId: 'narrow',
      kind: 'server_position_volume', radius, receivedAt: time }
  }
  const water = createPlayerWater({
    getMode: () => 'player', shared: { playerWanted: true }, agent: {}, scope: () => 'life',
    getBlock, getPosition: () => ground, getConfirmedPosition: () => wet, getConfirmedStamp: () => stamp,
    moving: () => false, start: async () => { starts++ }, now: () => time, sleep: async ms => { time += ms },
    reconcileExitOrigin: async () => issue === 'conflict' ? { checked: true, workingOk: false, receivedOk: true } : { checked: false },
    proveDryExit: async (...args) => proof(...args)
  })
  const ctx = { getFeet: () => ground, getBlock, cancelled: () => false,
    runtime: { raw: () => raw, mineState: () => raw, mineConfirmPosition: async (...args) => ({ ...proof(...args), receivedAt: Date.now() }) } }
  return { water, ctx, ground, wet, stats: () => ({ checks, starts }), age: () => { time += 2000 } }
}

test('the same support is required when a pending departure rechecks two dry positions', async () => {
  for (const issue of ['safe', 'gap', 'floating', 'solid', 'waterlogged', 'rejected', 'changed']) {
    assert.equal(await confirmDeparture(bank(issue).ctx), issue === 'safe', issue)
  }
})

test('a short gap selects only a new query, whose whole footprint must remain over the bank', () => {
  const { shortGap, shoreProbe, shoreStand } = require('../src/modes/shore-stand')
  const { ctx, ground, wet } = bank('safe')
  assert.equal(shortGap({ checked: false }, ground, wet), true)
  assert.equal(shortGap({ checked: true, workingOk: false }, ground, wet), false)
  assert.equal(shortGap({ checked: false }, ground, { ...ground, z: ground.z + 0.22 }), false)
  assert.equal(shortGap({ checked: false }, ground, { ...wet, z: wet.z + 2 }), false)
  const close = { ...ground, z: ground.z + 0.13 }
  const query = shoreProbe(ctx.getBlock, close)
  assert.equal(shoreStand(ctx.getBlock, close), false)
  assert.ok(query && Math.abs(query.z - close.z) <= 0.1)
  assert.equal(shoreStand(ctx.getBlock, query), true)
  assert.equal(shoreProbe(ctx.getBlock, { ...ground, z: ground.z + 0.29 }), null)
})
