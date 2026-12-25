'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { createSafeRestart, watchHost, CHECK_MS, SAY_MS, HOSTILE_M } = require('../src/runtime/safe-restart')

function rig (overrides = {}) {
  let clock = 1e6
  const calls = { take: 0, restart: [] }, logs = []
  const state = { request: { reason: 'PR 538' }, place: 'house', hostiles: [], busy: false, asleep: false, taken: true, able: true, ...overrides }
  const watch = createSafeRestart({
    requested: () => state.request,
    place: () => state.place,
    hostiles: () => state.hostiles,
    busy: () => state.busy,
    asleep: () => state.asleep,
    able: () => state.able,
    take: () => { calls.take++; if (state.taken) state.request = null; return state.taken },
    restart: reason => { calls.restart.push(reason); return true },
    log: line => logs.push(line),
    now: () => clock
  })
  const run = ms => { const out = []; for (let t = 0; t < ms; t += CHECK_MS) { clock += CHECK_MS; out.push(watch.tick()) } return out }
  return { state, calls, logs, run, watch }
}

// Live 2026-12-25 11:24:43 JST: the deploy ended the process with the Bot just outside the house door at dawn.
test('a restart request waits outside the house and the mine, and is taken inside with no enemy near', () => {
  const { state, calls, logs, run } = rig({ place: null })
  run(SAY_MS + CHECK_MS)
  assert.equal(calls.restart.length, 0, 'never outside')
  assert.match(logs[0], /再起動の依頼を受けました（PR 538）/)
  assert.ok(logs.some(line => /再起動の依頼を待っています（10 分・家・採掘場の外）/.test(line)), logs.join('\n'))
  state.place = 'mine'; state.hostiles = [{ name: 'zombie', distance: 9 }]
  run(SAY_MS + CHECK_MS)
  assert.equal(calls.restart.length, 0, 'never with a zombie 9 m off')
  assert.ok(logs.some(line => line.includes(`敵 1 体が ${HOSTILE_M}m 以内`)), logs.join('\n'))
  state.hostiles = []; state.busy = true
  run(CHECK_MS * 5)
  assert.equal(calls.restart.length, 0, 'never with work in flight')
  state.busy = false; state.asleep = true
  run(CHECK_MS * 5)
  assert.equal(calls.restart.length, 0, 'never in bed')
  state.asleep = false
  run(CHECK_MS * 5)
  assert.equal(calls.take, 1)
  assert.deepEqual(calls.restart, ['再起動の依頼: PR 538'])
  assert.match(logs.at(-1), /採掘場の中で接続を切って入り直します（PR 538）/)
  run(CHECK_MS * 5)
  assert.equal(calls.restart.length, 1, 'once')
})

test('nothing is done without a request, and a request withdrawn before it is taken restarts nothing', () => {
  const quiet = rig({ request: null })
  assert.deepEqual([...new Set(quiet.run(CHECK_MS * 10))], [null])
  assert.equal(quiet.logs.length, 0)
  const gone = rig({ taken: false })
  gone.run(CHECK_MS * 3)
  assert.ok(gone.calls.take >= 1)
  assert.equal(gone.calls.restart.length, 0)
})

test('a host started before the restart port keeps the request and says so once', () => {
  const { calls, logs, run } = rig({ able: false })
  assert.ok(run(CHECK_MS * 10).every(out => out === 'unable'))
  assert.equal(calls.take, 0)
  assert.equal(calls.restart.length, 0)
  assert.equal(logs.length, 1)
  assert.match(logs[0], /依頼を残したまま待ちます/)
})

test('an unknown position or a throwing port is not safe', () => {
  const { state, calls, run } = rig({ hostiles: null })
  run(CHECK_MS * 5)
  assert.equal(calls.restart.length, 0)
  state.hostiles = []
  state.place = 'house'
  state.busy = undefined
  run(CHECK_MS * 2)
  assert.equal(calls.restart.length, 1, 'busy undefined is not busy')
})

function hostRig ({ shelter = 'house', hostiles = [], canReload = true, restartPort = true, phase = 'spawned', getBlock = null } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'safe-restart-'))
  const file = path.join(dir, 'restart-request.json')
  let clock = 1e6
  const restarts = [], logs = []
  const host = {
    shared: { restartShelter: () => shelter },
    getState: () => ({ position: { x: 223.5, y: 49.12, z: 125.4 } }),
    entities: { nearby: (at, options) => { assert.equal(options.radius, HOSTILE_M); assert.equal(options.kind, 'hostile'); assert.ok(Math.abs(at.y - 47.5) < 1e-9, 'from the feet'); return hostiles } },
    log: line => logs.push(line),
    ...(getBlock ? { world: { getBlock } } : {}),
    ...(restartPort ? { restart: reason => { restarts.push(reason); return true }, canReload: () => canReload } : {})
  }
  const watch = watchHost({ host, raw: () => ({ phase, health: 20 }), file, now: () => clock })
  const run = n => { for (let i = 0; i < n; i++) { clock += CHECK_MS; watch.tick() } }
  return { file, restarts, logs, run, host }
}

