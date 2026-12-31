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
  assert.ok(logs.some(line => /敵が 3\.0m にいるため待ちます/.test(line)))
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

test('a held trip names the enemy, the refusal and why its wait started over once a minute', t => {
  let now = 1_000_000; t.mock.method(Date, 'now', () => now)
  const state = { near: 9, hp: 20 }, { r, logs } = setup(state)
  for (let i = 0; i < 60; i++) { now += 1250; state.hp = i % 2 ? 19 : 20; assert.equal(r.noteTravelThreatWait(true), false) }
  const held = logs.filter(line => /秒歩けていません/.test(line))
  assert.equal(held.length, 1)
  assert.match(held[0], /拒否 \d+ 回・理由 不明・待ち時間の数え直し \d+ 回: /)
  assert.match(held[0], /体力 20→19|記録なし/)
})
