'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')

test('a surface trip hands off at a received nearby portal without claiming a crossing or a trip arrival', async () => {
  const { useGate } = require('../src/modes/dragon-nether-portal')
  const { expeditionTrip } = require('../src/modes/dragon-trip')
  const gate = { x: 34, y: 96, z: -17 }
  let feet = { x: 47.5, y: 92, z: 82.7 }, block = { known: false }
  let checks = 0, active = false, stopped = 0, ended
  const ctx = {
    getFeet: () => feet,
    getBlock: (x, y, z) => x === 34 && y === 96 && z === -17 ? block : { known: false },
    travelTo: async ({ destination }, { until }) => {
      assert.equal(typeof until, 'function')
      const trip = await expeditionTrip({
        destination, until, getFeet: ctx.getFeet,
        start: () => { active = true }, status: () => ({ busy: active, remaining: 3 }),
        cancel: () => { stopped++; active = false },
        goal: { spent: () => false, mark () {}, step: () => assert.fail('no confirmed arrival'), fail: () => assert.fail('no route failure') },
        sleep: async () => {
          assert.ok(++checks <= 4)
          feet = { x: 34.5, y: checks === 1 ? 58 : 95, z: -18.6 }
          block = checks === 2 ? { known: false, name: 'minecraft:portal' }
            : { known: true, name: checks === 3 ? 'minecraft:air' : 'minecraft:portal' }
        }
      })
      ended = trip.ended
    }
  }
  assert.equal((await useGate(ctx, gate, 'nether')).done, false)
  assert.equal(checks, 4)
  assert.equal(stopped, 1)
  assert.equal(ended, 'found')
})

test('a gate on a ledge above the Bot is reached by the build walk to the stand in front of it', async () => {
  const buildPath = require.resolve('../src/modes/player-build-walk')
  const real = require(buildPath)
  const targets = []
  require.cache[buildPath].exports = { ...real, createBuildWalk: () => async (target, { done }) => { targets.push({ target, reached: done({ x: target.x, y: target.y, z: target.z }) }); return { ok: true } } }
  try {
    delete require.cache[require.resolve('../src/modes/dragon-nether-portal')]
    const { useGate } = require('../src/modes/dragon-nether-portal')
    const gate = { x: 15330, y: 80, z: 11520 }
    const getBlock = (x, y, z) => z === 11520 && (x === 15330 || x === 15331) && y >= 80 && y <= 82
      ? { known: true, name: 'minecraft:portal' }
      : { known: true, name: 'minecraft:air' }
    const walks = []
    const ctx = { getBlock, getFeet: () => ({ x: 15329.4, y: 73, z: 11528.4 }), shared: {}, hands: { walk: async to => { walks.push(to); return false } } }
    const out = await useGate(ctx, gate, 'nether')
    assert.equal(out.done, false)
    // After the climb: onto the stand, then into the gate (live 2026-12-08 03:54-03:58 JST, two cells off the portal).
    // Still outside: the other portal cell at the feet's level (live 2026-12-11 16:30 JST).
    assert.deepEqual(walks.slice(1), [{ x: 15330.5, y: 80, z: 11521.5 }, { x: 15330.5, y: 80, z: 11520.5 }, { x: 15331.5, y: 80, z: 11520.5 }])
    assert.deepEqual(targets.map(t => t.target), [{ x: 15330, y: 80, z: 11521 }])
    assert.equal(targets[0].reached, true)
    // A failed climb is not retried every tick.
    require.cache[buildPath].exports.createBuildWalk = () => async () => { targets.push('again'); return { ok: false } }
    await useGate(ctx, gate, 'nether')
    await useGate(ctx, gate, 'nether')
    assert.equal(targets.filter(t => t === 'again').length, 1)
  } finally {
    require.cache[buildPath].exports = real
    delete require.cache[require.resolve('../src/modes/dragon-nether-portal')]
  }
})

// Live 2026-12-11 14:35:45-14:37:55 JST: in the overworld gate (15464, 72, 11654) for 2 min 10 s with no change of
// dimension; the change came 4 s after the standstill watch's step aside at 120 s. Now the step aside is asked at 30 s.
test('standing in the gate 30 s with no change of dimension asks for a step out and back in', async () => {
  delete require.cache[require.resolve('../src/modes/dragon-nether-portal')]
  const { useGate } = require('../src/modes/dragon-nether-portal')
  const gate = { x: 15464, y: 72, z: 11654 }
  const getBlock = (x, y, z) => z === 11654 && (x === 15464 || x === 15465) && y >= 72 && y <= 74
    ? { known: true, name: 'minecraft:portal' } : { known: true, name: 'minecraft:air' }
  let clock = 1_000_000
  const logs = []
  const ctx = { getBlock, getFeet: () => ({ x: 15464.5, y: 72, z: 11654.5 }), shared: {}, now: () => clock, log: line => logs.push(line), hands: { walk: async () => true } }
  for (let t = 0; t < 29; t += 5) { clock = 1_000_000 + t * 1000; await useGate(ctx, gate, 'nether') }
  assert.equal(ctx.shared.standstillAside, undefined, 'not before 30 s')
  clock = 1_000_000 + 31_000
  await useGate(ctx, gate, 'nether')
  assert.ok(ctx.shared.standstillAside, 'the step aside is asked')
  assert.ok(logs.some(line => /ゲートの中で 31 秒たっても次元が変わらないため、一度外へ出て入り直します/.test(line)), logs.join('\n'))
})

// Live 2026-12-11 16:30:21-16:33:38 JST: 「ゲート内でネザーへの次元変更を待っています」 for 3 min 20 s at
// (15464.4, 72, 11653.5), two cells off the portal at x 15462; the 30 s only counted inside the portal.
test('two cells off the portal the Bot does not say it waits in the gate, tries the other portal cell, and steps aside at 30 s', async () => {
  delete require.cache[require.resolve('../src/modes/dragon-nether-portal')]
  const { useGate } = require('../src/modes/dragon-nether-portal')
  const gate = { x: 15462, y: 72, z: 11654 }
  const getBlock = (x, y, z) => x === 15462 && (z === 11654 || z === 11655) && y >= 72 && y <= 74
    ? { known: true, name: 'minecraft:portal' } : { known: true, name: 'minecraft:air' }
  let clock = 2_000_000
  const logs = [], walks = []
  const ctx = { getBlock, getFeet: () => ({ x: 15464.4, y: 72, z: 11653.5 }), shared: { gateClimbUntil: Infinity }, now: () => clock, log: line => logs.push(line), hands: { walk: async to => { walks.push(to); return false }, why: () => 'No safe route found' } }
  const first = await useGate(ctx, gate, 'nether')
  assert.doesNotMatch(first.reason, /ゲート内で/)
  assert.deepEqual(walks, [{ x: 15462.5, y: 72, z: 11654.5 }, { x: 15462.5, y: 72, z: 11655.5 }], 'the recorded cell, then the other portal cell')
  for (let t = 5; t < 29; t += 5) { clock = 2_000_000 + t * 1000; await useGate(ctx, gate, 'nether') }
  assert.equal(ctx.shared.standstillAside, undefined, 'not before 30 s')
  clock = 2_000_000 + 31_000
  await useGate(ctx, gate, 'nether')
  assert.ok(ctx.shared.standstillAside, 'the step aside is asked')
  assert.ok(logs.some(line => /ゲートのポータルへ 31 秒入れないため、一度離れて入り直します（足 15464, 72, 11653・ゲート 15462, 72, 11654・No safe route found）/.test(line)), logs.join('\n'))
})
