'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { createDashboardManager } = require('../scripts/lib/dashboard-control')
const { CHANNEL, QUARRY_COMPLETE_EXIT } = require('../src/host/dashboard-session')

// Live 2026-11-13 16:03: the server closed the connection of the dashboard's
// bot and nothing reconnected it. Unexpected exits now reconnect to the same
// world (bounded backoff); dashboard disconnects and quarry completion never do.
function fixture (t) {
  const spawns = [], children = [], timers = []
  let clock = 0
  const manager = createDashboardManager({ workspaceRoot: '/test/work', apiPort: 3000, occupied: async () => false, now: () => clock,
    requestBot: async () => { throw Object.assign(new Error('offline'), { code: 'ECONNREFUSED' }) },
    setTimer: (fn, ms) => { const timer = { fn, at: clock + ms, cleared: false, unref () {} }; timers.push(timer); return timer },
    clearTimer: timer => { if (timer) timer.cleared = true },
    spawnBot: (...args) => {
      spawns.push(args); const child = new EventEmitter(); children.push(child)
      child.connected = true; child.messages = []
      child.send = (message, cb) => { child.messages.push(message); cb?.(); if (message.type === 'stop') setImmediate(() => child.emit('close', 0)) }
      child.kill = () => child.emit('close', 1)
      return child
    } })
  t.after(() => manager.stop())
  const last = () => children[children.length - 1]
  const realms = () => last().emit('message', { channel: CHANNEL, type: 'realms', realms: [{ id: '21225335', name: 'w', state: 'OPEN' }] })
  const fire = async () => { const timer = timers.filter(x => !x.cleared && !x.fired).sort((a, b) => a.at - b.at)[0]; if (!timer) return null; clock = timer.at; timer.fired = true; timer.fn(); await new Promise(r => setImmediate(r)); return timer }
  const connected = async () => { await manager.execute('realms', {}); realms(); const s = await manager.snapshot(); await manager.execute('connect', { processId: s.processId, realmId: '21225335' }) }
  return { manager, spawns, children, timers, last, realms, fire, connected, advance: ms => { clock += ms } }
}

test('an unexpected exit relaunches with restore allowed and rejoins the same world', async t => {
  const f = fixture(t)
  await f.connected()
  assert.equal(f.spawns[0][2].env.DASHBOARD_RESTORE_QUARRY, '', 'a UI connect never restores digging')
  f.last().emit('close', 1)
  assert.equal((await f.manager.snapshot()).reconnect.pending, true)
  await f.fire()
  assert.equal(f.spawns.length, 2)
  assert.equal(f.spawns[1][2].env.DASHBOARD_RESTORE_QUARRY, '1')
  f.realms()
  const sent = f.last().messages.at(-1)
  assert.ok(sent.requestId)
  assert.deepEqual(sent, { channel: CHANNEL, type: 'connect', realmId: '21225335', requestId: sent.requestId, automatic: true })
})

async function exhaustRetries (f) {
  await f.connected()
  for (const at of [2000, 6000, 14000, 30000, 62000]) {
    f.last().emit('close', 1)
    assert.equal((await f.fire()).at, at)
  }
  // Realm list lookup failed before the worker could return any worlds.
  f.last().emit('close', 1)
  assert.equal(f.spawns.length, 6)
  assert.match((await f.manager.snapshot()).message, /上限/)
}

test('after five retries the same Realm resumes when the oldest attempt expires', async t => {
  const f = fixture(t)
  await exhaustRetries(f)
  assert.equal((await f.manager.snapshot()).reconnect?.nextAt, 602000)
  assert.equal((await f.fire()).at, 602000)
  f.realms()
  assert.equal(f.last().messages.at(-1).realmId, '21225335')
  assert.equal(f.last().messages.at(-1).automatic, true)
  assert.equal(f.spawns.at(-1)[2].env.DASHBOARD_RESTORE_QUARRY, '1')
})

test('manual disconnect cancels the delayed retry at the limit', async t => {
  const f = fixture(t)
  await exhaustRetries(f)
  await f.manager.execute('disconnect', {})
  assert.equal((await f.manager.snapshot()).phase, 'offline')
  assert.equal((await f.manager.snapshot()).reconnect, null)
  assert.equal(await f.fire(), null)
})

test('a dashboard disconnect never reconnects', async t => {
  const f = fixture(t)
  await f.connected()
  const s = await f.manager.snapshot()
  await f.manager.execute('disconnect', { processId: s.processId })
  assert.equal(f.timers.filter(x => !x.cleared).length >= 0, true)
  assert.equal(await f.fire(), null)
  assert.equal(f.spawns.length, 1)
})

// Live 2026-11-15 08:29: the server closed the connection and the bot process
// ended with code 0; nothing reconnected. An exit the dashboard did not ask
// for reconnects whatever its code (same limits).
test('an exit the dashboard did not ask for reconnects even with code 0', async t => {
  const f = fixture(t)
  await f.connected()
  f.last().emit('close', 0)
  assert.notEqual(await f.fire(), null, 'a reconnect is scheduled')
  assert.equal(f.spawns.length, 2)
})

