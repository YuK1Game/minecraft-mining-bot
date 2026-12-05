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
