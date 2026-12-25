'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { createServerSilenceWatch, SILENT_MS, EXIT_CODE } = require('../src/runtime/server-silence-watch')

// Live 2026-12-06 04:45:57-05:06 JST: input sent twenty times a second, only the world clock received back.
test('a server silent for five minutes while the expedition sends input is left once; anything received resets it', () => {
  let clock = 1e6, print = 'a', wanted = true, sending = true
  const left = [], logs = []
  const watch = createServerSilenceWatch({ fingerprint: () => print, sending: () => sending, wanted: () => wanted, leave: code => left.push(code), log: line => logs.push(line), now: () => clock })
  const run = ms => { for (let t = 0; t < ms; t += 5000) { clock += 5000; watch.tick() } }
  run(SILENT_MS - 10000)
  print = 'b'
  run(SILENT_MS - 10000)
  assert.deepEqual(left, [], 'a block update in between is an answer')
  wanted = false
  run(SILENT_MS + 10000)
  assert.deepEqual(left, [], 'not while the expedition is not wanted')
  wanted = true; sending = false
  run(SILENT_MS + 10000)
  assert.deepEqual(left, [], 'not while no input is sent')
  sending = true
  run(SILENT_MS + 10000)
  assert.deepEqual(left, [EXIT_CODE])
  assert.ok(logs.some(line => /再接続の条件を満たしていません（wanted）/.test(line)), logs.join('\n'))
  assert.ok(logs.at(-1).includes('接続し直します'))
  run(SILENT_MS * 3)
  assert.equal(left.length, 1, 'left once')
})

// Live 2026-12-06 05:19-05:35 JST: the first watch never fired; the entity table's version moved with each world
// clock packet. The Host's watch reads only what a packet of the server sets for this player and its terrain.
test('the Host watch leaves on server silence though the entity table and the prediction keep changing', () => {
  const { watchHost } = require('../src/runtime/server-silence-watch')
  let version = 0, sent = 0, clock = 1e6
  const left = []
  const host = {
    world: { stats: () => ({ blockUpdates: 21980, levelChunks: 300, subchunks: 900 }) },
    entities: { version: () => ++version },
    shared: { autoWanted: true, vitals: { health: { observedAt: 'h' } }, lastServerCorrection: { receivedAt: 'c' } },
    getState: () => ({ position: own }),
    log: () => {}
  }
  const server = { x: 15340.5, y: 17.12, z: 11488.7 }
  let own = { ...server }
  const watch = watchHost({ host, raw: () => ({ position: server, positionUpdatedAt: 'p', health: 20 }), input: () => ({ stats: () => ({ sent: sent += 100 }) }), now: () => clock, exit: code => left.push(code), file: null })
  // Standing where the server last put it: nothing comes back, and nothing is wrong (live 2026-12-06 05:52 JST).
  for (let t = 0; t < SILENT_MS * 2; t += 5000) { clock += 5000; watch.tick() }
  assert.deepEqual(left, [])
  own = { x: 15340.5, y: 17.12, z: 11482.44 }
  for (let t = 0; t < SILENT_MS + 20000; t += 5000) { clock += 5000; watch.tick() }
  return new Promise(resolve => setTimeout(() => { assert.deepEqual(left, [EXIT_CODE]); resolve() }, 700))
})

