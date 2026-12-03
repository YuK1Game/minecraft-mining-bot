'use strict'

// Live 2026-12-02 04:56 JST: a saved 「water_bucket 1」 held the open build on every look, two buckets in the bag.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { droppable } = require('../src/modes/house/waterguard-open-request')

test('an open build drops a saved request for water and keeps waiting on a closing material', () => {
  assert.equal(droppable({ name: 'water_bucket', target: 1, active: true }), true)
  assert.equal(droppable({ name: 'minecraft:bucket', target: 2 }), true)
  assert.equal(droppable({ name: 'cobblestone', target: 64, upgrade: true }), false)
  assert.equal(droppable(null), false)
})

test('the runtime drops it before the open build\'s wait, and no longer saves one while the build is open', () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/modes/house/waterguard-runtime.js'), 'utf8')
  const drop = source.indexOf("require('./waterguard-open-request').droppable(state.materialRequest)")
  const wait = source.indexOf("'WATERGUARD_UPGRADE_MATERIAL_UNCONFIRMED'))")
  assert.ok(drop > 0 && wait > drop, 'the drop comes first')
  assert.match(source, /WATERGUARD_WATER_SOURCE_UNREACHED' && force && !upgradeActive\) \{[^}]*state\.materialRequest = \{ name: 'water_bucket'/)
})
