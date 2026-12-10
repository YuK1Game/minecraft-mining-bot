'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { siteBlockRest, HOLD_MS, REST_MS } = require('../src/modes/house/site-block-rest')

const blocked = { blocked: { x: 15342, y: 75, z: 11518 }, code: 'WATERGUARD_GROUND_UNSUPPORTED', steps: [] }

// Live 2026-12-10 16:03-16:07 JST: the Bot stood on a tree top behind 「拠点の地盤を確認しています」.
test('a levelling cell blocked for three minutes lets the Bot go on for ten, then is looked at again', () => {
  const state = {}, lines = []
  const log = line => lines.push(line)
  assert.equal(siteBlockRest(state, blocked, 0, log), false, 'first sight holds')
  assert.equal(siteBlockRest(state, blocked, HOLD_MS - 1, log), false)
  assert.equal(siteBlockRest(state, blocked, HOLD_MS, log), true, 'held three minutes: go on')
  assert.equal(lines.length, 1)
  assert.match(lines[0], /15342,75,11518/)
  assert.equal(siteBlockRest(state, blocked, HOLD_MS + REST_MS - 1, log), true)
  assert.equal(siteBlockRest(state, blocked, HOLD_MS + REST_MS, log), false, 'rest over: looked at again')
  assert.equal(siteBlockRest(state, blocked, HOLD_MS + REST_MS + HOLD_MS, log), true)
  assert.equal(lines.length, 2)
})

test('another cell, a cleared block and unreceived ground start over and are never rested', () => {
  const state = {}
  siteBlockRest(state, blocked, 0)
  assert.equal(siteBlockRest(state, { ...blocked, blocked: { x: 1, y: 2, z: 3 } }, HOLD_MS), false, 'a new cell starts over')
  assert.equal(siteBlockRest(state, { blocked: null, steps: [] }, HOLD_MS * 2), false)
  assert.equal(state.siteBlock, undefined)
  const unknown = { blocked: { x: 1, y: 2, z: 3 }, code: 'WATERGUARD_SITE_UNKNOWN' }
  siteBlockRest(state, unknown, 0)
  assert.equal(siteBlockRest(state, unknown, HOLD_MS * 5), false)
})
