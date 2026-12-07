'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { stoneFloor, DEPTH, NEAR_M, IDLE_MS } = require('../src/modes/stone-depth')

test('the stone gathering keeps a floor a few blocks under the highest place it stood at round here', () => {
  let clock = 0, feet = { x: 0.5, y: 78, z: 0.5 }
  const ctx = { shared: {}, getFeet: () => feet, runtime: { raw: () => ({ dimension: 'overworld' }) }, now: () => clock }
  assert.equal(stoneFloor(ctx), 78 - DEPTH)
  // Going down the stair it digs does not take the floor down with it (live 2026-11-30 03:52 JST: y 78 to y 57).
  for (let y = 77; y >= 70; y--) { feet = { x: 0.5, y, z: 0.5 }; clock += 2000; assert.equal(stoneFloor(ctx), 78 - DEPTH) }
  // Up a hill beside it, the floor follows.
  feet = { x: 6.5, y: 84, z: 0.5 }; clock += 2000
  assert.equal(stoneFloor(ctx), 84 - DEPTH)
  // Somewhere else, or another errand later, it is counted from there.
  feet = { x: NEAR_M + 20.5, y: 64, z: 0.5 }; clock += 2000
  assert.equal(stoneFloor(ctx), 64 - DEPTH)
  feet = { x: NEAR_M + 20.5, y: 50, z: 0.5 }; clock += IDLE_MS + 1
  assert.equal(stoneFloor(ctx), 50 - DEPTH)
  assert.equal(stoneFloor({ shared: {}, getFeet: () => null }), -Infinity)
})

test('far under the floor the stair could reach (down a ladder shaft) the floor is counted from there', () => {
  let clock = 0, feet = { x: 15318.5, y: 101, z: 11382.5 }
  const ctx = { shared: {}, getFeet: () => feet, runtime: { raw: () => ({ dimension: 'overworld' }) }, now: () => clock }
  assert.equal(stoneFloor(ctx), 101 - DEPTH)
  // Live 2026-12-07 10:46 JST: at the shaft's foot the entrance's top left no stone in reach.
  feet = { x: 15318.5, y: -55, z: 11383.5 }; clock += 60000
  assert.equal(stoneFloor(ctx), -55 - DEPTH)
})
