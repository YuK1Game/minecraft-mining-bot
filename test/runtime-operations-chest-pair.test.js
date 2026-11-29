'use strict'
// The house reads each Chest's received partner through operations.interactions (house-ports.js `chestPair`).
// With the port missing every dense pair named no partner and the 54-slot starter pair never proved
// (live 2026-11-30 02:01-02:57 JST). The operations object needs the whole runtime, so the wiring is read from source.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

test('operations.interactions forwards the received chest partner, and chunk packets reach the chest evidence', () => {
  const ops = fs.readFileSync(path.join(__dirname, '../src/runtime/runtime-operations.js'), 'utf8')
  const block = ops.slice(ops.indexOf('    interactions: {'))
  assert.match(block.slice(0, block.indexOf('\n    },')), /chestPair: at => rt\.interactions\.chestPair\?\.\(at\) \?\? null/)
  assert.match(fs.readFileSync(path.join(__dirname, '../src/modes/house/house-ports.js'), 'utf8'), /chestPair: at => operations\.interactions\.chestPair\?\.\(at\)/)
  const runtime = fs.readFileSync(path.join(__dirname, '../src/runtime.js'), 'utf8')
  assert.match(runtime, /if \(name === 'level_chunk' \|\| name === 'subchunk'\) return void interactions\?\.observeChunk\?\.\(name, packet\)/)
})
