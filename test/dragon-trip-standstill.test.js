'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { createGoalLedger } = require('../src/modes/goal/goal-ledger')
const { createProgress } = require('../src/modes/dragon-progress')
const { expeditionTrip } = require('../src/modes/dragon-trip')
const { TTL_MS } = require('../src/modes/return/return-failures')

const from = { x: 76.25, y: 80, z: 72.5 }
const destination = { x: 204, z: 300 }
const way = (target = '12,18', origin = '4,4') => ({ stage: 'trip', target, code: 'TRIP_FAILED', state: { from: origin } })
const other = { stage: 'station', target: 'test-station', code: 'STATION_NOT_OPENED' }

function scenario (key = 'stronghold') {
  let at = 1000000, feet = from, starts = 0, resets = 0
  const now = () => at
  const shared = { strongholdLastSurfaceTrip: '4,4,12,18' }
  const ledger = createGoalLedger({ shared, now })
  const { goal: g } = ledger.open(key)
  ledger.look({ scope: 'connection-a/life-1' })
  const progress = createProgress({ shared, ledger, now, getFeet: () => feet, onReset: () => { resets++ } })
  for (const failure of [way(), way('14,18'), way('12,18', '5,4'), other]) {
    for (let i = 0; i < 3; i++) ledger.fail(failure)
  }
  const trip = (target = destination) => expeditionTrip({
    start: async () => { starts++; return { operationId: 'fixture' } },
    status: () => ({ busy: false, phase: 'failed' }), cancel: async () => {},
    now, destination: target, goal: ledger, getFeet: () => feet
  })
  const reconsider = (previous = 2) => { g.decisions = previous; return progress.decideNow('60') }
  return { shared, g, ledger, trip, reconsider, advance: ms => { at += ms }, move: p => { feet = p }, starts: () => starts, resets: () => resets }
}

test('third standstill reconsideration keeps only the exhausted current stronghold trip', async () => {
  const q = scenario()
  q.move({ ...from, x: 74.75 })
  assert.equal(q.reconsider(), true)
  assert.equal(q.resets(), 1)
  assert.equal((await q.trip()).ended, 'spent')
  assert.equal(q.starts(), 0)
  assert.equal(q.ledger.spent(way('14,18')), false)
  assert.equal(q.ledger.spent(way('12,18', '5,4')), false)
  assert.equal(q.ledger.spent(other), false)
})

test('the preserved failure does not block another origin or destination', async () => {
  const q = scenario()
  q.reconsider()
  await q.trip({ x: 236, z: 300 })
  q.move({ ...from, x: 81.25 })
  await q.trip()
  assert.equal(q.starts(), 2)
  assert.equal(q.ledger.spent(way()), true)
})

test('other goals, expired entries and explicit reset retain existing reset semantics', async () => {
  const q = scenario('nether')
  q.reconsider()
  assert.equal(q.ledger.spent(way()), false)
  const expired = scenario()
  expired.reconsider()
  expired.advance(TTL_MS + 1)
  assert.equal(expired.ledger.spent(way()), false)
  expired.reconsider(5)
  await expired.trip()
  assert.equal(expired.starts(), 1)
  const explicit = scenario()
  explicit.reconsider()
  explicit.ledger.resetFailures()
  await explicit.trip()
  assert.equal(explicit.starts(), 1)
})

for (const scope of ['connection-b/life-1', 'connection-a/life-2']) {
  test('the old origin failure does not outlive ' + scope, async () => {
    const q = scenario()
    q.reconsider()
    q.ledger.look({ scope })
    q.reconsider(5)
    await q.trip()
    assert.equal(q.starts(), 1)
  })
}

test('held recovery and ordinary reconsideration keep their existing behavior', () => {
  const q = scenario()
  q.g.hold = { code: 'HEAL' }
  assert.equal(q.reconsider(), false)
  assert.equal(q.resets(), 0)
  assert.equal(q.ledger.spent(other), true)
  q.g.hold = null
  assert.equal(q.reconsider(1), true)
  assert.equal(q.resets(), 1)
  assert.equal(q.ledger.spent(other), true)
})

test('missing or obsolete surface context cannot exempt another failure from reset', () => {
  for (const marker of [undefined, 'bad', '5,4,12,18', '4,4,17,18']) {
    const q = scenario()
    q.shared.strongholdLastSurfaceTrip = marker
    q.reconsider()
    assert.equal(q.ledger.spent(way()), false)
    assert.equal(q.ledger.spent(other), false)
  }
})
