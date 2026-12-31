'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')

// Live 2026-12-05 17:59-20:40 JST: obsidian 0/10 for four hours, stairs dug down where the Bot stood and back up three
// times, while the mine's shaft went down to Y -55. The obsidian search goes down the shaft first.
test('the obsidian search goes down the mine shaft to its deepest layer once, then rests', async () => {
  const done = { status: 'completed', serverConfirmed: true }
  const calls = []
  const route = require('../src/modes/mining/mine-route'), shaft = require('../src/modes/mining/mine-shaft')
  const saved = [route.reachLayer, shaft.ensureShaft]
  route.reachLayer = async (ctx, branch, layer) => { calls.push(['reach', layer]); return done }
  shaft.ensureShaft = async (ctx, branch, layer) => { calls.push(['shaft', layer]); return done }
  delete require.cache[require.resolve('../src/modes/mining/mine-descend')]
  const { descendMine } = require('../src/modes/mining/mine-descend')
  try {
    let clock = 1000
    const logs = []
    const branch = { plan: { layers: [{ id: 'upper', y: 16 }, { id: 'lower', y: -55 }] } }
    const ctx = {
      memory: { early: { mine: { branch } } }, shared: {}, now: () => clock, log: line => logs.push(line), cancelled: () => false,
      runtime: { raw: () => ({ dimension: 'overworld', profile: 'p', realm: { id: '1' }, phase: 'spawned', health: 20, connectionId: 'c', startedAt: 1, runtimeEntityId: '5', deathId: 0 }), inventory: () => ({ known: true, items: [] }) },
      getFeet: () => ({ x: 0.5, y: 70, z: 0.5 })
    }
    const prepare = async (c, b, layer) => { calls.push(['prepare', layer]); return done }
    const enter = async (c, b, layer) => { calls.push(['enter', layer]); return done }
    const out = await descendMine(ctx, { prepare, enter })
    assert.equal(out.result.code, 'MINE_DESCENT_DONE')
    assert.deepEqual(calls.map(c => c.join(':')), ['prepare:lower', 'enter:lower', 'shaft:lower', 'reach:lower'])
    assert.ok(logs.some(line => line.includes('Y -55')))
    clock += 60000
    assert.equal(await descendMine(ctx, { prepare, enter }), null, 'rests after a trip')
    branch.segmentTask = { id: 'x' }
    clock += 60 * 60000
    assert.equal(await descendMine(ctx, { prepare, enter }), null, 'never while the mine works a section')
  } finally {
    [route.reachLayer, shaft.ensureShaft] = saved
    delete require.cache[require.resolve('../src/modes/mining/mine-descend')]
  }
})

// Live 2027-01-01 00:13-00:29 JST: twelve minutes of night in a covered hole on the way ended the trip 22 m from the shaft.
test('a trip that came nearer after a long night goes on; ten minutes without coming nearer end it', async () => {
  const { descendMine } = require('../src/modes/mining/mine-descend')
  let clock = 1000, feet = { x: 100.5, y: 70, z: 0.5 }
  const branch = { plan: { layers: [{ id: 'lower', y: -55 }], shaft: { columns: [{ x: 0, z: 0 }], landings: [], topY: 70, bottomY: -55 } } }
  const ctx = {
    memory: { early: { mine: { branch } } }, shared: {}, now: () => clock, log: () => {}, cancelled: () => false,
    runtime: { raw: () => ({ dimension: 'overworld', phase: 'spawned', health: 20 }), inventory: () => ({ known: true, items: [] }) }, getFeet: () => feet
  }
  const prepare = async () => ({ status: 'pending' })
  assert.ok(await descendMine(ctx, { prepare }))
  clock += 12 * 60000; feet = { x: 22.5, y: 70, z: 0.5 }
  assert.ok(await descendMine(ctx, { prepare }), 'nearer: goes on')
  clock += 9 * 60000
  assert.ok(await descendMine(ctx, { prepare }))
  clock += 2 * 60000
  assert.equal(await descendMine(ctx, { prepare }), null, 'no nearer for eleven minutes: rests')
})
