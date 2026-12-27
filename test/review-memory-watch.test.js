'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { watchHost } = require('../src/runtime/connection-watches')
const { watchMemory, supervised, INTERVAL, HIGH_MS } = require('../src/runtime/memory-watch')
const MiB = 1024 * 1024
const reading = (heap = 85, old = 74, rss = 99) => ({
  heap: heap * MiB, old: old * MiB, limit: 100 * MiB, rss: rss * MiB, external: 0, buffers: 0
})

function scene () {
  let at = 1e9, value = reading()
  const events = [], logs = []
  const state = { phase: 'spawned', dimension: 'overworld', inventory: { known: true }, health: 20,
    position: { x: 5.5, y: 80.62, z: 5.5 }, positionUpdatedAt: at }
  const safety = { shelter: 'house', busy: false, foes: [], managed: true, unknown: 0, uptime: 7200 }
  const host = { shared: { playerWanted: true, botMode: 'player', restartShelter: () => safety.shelter },
    getState: () => state, entities: { nearby: () => safety.foes, stats: () => ({ unknownPositions: safety.unknown }) },
    canReload: () => !safety.busy, restart: reason => { events.push(reason); return true }, log: line => logs.push(line) }
  const args = { host, raw: () => state, input: () => null, now: () => at, restartFile: null, silenceFile: null,
    memoryOptions: { read: () => value, managed: () => safety.managed, uptime: () => safety.uptime } }
  let watch = watchHost(args)
  const step = (ms = INTERVAL) => { at += ms; state.positionUpdatedAt = at; watch.tick() }
  const run = () => { for (let i = 0; i <= HIGH_MS / INTERVAL + 1; i++) step() }
  return { step, run, safety, events, logs, state, host, change: v => { value = v }, reload: () => { watch = watchHost(args) } }
}

test('one-off and standalone clients never opt into a memory restart', () => {
  assert.equal(supervised({ args: ['--auto'], parent: 17 }), false)
  assert.equal(supervised({ args: ['--auto'], parent: 17, supervisor: '18' }), false)
  assert.equal(supervised({ args: ['--auto'], parent: 17, supervisor: '17' }), true)
  assert.equal(supervised({ args: [], parent: 17, supervisor: '17' }), false)
  assert.equal(supervised({ args: ['--dashboard'], connected: false }), false)
  assert.equal(supervised({ args: ['--dashboard'], connected: true }), true)
})

test('the CLI supervisor marks only its own child and starts one replacement with the same player arguments', async () => {
  // Run the actual CLI entry point in a separate context. Only process
  // creation and the clock are fakes; there is no Realm connection.
  const { EventEmitter } = require('node:events')
  const file = require.resolve('../scripts/keep-alive')
  const module = { exports: {} }, parent = Object.assign(new EventEmitter(), {
    env: {}, argv: ['node', file], pid: 818, execPath: 'node' })
  const spawned = [], pending = []
  function spawn (program, args) {
    const child = Object.assign(new EventEmitter(), { pid: 900 + spawned.length, kill () { assert.fail('no forced exit') } })
    const managed = supervised({ args: args.slice(2), parent: parent.pid, supervisor: parent.env.MINECRAFT_BOT_KEEP_ALIVE_PID })
    spawned.push({ child, args, managed })
    return child
  }
  const load = name => name === 'node:child_process' ? { spawn } : require('node:module').createRequire(file)(name)
  load.main = module
  require('node:vm').runInNewContext(require('node:fs').readFileSync(file, 'utf8'), {
    process: parent, module, require: load, structuredClone, __dirname: require('node:path').dirname(file), console: { log () {}, error () {} },
    setTimeout: (fn, ms) => { pending.push({ fn, ms }); return 1 }, clearTimeout () {}
  })
  assert.equal(spawned[0].managed, true)
  const f = scene()
  f.safety.managed = spawned[0].managed
  f.host.restart = reason => {
    assert.match(reason, /メモリ/)
    spawned[0].child.emit('exit', 75, null)
    return true
  }
  f.run()
  assert.equal(spawned.length, 1)
  assert.equal(pending.length, 0)
  spawned[0].child.emit('close', 75, null)
  assert.equal(pending.length, 1)
  assert.equal(pending[0].ms, 2000)
  pending.shift().fn()
  assert.equal(spawned.length, 2)
  assert.equal(spawned[1].managed, true)
  assert.deepEqual([...spawned[1].args], [...spawned[0].args])
  assert.ok(spawned[1].args.includes('--auto'))
  spawned[1].child.emit('exit', 0, null)
  spawned[1].child.emit('close', 0, null)
  assert.equal(pending.length, 0)
})

test('a large resident set or a transient heap peak cannot request a restart', () => {
  const f = scene()
  f.change(reading(30, 24, 4000))
  f.run()
  f.change(reading(95, 22, 4000))
  f.run()
  f.change(reading())
  f.step()
  f.step()
  f.change(reading(42, 25))
  f.run()
  assert.equal(f.events.length, 0)
})

test('sustained pressure survives a reload but waits for a supervised safe player shelter and can clear on its own', () => {
  const f = scene()
  f.safety.busy = true
  f.run()
  f.reload()
  f.step()
  assert.equal(f.events.length, 0)
  f.safety.busy = false
  f.change(reading(27, 22))
  f.step()
  assert.deepEqual(f.events, [])
  f.safety.shelter = null
  f.change(reading())
  f.run()
  f.reload()
  f.step()
  f.safety.shelter = 'mine'
  f.safety.foes = [{}]
  f.step()
  f.safety.foes = []
  f.host.shared.dragonNight = { inBed: { at: 123 } }
  f.step()
  assert.deepEqual(f.events, [])
  delete f.host.shared.dragonNight
  f.step()
  assert.equal(f.events.length, 1)
  assert.match(f.events[0], /メモリ/)
  f.run()
  assert.equal(f.events.length, 1)
})

test('unknowns, stopping, other modes and recent boots cannot enable an automatic recovery', () => {
  for (const patch of [f => { f.safety.managed = false }, f => { f.safety.uptime = 60 },
    f => { f.safety.unknown = 1 }, f => { f.safety.foes = null }, f => { f.state.health = 7 },
    f => { f.state.inventory.known = false }, f => { f.host.shared.inventoryUncertain = true },
    f => { f.state.dimension = 'end' }, f => { f.host.shared.botMode = 'quarry' },
    f => { f.host.shared.playerWanted = false }, f => { f.state.dead = true }]) {
    const f = scene()
    patch(f)
    f.run()
    assert.equal(f.events.length, 0, String(patch))
  }
})

test('pressure needs consecutive readings and one watch cannot grow the history without bound', () => {
  const f = scene()
  let at = 0, samples = 0
  const watcher = watchMemory({ host: f.host, now: () => at, read: () => { samples++; return reading() },
    managed: () => true, uptime: () => 7200 })
  for (let i = 0; i < 1000; i++) watcher.tick()
  assert.equal(samples, 1)
  at += 2 * HIGH_MS
  watcher.tick()
  assert.equal(watcher.request(), null)
  for (let i = 0; i < 1000; i++) { at += INTERVAL; watcher.tick() }
  assert.ok(watcher.request())
  assert.ok(watcher.snapshot().samples <= 120)
  assert.deepEqual(JSON.parse(JSON.stringify(f.host.shared)), { playerWanted: true, botMode: 'player' })
})