// Live 2026-12-06 06:31-07:37 JST: at the server's own position, a climb waited for a confirmation that never came.
test('the Host watch leaves a silent server at the same position once the goal has stood ten minutes', () => {
  const { watchHost, STALLED_MS } = require('../src/runtime/server-silence-watch')
  let sent = 0, clock = 1e6
  const left = []
  const shared = { autoWanted: true, vitals: {}, lastServerCorrection: null }
  const position = { x: 15334.5, y: 17.12, z: 11505.5 }
  const host = { world: { stats: () => ({ blockUpdates: 211, levelChunks: 116, subchunks: 169 }) }, shared, getState: () => ({ position }), log: () => {} }
  const watch = watchHost({ host, raw: () => ({ position, positionUpdatedAt: 'p', health: 20 }), input: () => ({ stats: () => ({ sent: sent += 100 }) }), now: () => clock, exit: code => left.push(code), file: null })
  shared.dragonStall = { since: clock }
  for (let t = 0; t < STALLED_MS - 10000; t += 5000) { clock += 5000; watch.tick() }
  assert.equal(shared.serverSilenceLeftAt, undefined, 'a goal stood for less than ten minutes keeps the connection')
  for (let t = 0; t < SILENT_MS + 20000; t += 5000) { clock += 5000; watch.tick() }
  assert.ok(Number.isFinite(shared.serverSilenceLeftAt))
  return new Promise(resolve => setTimeout(() => { assert.deepEqual(left, [EXIT_CODE]); resolve() }, 700))
})

// Live 2026-12-08 11:40-12:15 JST: after a portal every meal's swap went unanswered while other packets kept coming.
test('the Host watch leaves once the goal and the server position have both stood twenty minutes, whatever else comes', () => {
  const { watchHost, STUCK_MS } = require('../src/runtime/server-silence-watch')
  let sent = 0, clock = 1e9, blocks = 0
  const left = []
  const shared = { playerWanted: true, vitals: {}, lastServerCorrection: null }
  const position = { x: 15462.5, y: 73.62, z: 11654.6 }
  const host = { world: { stats: () => ({ blockUpdates: blocks++, levelChunks: 1, subchunks: 1 }) }, shared, getState: () => ({ position }), log: () => {} }
  const stamp = new Date(clock).toISOString()
  const watch = watchHost({ host, raw: () => ({ position, positionUpdatedAt: stamp, health: 10 }), input: () => ({ stats: () => ({ sent: sent += 100 }) }), now: () => clock, exit: code => left.push(code), file: null })
  shared.dragonStall = { since: clock }
  for (let t = 0; t < STUCK_MS - 10000; t += 5000) { clock += 5000; watch.tick() }
  assert.equal(shared.serverSilenceLeftAt, undefined, 'under twenty minutes the connection is kept')
  for (let t = 0; t < 20000; t += 5000) { clock += 5000; watch.tick() }
  assert.ok(Number.isFinite(shared.serverSilenceLeftAt))
  return new Promise(resolve => setTimeout(() => { assert.deepEqual(left, [EXIT_CODE]); resolve() }, 700))
})

// Live 2026-12-24 17:31:17-17:36:51 JST: in the long trip's night pit nothing came from the server for five minutes, the
// server's last position lay above the pit, and the watch left the connection; the pit's record went with the process and
// the Bot was walked out into the night (dead to arrows at 17:41:11). Before (main 15961f3): left, as here out of the pit.
test('the Host watch stays while the Bot waits under the lid of a recorded pit, and leaves as before out of it', () => {
  const { watchHost } = require('../src/runtime/server-silence-watch')
  let sent = 0, clock = 1e9
  const left = [], logs = []
  const shared = { playerWanted: true, vitals: {}, lastServerCorrection: null, travelNight: { cover: { x: 226, y: 116, z: 125 }, reason: 'night' } }
  const server = { x: 226.5, y: 118.62, z: 125.5 }
  let own = { x: 226.5, y: 115.62, z: 125.5 }
  const host = { world: { stats: () => ({ blockUpdates: 7, levelChunks: 1, subchunks: 1 }) }, shared, getState: () => ({ position: own }), log: line => logs.push(line) }
  const watch = watchHost({ host, raw: () => ({ position: server, positionUpdatedAt: 'p', health: 20 }), input: () => ({ stats: () => ({ sent: sent += 100 }) }), now: () => clock, exit: code => left.push(code), file: null })
  for (let t = 0; t < SILENT_MS * 2 + 20000; t += 5000) { clock += 5000; watch.tick() }
  assert.equal(shared.serverSilenceLeftAt, undefined, 'ten silent minutes under the lid keep the connection')
  assert.ok(logs.some(line => /再接続の条件を満たしていません（pit）/.test(line)), logs.join('\n'))
  own = { x: 230.5, y: 118.62, z: 125.5 }
  for (let t = 0; t < SILENT_MS + 20000; t += 5000) { clock += 5000; watch.tick() }
  assert.ok(Number.isFinite(shared.serverSilenceLeftAt), 'out of the pit the silent server is left')
  return new Promise(resolve => setTimeout(() => { assert.deepEqual(left, [EXIT_CODE]); resolve() }, 700))
})

