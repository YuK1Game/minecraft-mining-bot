'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const buildWalk = require('../src/modes/player-build-walk')
const { createDragonSupplies } = require('../src/modes/dragon-supplies')

// Live 2026-12-05 17:31-17:37 JST: a pond four cells off a dug side tunnel, every source 「No safe route found」 and the
// next tried at once (314 lines in four minutes). The third miss digs its way to the source; the misses are said once.
test('a pond that cannot be walked to is reached by the dig-and-stack way, and the misses are said once', async t => {
  const water = (x, y, z) => y === 62 && x >= 5 && x <= 7 && z >= -1 && z <= 1
  const getBlock = (x, y, z) => water(x, y, z)
    ? { known: true, name: 'minecraft:water', properties: { liquid_depth: 0 }, boundingBox: 'empty', extra: [] }
    : y <= 62 ? { known: true, name: 'minecraft:stone', boundingBox: 'block', extra: [] } : { known: true, name: 'minecraft:air', boundingBox: 'empty', extra: [] }
  let feet = { x: 0.5, y: 63, z: 0.5 }, clock = 1000
  const items = [{ slot: 0, name: 'minecraft:bucket', count: 1 }]
  const logs = [], walks = []
  const original = buildWalk.createBuildWalk
  t.after(() => { buildWalk.createBuildWalk = original })
  buildWalk.createBuildWalk = () => async (target, { done }) => {
    walks.push(target)
    feet = { x: target.x - 0.5, y: target.y + 1, z: target.z + 0.5 }
    assert.equal(done({ x: target.x - 1, y: target.y + 1, z: target.z }), true)
    return { ok: true }
  }
  const ctx = {
    cancelled: () => false, now: () => clock, getFeet: () => feet, getBlock, log: line => logs.push(line),
    shared: {}, memory: { early: {} },
    runtime: { inventory: () => ({ known: true, items }), raw: () => ({ dimension: 'overworld' }) },
    hands: { walk: async () => false, approach: async () => false, block: getBlock, why: () => 'No safe route found' },
    operations: {
      inventory: { equip: async slot => ({ slot }) },
      interactions: { useDragonItem: async ({ item }) => { assert.equal(item, 'minecraft:bucket'); items[0].name = 'minecraft:water_bucket' } }
    }
  }
  const supplies = createDragonSupplies(ctx)
  await supplies.fill('water_bucket')
  clock += 500
  await supplies.fill('water_bucket')
  assert.equal(walks.length, 0)
  assert.equal(logs.filter(line => line.includes('汲めませんでした')).length, 1)
  clock += 500
  await supplies.fill('water_bucket')
  assert.equal(walks.length, 1)
  assert.equal(items[0].name, 'minecraft:water_bucket')
})
