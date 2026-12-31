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

// Live 2026-12-06 02:43:54 JST: the walk to a received source 12 blocks below ended beside it, and the look returned
// with nothing scooped; the obsidian trip then went on with an empty bucket. Once beside it, it is scooped at once.
test('a received source beyond the near look is scooped in the same look once the walk ends beside it', async () => {
  const water = (x, y, z) => y === 62 && x >= 5 && x <= 7 && z >= -1 && z <= 1
  const getBlock = (x, y, z) => water(x, y, z)
    ? { known: true, name: 'minecraft:water', properties: { liquid_depth: 0 }, boundingBox: 'empty', extra: [] }
    : y <= 62 ? { known: true, name: 'minecraft:stone', boundingBox: 'block', extra: [] } : { known: true, name: 'minecraft:air', boundingBox: 'empty', extra: [] }
  // Twelve blocks above the water, on a pillar: out of the near look's eight.
  let feet = { x: 0.5, y: 75, z: 0.5 }
  const items = [{ slot: 0, name: 'minecraft:bucket', count: 1 }]
  const ctx = {
    cancelled: () => false, now: () => 1000, getFeet: () => feet, getBlock, log: () => {},
    shared: {}, memory: { early: {} }, travelTo: async () => {},
    runtime: { inventory: () => ({ known: true, items }), raw: () => ({ dimension: 'overworld' }) },
    hands: { walk: async () => false, approach: async () => { feet = { x: 4.5, y: 63, z: 0.5 }; return true } },
    operations: {
      inventory: { equip: async slot => ({ slot }) },
      interactions: { useDragonItem: async ({ item }) => { assert.equal(item, 'minecraft:bucket'); items[0].name = 'minecraft:water_bucket' } }
    }
  }
  await createDragonSupplies(ctx).fill('water_bucket')
  assert.equal(items[0].name, 'minecraft:water_bucket')
})

// Live 2026-12-31 23:49 JST: water (-60,103,-1) on the floor of a ravine, the feet 23 above it. The even search ended at
// its limit (BUILD_ROUTE_SEARCH_LIMIT, 24000 cells); the guided one finds the way down on the same blocks.
test('the way down to a source far below is asked with a guided search', async t => {
  const water = (x, y, z) => y === 62 && x >= 5 && x <= 7 && z >= -1 && z <= 1
  const getBlock = (x, y, z) => water(x, y, z)
    ? { known: true, name: 'minecraft:water', properties: { liquid_depth: 0 }, boundingBox: 'empty', extra: [] }
    : y <= 62 ? { known: true, name: 'minecraft:stone', boundingBox: 'block', extra: [] } : { known: true, name: 'minecraft:air', boundingBox: 'empty', extra: [] }
  const feet = { x: 0.5, y: 80, z: 0.5 }, asked = []
  const original = buildWalk.createBuildWalk
  t.after(() => { buildWalk.createBuildWalk = original })
  buildWalk.createBuildWalk = () => async (target, options) => { asked.push(options.limits); return { ok: false, code: 'NO_BUILD_ROUTE' } }
  const ctx = {
    cancelled: () => false, now: () => 1000, getFeet: () => feet, getBlock, log: () => {},
    shared: {}, memory: { early: {} }, travelTo: async () => {},
    runtime: { inventory: () => ({ known: true, items: [{ slot: 0, name: 'minecraft:bucket', count: 1 }] }), raw: () => ({ dimension: 'overworld' }) },
    hands: { walk: async () => false, approach: async () => false, block: getBlock },
    operations: { inventory: { equip: async slot => ({ slot }) }, interactions: {} }
  }
  await createDragonSupplies(ctx).fill('water_bucket')
  assert.equal(asked.length, 1)
  assert.ok(asked[0].greed >= 12)
})
