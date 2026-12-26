'use strict'
// From the porch between the waterguard's iron doors a trip leaves by the outer door when it can, and otherwise goes
// back into the room through the inner door (src/modes/house/house-exit.js `leavePorch`).
//
// Live 2026-12-02 14:09 JST: origin (15325, 78, 11505) still marked as the starter stage, the Bot at
// (15337.5, 79, 11519.6) between the doors, the outer door's porch button not yet placed; the trip never asked for a
// door and ended with NO_BUILD_ROUTE (18 cells) again and again.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { leaveHouse, inPorch } = require('../src/modes/house/house-exit')

const ORIGIN = { x: 15325, y: 78, z: 11505, blueprint: 'waterguard-storage-rooftop', rotation: 0, constructionStage: 'starter' }
const PORCH = { x: 15337.49, y: 79, z: 11519.561 }
const ROOM = { x: 15338.5, y: 79, z: 11515.5 }

test('the live feet are in the porch; the room and the open ground are not', () => {
  assert.equal(inPorch(ORIGIN, PORCH), true)
  assert.equal(inPorch(ORIGIN, ROOM), false)
  assert.equal(inPorch(ORIGIN, { x: 15345.5, y: 79, z: 11519.5 }), false)
})

test('the ground around a starter is not the porch of a future warehouse', async () => {
  const origin = { ...ORIGIN, x: 14, y: 95, z: -20 }
  const air = () => ({ known: true, name: 'minecraft:air', boundingBox: 'empty', extra: [] })
  const visits = []
  for (const feet of [
    { x: 14.5, y: 95, z: -12.5 }, // west wall
    { x: 27.31, y: 95, z: -7.68 }, // grass one below the planned floor
    { x: 27.5, y: 96, z: -7.5 } // level with it, but neither iron door exists
  ]) {
    assert.equal(inPorch(origin, feet, air), false, JSON.stringify(feet))
    await leaveHouse({ house: { origin }, getFeet: () => feet, getBlock: air, walk: async () => false, door: async opts => visits.push(opts.direction) })
  }
  assert.deepEqual(visits, [])
})

test('the outer door refused: back through the inner door with the final layout', async () => {
  let feet = { ...PORCH }
  const asked = [], lines = []
  const door = async options => {
    asked.push({ direction: options.direction, stage: options.origin.constructionStage ?? null })
    if (options.direction === 'leave') return false
    feet = { ...ROOM }
    return true
  }
  const out = await leaveHouse({ house: { origin: ORIGIN }, getFeet: () => feet, getBlock: () => null, walk: async () => false, door, log: line => lines.push(line) })
  assert.deepEqual(asked, [{ direction: 'leave', stage: null }, { direction: 'enter', stage: null }])
  assert.equal(out, false)
  assert.deepEqual(feet, ROOM)
  assert.match(lines.at(-1), /内扉から部屋へ戻りました/)
})

test('the outer door passed: out, nothing else asked', async () => {
  let feet = { ...PORCH }
  const asked = []
  const door = async options => { asked.push(options.direction); feet = { x: 15343.5, y: 79, z: 11519.5 }; return true }
  const out = await leaveHouse({ house: { origin: ORIGIN }, getFeet: () => feet, getBlock: () => null, walk: async () => false, door })
  assert.deepEqual(asked, ['leave'])
  assert.equal(out, true)
})
