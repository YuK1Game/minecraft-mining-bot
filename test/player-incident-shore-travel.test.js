'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const fs = require('node:fs')
const { loadIncidentScene } = require('../src/modes/incident-replay')

test('incident replay: shore-travel reproduces captured terrain and state without unknown-as-air', () => {
  const doc = JSON.parse(fs.readFileSync(path.resolve(__dirname, './fixtures/incident-shore-travel.json'), 'utf8'))
  const scene = loadIncidentScene(doc)
  const feet = scene.getFeet()
  assert.ok(feet, 'captured feet position is present')
  const summary = scene.terrainSummary()
  assert.equal(summary.available, true)
  const outside = scene.getBlock(Math.floor(feet.x) + 999, Math.floor(feet.y), Math.floor(feet.z))
  assert.equal(outside.known, false)
})

const { replayTravel } = require('./helpers/incident-travel')
test('incident replay: shore-travel travel decisions', async t => {
  const doc = JSON.parse(fs.readFileSync(path.resolve(__dirname, './fixtures/incident-shore-travel.json'), 'utf8'))
  assert.ok(Array.isArray(doc.travelReplays) && doc.travelReplays.length > 0, 'expected travel scenarios')
  for (const scenario of doc.travelReplays) {
    await t.test(scenario.name, async () => {
      assert.deepEqual(await replayTravel(loadIncidentScene(doc), scenario), scenario.expect)
    })
  }
})
