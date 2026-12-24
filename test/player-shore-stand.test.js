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
  return { water, ctx, ground, wet, stats: () => ({ checks, starts }), age: () => { time += 2000 }, receive: () => { stamp = 'packet3' } }
}

test('the narrow shore receipt can resolve a sub-metre gap over dry supported sand with received leaf litter', async () => {
  const f = bank('safe')
  assert.equal(f.water.needed(), true)
  assert.equal((await f.water.exit()).ok, true)
  assert.deepEqual(f.stats(), { checks: 1, starts: 0 })
  assert.equal(f.water.needed(), false)
  f.age()
  // The proof has aged, but the received position it disproved does not say "in the water" again (player-water.js
  // `disproved`): only a newly received one does.
  assert.equal(f.water.confirmedDry(), false)
  assert.equal(f.water.needed(), false)
  f.receive()
  assert.equal(f.water.needed(), true)
})

test('a wet edge, missing support or a conflicting response cannot authorize the bank', async () => {
  for (const issue of ['gap', 'floating', 'solid', 'waterlogged', 'rejected', 'changed', 'conflict', 'edge', 'wide']) {
    const f = bank(issue)
    if (issue === 'edge') f.ground.z += 0.29
    if (issue === 'wide') f.wet.z += 1
    assert.notEqual((await f.water.exit()).ok, true, issue)
    assert.equal(f.water.needed(), true, issue)
  }
})

test('the complete confirmed footprint may be centred slightly inland only if it still contains the unchanged working position', async () => {
  const f = bank('safe')
  f.ground.z = 12584.63
  f.wet.z = 12585.1
  const { shoreStand, shoreProbe } = require('../src/modes/shore-stand')
  assert.equal(shoreStand(f.ctx.getBlock, f.ground), false)
  const at = shoreProbe(f.ctx.getBlock, f.ground)
  assert.ok(at.z < f.ground.z && f.ground.z - at.z < 0.12)
  assert.equal(shoreStand(f.ctx.getBlock, at), true)
  assert.equal((await f.water.exit()).ok, true)
  assert.deepEqual(f.stats(), { checks: 1, starts: 0 })
  f.ground.x += 0.1
  // The proof holds only for the unchanged working position; the received position it disproved stays disproved.
  assert.equal(f.water.confirmedDry(), false)
  assert.equal(f.water.needed(), false)
  f.receive()
  assert.equal(f.water.needed(), true)
})

test('three inconclusive checks at one bank do not consume the checks for a newly reached bank', async () => {
  const f = bank('safe')
  f.ground.x -= 3
  for (let i = 0; i < 3; i++) {
    assert.equal((await f.water.exit()).ok, false)
    for (let tick = 0; tick < 6; tick++) f.age()
  }
  f.ground.x += 3
  assert.equal((await f.water.exit()).ok, true)
})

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

test('a narrow confirmed footprint against an ice wall can step along the dry bank and must prove the new stand', async () => {
  for (const issue of ['none', 'rejected', 'unsafe', 'unknown', 'noMove', 'threat']) {
    let now = 1000, proofCount = 0, moves = 0
    const feet = { x: 14.70, y: 63, z: 82.20 }, last = { x: 14.42, y: 63.09, z: 83.29 }
    const getBlock = (x, y, z) => {
      if (issue === 'unknown' && x === 15) return { known: false }
      const wall = x >= 15 && (z !== 81 || y < 64)
      const wet = z >= 83 || x < 14 || (issue === 'unsafe' && z < 82)
      const kind = wall ? 'packed_ice' : y >= 63 ? 'air' : wet ? 'water' : 'packed_ice'
      return { known: true, name: 'minecraft:' + kind, boundingBox: kind === 'packed_ice' ? 'block' : 'empty' }
    }
    const water = createPlayerWater({
      getMode: () => 'player', shared: { playerWanted: true }, agent: {}, scope: () => 'life',
      getBlock, getPosition: () => ({ ...feet }), getConfirmedPosition: () => last, getConfirmedStamp: () => 'stamp',
      moving: () => false, blocked: () => issue === 'threat', now: () => now, sleep: async ms => { now += ms },
      reconcileExitOrigin: async () => ({ checked: true, workingOk: true, receivedOk: false }),
      proveDryExit: async (p, { radius }) => {
        proofCount++
        return { serverConfirmed: issue !== 'rejected', feet: p, radius, kind: 'server_position_volume', receivedAt: now }
      },
      start: async (p, options) => {
        moves++
        assert.equal(options.allowWater, false)
        assert.equal(p.x, 14.5)
        assert.equal(p.y, 63)
        assert.ok(p.z <= 82.5)
        if (issue !== 'noMove') Object.assign(feet, p)
      }
    })
    const out = await water.exit()
    assert.equal(out.ok, issue === 'none', issue)
    assert.equal(moves, ['none', 'noMove'].includes(issue) ? 1 : 0, issue)
    if (out.ok) assert.ok(proofCount >= 2)
  }
})

test('at the mushroom island rim a received dry step inland is separate from the later landing proof', async () => {
  const { ctx, ground, wet } = bank('safe')
  const { shoreStand } = require('../src/modes/shore-stand')
  Object.assign(ground, { x: 17877.3, y: 63, z: 14454.49 })
  Object.assign(wet, { x: 17877.47, y: 63.11, z: 14453.72 })
  const probes = [], steps = []
  const read = (x, y, z) => {
    const name = y >= 63 ? 'air' : x >= 17877 && z >= 14454 ? 'mycelium' : 'water'
    return { known: true, name: 'minecraft:' + name, boundingBox: name === 'mycelium' ? 'block' : 'empty', extra: [] }
  }
  const water = createPlayerWater({
    getMode: () => 'player', shared: { playerWanted: true }, agent: {}, scope: () => 'life',
    getBlock: read, getPosition: ctx.getFeet, getConfirmedPosition: () => wet, getConfirmedStamp: () => 'p',
    now: () => 1000, moving: () => false, sleep: async () => {}, reconcileExitOrigin: async () => ({ checked: false }),
    proveDryExit: async (p, { radius }) => {
      probes.push({ ...p })
      return { serverConfirmed: true, feet: { ...p }, receivedAt: 1000, radius, kind: 'server_position_volume' }
    },
    start: async p => { steps.push({ ...p }); Object.assign(ground, p) }
  })
  assert.equal(shoreStand(read, ground), false, 'the original footprint includes water')
  assert.equal((await water.exit()).ok, true)
  assert.equal(steps.length, 1)
  assert.equal(probes.length, 2)
  assert.equal(shoreStand(read, probes[1]), true)
  assert.equal(water.needed(), false)
})
