'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createDragonStronghold } = require('../src/modes/dragon-stronghold')
const { expeditionTrip } = require('../src/modes/dragon-trip')
const { createGoalLedger } = require('../src/modes/goal/goal-ledger')
const { createExpeditionRetry } = require('../src/modes/dragon-retry')
const { standAside } = require('../src/modes/standstill-aside')

const air = { known: true, name: 'minecraft:air', boundingBox: 'empty', extra: [] }
function fixture () {
  const shared = { standstillAsideTurns: 3 }, clock = { at: 1e9 }, now = () => clock.at, getFeet = () => feet
  let feet = { x: 11.6, y: 63, z: 11.7 }, starts = 0, attempts = 0
  const record = { stronghold: { departed: true, destination: { x: 1074, z: 1682 } } }
  const raw = () => ({ dimension: 'overworld', phase: 'spawned', health: 20, position: feet, inventory: { known: true, items: [{ name: 'minecraft:ender_eye', count: 5 }] } })
  const ledger = createGoalLedger({ shared, now })
  ledger.open('stronghold')
  ledger.look({ value: 0, scope: 'mock-life' })
  const status = () => ({ busy: false, phase: 'stopped', reason: 'LONG_TRAVEL_BLOCKED' })
  const ctx = {
    shared, now, getFeet, getBlock: () => air, cancelled: () => false,
    runtime: { raw, inventory: () => raw().inventory, host: () => ({}) }, operations: { quarry: { travelStatus: status } },
    travelTo ({ destination }) {
      attempts++
      return expeditionTrip({ start: async () => { starts++; return {} }, status, now, goal: ledger, destination, getFeet })
    },
    cells: () => [{ x: 14, y: 63, z: 4 }, { x: 10, y: 63, z: 18 }],
    walk: async target => { feet = target; return true }
  }
  const retry = createExpeditionRetry({ raw, lifeKey: () => 1, legacyBusy: () => false, legacyIdle: () => true, loading: () => false, now })
  const step = async () => {
    if (!retry.ready()) return null
    retry.clear()
    const before = retry.snapshot()
    const out = await createDragonStronghold(ctx).step(record)
    retry.arm(out.result, before)
    return out
  }
  async function exhaust () {
    for (let pass = 0; pass < 3; pass++) { await step(); clock.at += 61000 }
    assert.equal(starts, 3)
  }
  return { shared, ctx, clock, now, step, exhaust, starts: () => starts, attempts: () => attempts }
}

test('a spent Eye trip is not shown as moving or retried by every tick; one guarded relocation can reopen it', async () => {
  const f = fixture()
  await f.exhaust()
  const blocked = await f.step()
  assert.equal(blocked.phase, 'waiting')
  assert.equal(blocked.result.status, 'blocked')
  assert.equal(blocked.result.code, 'STRONGHOLD_TRIP_SPENT')
  assert.doesNotMatch(blocked.reason, /移動します/)
  assert.ok(f.shared.standstillAside)
  assert.equal(await standAside(f.ctx, { allowed: false, now: f.now }), null)
  assert.equal(f.starts(), 3)
  assert.equal((await standAside(f.ctx, { allowed: true, now: f.now })).phase, 'working')
  assert.ok(f.ctx.getFeet().z >= 16, 'prefer a received walkable place outside the exhausted 16m cell')
  assert.equal((await f.step()).phase, 'working')
  assert.equal(f.starts(), 4)
})

test('a failed relocation keeps the trip exhausted without repeatedly nudging or searching from that spot', async () => {
  const f = fixture()
  await f.exhaust()
  let walks = 0
  f.ctx.walk = async () => { walks++; return false }
  for (let i = 0; i < 859; i++) {
    f.clock.at += 350
    await f.step()
    if (f.shared.standstillAside) await standAside(f.ctx, { now: f.now })
  }
  assert.equal(walks, 1)
  assert.equal(f.starts(), 3)
  assert.ok(f.attempts() - 3 <= 17, 'at most one initial request plus the existing 20s reconsiderations')
})

test('the early request neither digs nor walks to an unknown landing or to a cell in the same chunk', async () => {
  const f = fixture()
  await f.exhaust()
  await f.step()
  let actions = 0
  f.ctx.getBlock = (x, y, z) => z >= 16 ? { known: false } : air
  f.ctx.walk = async () => { actions++; return true }
  f.ctx.hands = { land: () => { actions++ }, footing: () => { actions++ } }
  assert.equal(await standAside(f.ctx, { now: f.now }), null)
  assert.equal(actions, 0)
  assert.equal(f.starts(), 3)
})
