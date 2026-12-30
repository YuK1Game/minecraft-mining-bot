'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { automaticCommands } = require('../src/runtime/automatic-commands')

// Live 2026-12-30 JST: every relay of a player-mode trip ended 「中継点への到着をサーバー位置で確認できません」 because the
// relay witness was gated on the sandbox command variable, although player mode sends no command (settle witness).
test('the relay witness is gated on the sandbox variable only when automatic commands are on', () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/runtime/long-travel-runtime.js'), 'utf8')
  assert.match(source, /automaticCommands\(rt\.host\)\s*\?\s*!process\.env\.BOT_RELAY_WITNESS_REALM_ID[^:]*:\s*false\)/)
  assert.equal(automaticCommands({ shared: { botMode: 'player' }, meta: {} }), false)
  assert.equal(automaticCommands({ shared: { botMode: 'quarry' }, meta: { startGame: { enable_commands: false } } }), false)
  assert.equal(automaticCommands({ shared: { botMode: 'quarry' }, meta: { startGame: { enable_commands: true } } }), true)
})