// Live 2026-12-25 09:23:09 and 11:03:12 JST: the Bot waited in its mine for the morning (「夜のため、採掘場の中で朝を待ちます。」,
// a 300 s standstill at (281.5, 47.5, 123.5)), nothing came from the server for five minutes, and the watch left the
// connection; the keep-alive joined again. Before: left, as here once it is day.
test('the Host watch stays while the Bot waits in its mine for the morning, and leaves as before once it is day', () => {
  const { watchHost } = require('../src/runtime/server-silence-watch')
  let sent = 0, clock = 1e9
  const left = [], logs = []
  const clocks = dayTime => ({ 1: { name: 'minecraft:overworld', source: 'server_sync_world_clocks', time: 24000 * 100 + dayTime } })
  const shared = { playerWanted: true, vitals: {}, lastServerCorrection: null, worldClocks: clocks(12100), mineNightHold: { round: 100, dayTime: 11526 } }
  const position = { x: 281.5, y: 49.12, z: 123.5 }
  const host = { world: { stats: () => ({ blockUpdates: 7, levelChunks: 1, subchunks: 1 }) }, shared, getState: () => ({ position }), log: line => logs.push(line) }
  const watch = watchHost({ host, raw: () => ({ position, positionUpdatedAt: 'p', health: 20, dimension: 'overworld' }), input: () => ({ stats: () => ({ sent: sent += 100 }) }), now: () => clock, exit: code => left.push(code), file: null })
  // The goal has stood over ten minutes, so the same position does not keep the connection by itself.
  shared.dragonStall = { since: clock - 11 * 60000 }
  for (let t = 0; t < SILENT_MS * 2 + 20000; t += 5000) { clock += 5000; watch.tick() }
  assert.equal(shared.serverSilenceLeftAt, undefined, 'ten silent minutes of the night in the mine keep the connection')
  assert.ok(logs.some(line => /再接続の条件を満たしていません（mine-night）/.test(line)), logs.join('\n'))
  // A note of an earlier night holds nothing.
  shared.worldClocks = { 1: { ...clocks(12100)[1], time: 24000 * 101 + 12100 } }
  for (let t = 0; t < SILENT_MS + 20000; t += 5000) { clock += 5000; watch.tick() }
  assert.ok(Number.isFinite(shared.serverSilenceLeftAt), 'with the note of an earlier night, the silent server is left')
  return new Promise(resolve => setTimeout(() => { assert.deepEqual(left, [EXIT_CODE]); resolve() }, 700))
})

test('the mine\'s night wait is told by its note of this night and the received clock', () => {
  const { holding } = require('../src/modes/mining/mine-night')
  const shared = dayTime => ({ worldClocks: { 1: { name: 'minecraft:overworld', source: 'server_sync_world_clocks', time: 24000 * 7 + dayTime } }, mineNightHold: { round: 7, dayTime: 11600 } })
  assert.equal(holding(shared(13000), 'overworld'), true)
  assert.equal(holding(shared(300), 'overworld'), false, 'the morning')
  assert.equal(holding(shared(13000), 'nether'), false)
  assert.equal(holding({ ...shared(13000), mineNightHold: undefined }, 'overworld'), false)
  assert.equal(holding({ ...shared(13000), mineNightHold: { round: 6, dayTime: 12000 } }, 'overworld'), false, 'a note of another night')
  assert.equal(holding({ mineNightHold: { round: 7 } }, 'overworld'), false, 'an unknown clock holds nothing')
})
