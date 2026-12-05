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
  assert.ok(logs[0].includes('接続し直します'))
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
