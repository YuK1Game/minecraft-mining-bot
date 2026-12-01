'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { gatherBoatLogs, makesBoat } = require('../src/travel/travel-boat-wood')

test('player play does not cut logs for a travel boat', () => {
  assert.equal(gatherBoatLogs({ playerWanted: true }), false)
  assert.equal(gatherBoatLogs({ playerWanted: false }), true)
  assert.equal(gatherBoatLogs({}), true)
})

test('travelMakeBoat asks before gathering logs', () => {
  const src = fs.readFileSync(path.join(__dirname, '../src/runtime/long-travel-runtime.js'), 'utf8')
  const body = src.slice(src.indexOf('  async function travelMakeBoat (signal) {'))
  assert.match(body.slice(0, 1500), /gatherBoatLogs\(rt\.host\.shared\)\) \{ await rt\.operations\.quarry\.prepGather\(\{ logs: 3/)
})

// Live 2026-12-01 16:13 - 12-02 00:12 JST: a boat per trip, 27 of them filling the mine's large chest.
test('player play makes no travel boat: nothing rides one', () => {
  assert.equal(makesBoat({ botMode: 'player' }), false)
  assert.equal(makesBoat({ botMode: 'quarry' }), true)
  assert.equal(makesBoat({}), true)
  const src = fs.readFileSync(path.join(__dirname, '../src/runtime/long-travel-runtime.js'), 'utf8')
  const body = src.slice(src.indexOf('  async function travelMakeBoat (signal) {'))
  assert.match(body.slice(0, 200), /makesBoat\(rt\.host\.shared\)\) return \{ ok: false, reason: 'BOAT_UNUSED' \}/)
})