test('the host watch takes the request file, closes through the host and leaves no request behind', () => {
  const { file, restarts, run } = hostRig()
  run(3)
  assert.deepEqual(restarts, [])
  fs.writeFileSync(file, JSON.stringify({ reason: 'mine table' }))
  run(2)
  assert.deepEqual(restarts, ['再起動の依頼: mine table'])
  assert.equal(fs.existsSync(file), false, 'the request is gone before the new process starts')
})

test('the host watch waits while the Bot is not spawned, an enemy is near, or the reload guard says busy', () => {
  for (const options of [{ phase: 'respawning' }, { hostiles: [{ name: 'skeleton' }] }, { canReload: false }, { shelter: null }]) {
    const { file, restarts, run } = hostRig(options)
    fs.writeFileSync(file, '{}')
    run(5)
    assert.deepEqual(restarts, [], JSON.stringify(options))
    assert.equal(fs.existsSync(file), true)
  }
  const old = hostRig({ restartPort: false })
  fs.writeFileSync(old.file, 'not json')
  old.run(5)
  assert.equal(fs.existsSync(old.file), true, 'an older host leaves the request for a restart by hand')
  assert.equal(old.logs.length, 1)
})

test('the night pit under its own lid counts as a safe place', () => {
  const { file, restarts, run, host } = hostRig({ shelter: null })
  host.shared.travelNight = { cover: { x: 223, y: 48, z: 125 } }
  const pit = require('../src/travel/night-stop')
  const inPit = pit.inPit
  pit.inPit = (lid, feet) => lid === host.shared.travelNight.cover && Math.floor(feet.x) === 223
  try {
    fs.writeFileSync(file, '{}')
    run(2)
    assert.deepEqual(restarts, ['再起動の依頼'])
  } finally { pit.inPit = inPit }
})

// The silence watch left with process.exit: the same standing player until the new login. Through the host it closes.
test('the silence watch leaves through the host restart where the host has one', async () => {
  const { watchHost: watchConnection } = require('../src/runtime/connection-watches')
  const { SILENT_MS } = require('../src/runtime/server-silence-watch')
  const make = withRestart => {
    let sent = 0, clock = 1e6
    const exits = [], restarts = []
    const position = { x: 15340.5, y: 17.12, z: 11482.44 }, server = { x: 15340.5, y: 17.12, z: 11488.7 }
    const host = {
      world: { stats: () => ({ blockUpdates: 1, levelChunks: 2, subchunks: 3 }) },
      entities: { nearby: () => [] },
      shared: { autoWanted: true, vitals: {}, lastServerCorrection: null },
      getState: () => ({ position }),
      log: () => {},
      ...(withRestart ? { restart: reason => { restarts.push(reason); return true }, canReload: () => true } : {})
    }
    const watch = watchConnection({ host, raw: () => ({ position: server, positionUpdatedAt: 'p', health: 20, phase: 'spawned' }), input: () => ({ stats: () => ({ sent: sent += 100 }) }), exit: code => exits.push(code), now: () => clock, silenceFile: null, restartFile: null })
    for (let t = 0; t < SILENT_MS + 20000; t += 5000) { clock += 5000; watch.tick() }
    return { exits, restarts }
  }
  const closed = make(true), old = make(false)
  await new Promise(resolve => setTimeout(resolve, 700))
  assert.deepEqual(closed.exits, [])
  assert.deepEqual(closed.restarts, ['サーバーからの更新が止まったため'])
  assert.deepEqual(old.exits, [75])
})

test('a monster shut in a closed pocket of air does not hold the restart; one that can get out does', () => {
  // Stone everywhere but a pocket two high at (230, 47..48, 130), and the open air of the house round the Bot.
  const block = name => ({ known: true, name, boundingBox: name === 'minecraft:air' ? 'empty' : 'block', extra: [], properties: {} })
  const world = (open = false) => (x, y, z) => {
    if (x === 230 && z === 130 && (y === 47 || y === 48)) return block('minecraft:air')
    if (open && x >= 231 && y >= 47) return block('minecraft:air')
    return block('minecraft:stone')
  }
  const zombie = { name: 'zombie', position: { x: 230.5, y: 47, z: 130.5 } }
  const shut = hostRig({ hostiles: [zombie], getBlock: world(false) })
  fs.writeFileSync(shut.file, JSON.stringify({ reason: 'PR 542' }))
  shut.run(2)
  assert.deepEqual(shut.restarts, ['再起動の依頼: PR 542'])
  const free = hostRig({ hostiles: [zombie], getBlock: world(true) })
  fs.writeFileSync(free.file, '{}')
  free.run(5)
  assert.deepEqual(free.restarts, [])
  assert.equal(fs.existsSync(free.file), true)
})
