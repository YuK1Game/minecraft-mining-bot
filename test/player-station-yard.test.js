'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { homeFurnaceFirst, homeFurnace, TRIAL } = require('../src/modes/station-yard')
const { placements } = require('../src/modes/house/house-blueprint')

const origin = { x: 100, y: 64, z: 100 }
const furnace = placements(origin).find(step => step.item === 'furnace').position

function ctx ({ feet = { x: 110.5, y: 64, z: 120.5 }, dimension = 'overworld', standing = true, spent = false } = {}) {
  return {
    shared: { playerHouse: { origin } },
    getFeet: () => feet,
    runtime: { raw: () => ({ dimension }) },
    goal: { spent: trial => spent && trial.code === TRIAL.code },
    getBlock: (x, y, z) => ({ known: true, name: standing && x === furnace.x && y === furnace.y && z === furnace.z ? 'minecraft:furnace' : 'minecraft:air', properties: {} })
  }
}

test('near the house on the overworld a furnace need goes to the house furnace instead of a new one', () => {
  assert.equal(homeFurnaceFirst(ctx()), true)
})

test('far from the house, underground, in another dimension, without a standing furnace or after three misses a furnace is placed as before', () => {
  assert.equal(homeFurnaceFirst(ctx({ feet: { x: 200.5, y: 64, z: 100.5 } })), false)
  assert.equal(homeFurnaceFirst(ctx({ feet: { x: 110.5, y: 20, z: 110.5 } })), false)
  assert.equal(homeFurnaceFirst(ctx({ dimension: 'nether' })), false)
  assert.equal(homeFurnaceFirst(ctx({ standing: false })), false)
  assert.equal(homeFurnaceFirst(ctx({ spent: true })), false)
})

// Live 2026-12-04 14:22-14:32 JST: after three failed approaches to the home furnace from the flooded porch,
// homeFurnace() returned null and let dragon-supplies fall through to placing a portable furnace within 48m.
test('homeFurnace refuses portable furnace fallback within 48m of the house even after TRIAL is spent', async () => {
  const blocked = await homeFurnace(ctx({ spent: true }))
  assert.ok(blocked && !blocked.at, 'returns a non-null hold instead of falling through to portable placement')
  assert.equal(blocked.result?.code, 'HOME_FURNACE_UNREACHED')
  assert.equal(await homeFurnace(ctx({ feet: { x: 200.5, y: 64, z: 100.5 }, spent: true })), null)
})