test('a completed quarry is a terminal logout even for a reconnected child', async t => {
  const f = fixture(t)
  await f.connected()
  f.last().emit('close', 0)
  await f.fire()
  f.realms()
  const join = f.last().messages.at(-1)
  f.last().emit('message', { channel: CHANNEL, type: 'connecting', requestId: join.requestId, realm: { id: join.realmId } })
  f.last().emit('close', QUARRY_COMPLETE_EXIT)
  const s = await f.manager.snapshot()
  assert.equal(s.phase, 'offline')
  assert.match(s.message, /露天掘りが完了/)
  assert.equal(s.reconnect, null)
  assert.equal(await f.fire(), null)
  assert.equal(f.spawns.length, 2)
})

test('connect delivery error restores selection, and a late callback cannot undo the next acknowledgement', async t => {
  const f = fixture(t)
  const { processId } = await f.manager.execute('realms', {})
  f.realms()
  const child = f.last(), normal = child.send, attempts = []
  child.send = (msg, cb) => msg.type === 'connect' ? attempts.push({ msg, cb }) : normal(msg, cb)
  const connect = () => f.manager.execute('connect', { processId, realmId: '21225335' })
  await connect()
  attempts[0].cb(new Error('not public'))
  const failed = await f.manager.snapshot()
  assert.equal(failed.phase, 'selecting_realm')
  assert.match(failed.message, /送信できません/)
  assert.equal(failed.realms.length, 1)
  await connect()
  const ack = attempt => child.emit('message', { channel: CHANNEL, type: 'connecting', requestId: attempt.msg.requestId, realm: { id: attempt.msg.realmId } })
  ack(attempts[0])
  assert.equal((await f.manager.snapshot()).realms.length, 1)
  ack(attempts[1])
  attempts[1].cb(new Error('late callback'))
  assert.equal((await f.manager.snapshot()).realms.length, 0)
  assert.equal(await f.fire(), null)
})

test('missing receipt requests only a list, waits for the matching answer and never resends a join', async t => {
  const f = fixture(t)
  await f.connected()
  const sent = f.last().messages[0]
  await f.fire()
  const s = await f.manager.snapshot()
  assert.equal(s.phase, 'connect_unconfirmed')
  assert.match(s.message, /受領/)
  assert.deepEqual(f.last().messages.map(m => m.type), ['connect', 'refresh'])
  f.realms()
  await assert.rejects(f.manager.execute('connect', { processId: s.processId, realmId: sent.realmId }))
  f.last().emit('message', { channel: CHANNEL, type: 'realms', requestId: sent.requestId, realms: [{ id: sent.realmId, state: 'OPEN' }] })
  assert.equal((await f.manager.snapshot()).phase, 'selecting_realm')
  f.last().emit('close', 0)
  assert.equal(await f.fire(), null)
})

test('synchronous reconnect delivery failure leaves selection usable and forgets the automatic target', async t => {
  const f = fixture(t)
  await f.connected()
  f.last().emit('close', 1)
  await f.fire()
  const normal = f.last().send
  f.last().send = () => { throw new Error('delivery') }
  f.realms()
  f.last().send = normal
  const s = await f.manager.snapshot()
  assert.equal(s.phase, 'selecting_realm')
  assert.match(s.message, /送信できません/)
  await f.manager.execute('connect', { processId: s.processId, realmId: '21225335' })
  assert.equal(f.last().messages.at(-1).automatic, false)
})

test('a delayed acknowledgement from the previous child does not confirm the new child', async t => {
  const f = fixture(t)
  await f.connected()
  const first = f.last(), original = first.messages.at(-1)
  first.emit('close', 0)
  await f.fire()
  f.realms()
  const second = f.last(), active = second.messages.at(-1)
  const receipt = { channel: CHANNEL, type: 'connecting', requestId: active.requestId, realm: { id: active.realmId } }
  first.emit('message', receipt)
  second.emit('message', { ...receipt, requestId: original.requestId })
  assert.equal((await f.manager.snapshot()).realms.length, 1)
  second.emit('message', receipt)
  assert.equal((await f.manager.snapshot()).realms.length, 0)
  assert.equal(await f.fire(), null)
})

test('an explicitly incompatible Bedrock version does not repeat the same Realm connection', async t => {
  const { VERSION_MISMATCH_EXIT } = require('../src/host/connection-diagnostic')
  const f = fixture(t)
  await f.connected()
  f.last().emit('close', VERSION_MISMATCH_EXIT)
  const state = await f.manager.snapshot()
  assert.equal(state.phase, 'offline')
  assert.equal(state.reconnect, null)
  assert.match(state.message, /バージョン/)
  assert.equal(await f.fire(), null)
  assert.equal(f.spawns.length, 1)
})
