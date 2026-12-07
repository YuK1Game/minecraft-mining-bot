'use strict'

// Remembered places are let go only when the received world says they are gone (src/modes/goal/landmark-check.js).
// Live 2026-12-08 03:16-03:28 JST: the home gate (15330, 80, 11520) was cobblestone and air after the base was built,
// and 146 decisions of the stalled goal kept it.
const test = require('node:test')
const assert = require('node:assert/strict')
const { staleLandmarks, gateHolds } = require('../src/modes/goal/landmark-check')

const B = name => ({ known: true, name: 'minecraft:' + name, boundingBox: name === 'air' ? 'empty' : 'block', extra: [] })
const worldOf = cells => (x, y, z) => cells[`${x},${y},${z}`] ?? { known: false }

test('a gate cell holds as a portal or a frame to relight, is gone as anything else, and unknown is not gone', () => {
  assert.equal(gateHolds(worldOf({ '0,60,0': B('portal') }), { x: 0, y: 60, z: 0 }), true)
  assert.equal(gateHolds(worldOf({ '0,60,0': B('air'), '0,59,0': B('obsidian') }), { x: 0, y: 60, z: 0 }), true)
  assert.equal(gateHolds(worldOf({ '0,60,0': B('air'), '0,59,0': B('cobblestone') }), { x: 0, y: 60, z: 0 }), false)
  assert.equal(gateHolds(worldOf({ '0,60,0': B('cobblestone') }), { x: 0, y: 60, z: 0 }), false)
  assert.equal(gateHolds(worldOf({}), { x: 0, y: 60, z: 0 }), null)
  assert.equal(gateHolds(worldOf({ '0,60,0': B('air') }), { x: 0, y: 60, z: 0 }), null)
})

test('the live home gate is let go on a decision, with its site and departure, and a linked gate takes its place', () => {
  const record = { nether: { homeGate: { x: 15330, y: 80, z: 11520 }, site: { x: 15329, y: 79, z: 11520 }, departure: { from: 'overworld' },
    gate: { x: 1932, y: 73, z: 1456 }, extraOverworldGates: [{ x: 15462, y: 72, z: 11654, fromNetherGate: { x: 1932, y: 73, z: 1456 } }] } }
  const getBlock = worldOf({ '15330,80,11520': B('air'), '15330,79,11520': B('air') })
  const lines = []
  const dropped = staleLandmarks({ record, dimension: 'overworld', getBlock, log: line => lines.push(line) })
  assert.deepEqual(dropped, ['home gate 15330,80,11520'])
  assert.deepEqual(record.nether.homeGate, { x: 15462, y: 72, z: 11654 })
  assert.equal(record.nether.site, undefined)
  assert.equal(record.nether.departure, undefined)
  assert.deepEqual(record.nether.extraOverworldGates, [])
  assert.equal(lines.length, 1)
  // Nothing is looked at in another dimension, and a place not received stays.
  const kept = { nether: { homeGate: { x: 0, y: 60, z: 0 } } }
  assert.deepEqual(staleLandmarks({ record: kept, dimension: 'nether', getBlock: () => B('stone') }), [])
  assert.deepEqual(staleLandmarks({ record: kept, dimension: 'overworld', getBlock: worldOf({}) }), [])
  assert.deepEqual(kept.nether.homeGate, { x: 0, y: 60, z: 0 })
})

test('a field chest received as something else is marked done in its own world only', () => {
  const scope = JSON.stringify(['p', '1', 'overworld'])
  const shared = { playerFieldChests: [
    { position: { x: 5, y: 64, z: 5 }, scope, consolidated: false },
    { position: { x: 6, y: 64, z: 6 }, scope, consolidated: false },
    { position: { x: 7, y: 64, z: 7 }, scope: JSON.stringify(['p', '1', 'nether']), consolidated: false }
  ] }
  const getBlock = worldOf({ '5,64,5': B('air'), '6,64,6': B('chest'), '7,64,7': B('air') })
  assert.deepEqual(staleLandmarks({ shared, scope, dimension: 'overworld', getBlock }), ['field chest 5,64,5'])
  assert.deepEqual(shared.playerFieldChests.map(e => e.consolidated), [true, false, false])
})
