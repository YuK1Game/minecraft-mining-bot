'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { createEscapeOutcomesRuntime } = require('../src/runtime/escape-outcomes-runtime')

function setup (state) {
  const logs = [], host = { shared: {}, log: m => logs.push(m) }
  const req = p => require(path.join(__dirname, '../src', p))
  const r = createEscapeOutcomesRuntime({ require: req, host, nearestHostileDistance: () => state.near, nearestHostileText: () => '', raw: () => ({ health: state.hp, dimension: 'overworld', connectionId: 1 }) })
  return { r, logs }
}

test('a trip held 90 s by enemies out of reach walks on, and a close enemy is named in the log', t => {
  let now = 1_000_000; t.mock.method(Date, 'now', () => now)
  const state = { near: 3, hp: 20 }, { r, logs } = setup(state)
  let fired = -1
  for (let i = 0; i < 80 && fired < 0; i++) { now += 2500; if (i === 50) state.near = 9; if (r.noteTravelThreatWait(true)) fired = i }
  assert.equal(fired, 50)
  assert.match(logs[0], /敵が 3\.0m にいるため待ちます/)
  assert.match(logs.at(-1), /敵へ近づかない一歩で進みます/)
  assert.equal(r.escapePaused(), true)
})

test('a lost half heart starts the wait over and says so', t => {
  let now = 1_000_000; t.mock.method(Date, 'now', () => now)
  const state = { near: 9, hp: 20 }, { r, logs } = setup(state)
  for (let i = 0; i < 20; i++) { now += 2500; assert.equal(r.noteTravelThreatWait(true), false) }
  state.hp = 19; now += 2500
  assert.equal(r.noteTravelThreatWait(true), false)
  assert.match(logs.at(-1), /数え直します（体力 20→19）/)
})
