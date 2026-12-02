'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const vm = require('node:vm')
const { createHostPacketReceiver, resumeRuntimeSafely } = require('../src/host/host')
const { createBotLog } = require('../src/host/bot-log')
const { createWorldMapRecorder } = require('../src/host/world-map-recorder')
const logFormat = require('../src/common/log-format')
const { main: keepAliveMain } = require('../scripts/keep-alive')

test('received host events persist explicit severity and full redacted failure details through the real log sink', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'host-log-'))
  t.after(() => fs.rm(directory, { recursive: true, force: true }))
  const file = path.join(directory, 'bot.log'), output = []
  const { log, liveLog } = createBotLog({ file, now: () => Date.UTC(2026, 11, 2, 15, 1, 2, 345), output: line => output.push(line) })
  t.after(() => liveLog.close())
  const failure = Object.assign(new Error(`checkpoint ${'x'.repeat(240)} FINAL_DETAIL Bearer fake-secret-token`), { code: 'EIO' })
  const state = { health: 20, dimension: 'overworld', runtimeEntityId: '1' }
  const shared = { loadingScreenEnded: true, persistDragonBoundary: async () => { throw failure } }
  let stops = 0
  const receiver = createHostPacketReceiver({
    state, shared, meta: { version: '1.26.60' }, log,
    cache: { observe () {} }, world: { applyPacket () {} }, entities: { applyPacket () {} },
    applyState: (name, packet) => { if (name === 'change_dimension') state.dimension = packet.dimension; if (name === 'set_health') state.health = packet.health },
    getLifecycle: () => null, getDimensionHandoff: () => ({ begin () {}, pending: () => false }),
    getCurrent: () => ({ applyPacket () {}, stopActions: () => { stops++ } })
  })
  receiver.receive('change_dimension', { dimension: 'nether' })
  await new Promise(resolve => setImmediate(resolve))
  receiver.receive('set_health', { health: 18 })
  await liveLog.close()
  const contents = await fs.readFile(file, 'utf8'), lines = contents.trimEnd().split('\n')
  assert.deepEqual(lines, output, 'console and file share the exact records')
  const records = lines.map(logFormat.parseLogLine)
  assert.deepEqual(records.map(({ level, category }) => [level, category]), [['ERROR', 'system'], ['WARN', 'safety']])
  assert.match(lines[0], /FINAL_DETAIL/)
  assert.match(lines[0], /EIO/)
  assert.match(lines[0], /stack/)
  assert.doesNotMatch(contents, /fake-secret-token/)
  assert.equal(stops, 1, 'the observed damage still pauses current actions')
  assert.equal(state.safety.action, 'paused_while_connected')
})

test('runtime resume failure exposes the original error to diagnostics without placing it in shared state', () => {
  const shared = {}, failure = new Error('resume failed'), observations = []
  assert.equal(resumeRuntimeSafely({ resumeRequested: () => { throw failure } }, { shared, source: 'reload', onError: (...args) => observations.push(args) }), false)
  assert.equal(observations.length, 1)
  assert.equal(observations[0][1], failure)
  assert.equal(shared.runtimeResumeError, observations[0][0])
  assert.equal(Object.hasOwn(shared.runtimeResumeError, 'error'), false)
  assert.equal(shared.runtimeResumeError.message, 'resume failed')
})

test('early startup errors use the common format without opening a second file writer, and cancellation is informational', async () => {
  const source = await fs.readFile(path.resolve(__dirname, '../src/main.js'), 'utf8')
  for (const cancelled of [false, true]) {
    const failure = Object.assign(new Error(cancelled ? 'Cancelled by owner' : 'Profile lock is already held'), { code: cancelled ? 'CANCELLED' : 'PROFILE_LOCKED' })
    const output = [], processStub = { exitCode: null }, required = []
    vm.runInNewContext(source, {
      require: name => {
        required.push(name)
        if (name === './host/host') return { main: async () => { throw failure } }
        if (name === './common/log-format') return logFormat
        assert.fail(`startup diagnostics must not import another writer: ${name}`)
      },
      console: { error: line => output.push(line) }, process: processStub
    }, { filename: 'main.js' })
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(output.length, 1)
    assert.deepEqual(required, ['./host/host', './common/log-format'])
    const record = logFormat.parseLogLine(output[0])
    assert.equal(record.level, cancelled ? 'INFO' : 'ERROR')
    assert.equal(record.category, 'system')
    assert.match(record.message, new RegExp(failure.code))
    assert.equal(processStub.exitCode, cancelled ? 0 : 1)
  }
})

test('supervisor distinguishes reconnect warnings from exhausted retries with the common labels', t => {
  const output = [], errors = [], previousExitCode = process.exitCode
  t.mock.method(console, 'log', line => output.push(line))
  t.mock.method(console, 'error', line => errors.push(line))
  t.after(() => { process.exitCode = previousExitCode })
  let callbacks, starts = 0
  keepAliveMain([], options => { callbacks = options; return { start: () => { starts++ } } })
  assert.equal(starts, 1)
  callbacks.onState({ phase: 'running' })
  assert.equal(output.length, 0)
  callbacks.onState({ phase: 'backoff', nextDelayMs: 2000, lastExit: { code: 1 }, restarts: 2 })
  callbacks.onStop({ reason: 'restart_limit', restarts: 5, exitCode: 1 })
  assert.deepEqual(output.concat(errors).map(line => { const row = logFormat.parseLogLine(line); return [row.level, row.category] }), [['WARN', 'connection'], ['ERROR', 'connection']])
  assert.match(output[0], /2秒後/)
  assert.match(errors[0], /上限/)
  assert.equal(process.exitCode, 1)
})

test('map recorder defers logger access until observation and retains read, periodic-save and shutdown-save failures', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'map-log-'))
  t.after(() => fs.rm(directory, { recursive: true, force: true }))
  const file = path.join(directory, 'bot.log'), callbacks = []
  let terrain, tick, unsubscribed = false, intervalCleared = false
  const failure = Object.assign(new Error('map storage unavailable'), { code: 'EACCES' })
  const recorder = createWorldMapRecorder({
    world: { onTerrain: fn => { terrain = fn; return () => { unsubscribed = true } }, dimension: () => 'overworld' },
    store: { get: () => { throw failure }, flush: () => { throw failure } },
    realmId: () => 'offline-fixture', schedule: fn => callbacks.push(fn),
    timers: { setInterval: fn => { tick = fn; return { unref () {} } }, clearInterval: () => { intervalCleared = true } },
    // The real Host creates its recorder before acquiring the process lock,
    // then creates its logger afterwards. Construction must not invoke this.
    log: (...args) => log(...args)
  })
  const { log, liveLog } = createBotLog({ file, output: () => {} })
  t.after(() => liveLog.close())
  assert.equal(liveLog.snapshot().queuedBytes, 0)
  terrain({ kind: 'block', position: { x: 0, y: 64, z: 0 } })
  callbacks.shift()()
  tick()
  recorder.stop()
  await liveLog.close()
  const lines = (await fs.readFile(file, 'utf8')).trimEnd().split('\n')
  assert.equal(lines.length, 3)
  for (const line of lines) {
    const record = logFormat.parseLogLine(line)
    assert.deepEqual([record.level, record.category], ['WARN', 'system'])
    assert.match(record.message, /EACCES/)
  }
  assert.match(lines[2], /終了時/)
  assert.equal(unsubscribed, true)
  assert.equal(intervalCleared, true)
})
