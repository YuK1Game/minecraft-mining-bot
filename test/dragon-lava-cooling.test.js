'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { coolLava } = require('../src/modes/dragon-early-quarry')
const { dragonWaterPlan } = require('../src/actions/dragon-water-use')

const observed = items => ({ known: true, items })
const block = (name, box = 'block', properties = {}) => ({ known: true, name: 'minecraft:' + name, boundingBox: box, properties, extra: [] })

test('flowing_water source (liquid_depth 0) is confirmed as placed and scooped by dragonWaterPlan', async () => {
  const world = new Map([
    ['10,-55,10', block('lava', 'empty', { liquid_depth: 0 })],
    ['11,-55,10', block('deepslate', 'block')],
    ['12,-54,10', block('deepslate', 'block')]
  ])
  const getBlock = (x, y, z) => world.get(`${x},${y},${z}`) ?? block('cave_air', 'empty')
  const inventory = [{ name: 'minecraft:water_bucket', slot: 0, count: 1, stackId: 1 }]
  let stayOpt = null
  const ctx = {
    memory: { early: { mine: {} } }, shared: {}, cancelled: () => false, log: () => {}, now: () => 1000,
    runtime: { inventory: () => observed(inventory) }, getBlock,
    getFeet: () => ({ x: 12.5, y: -53, z: 10.5 }),
    supplies: {
      waterAt: async (cell, opts) => {
        stayOpt = opts?.stay
        assert.deepEqual(cell, { x: 11, y: -55, z: 10 })
        world.set('11,-54,10', block('flowing_water', 'empty', { liquid_depth: 0 }))
        inventory[0].name = 'minecraft:bucket'
        return { done: true }
      }
    },
    operations: {
      inventory: { equip: async () => ({ slot: 0 }) },
      interactions: {
        useDragonItem: async ({ item, position, slot }) => {
          const plan = dragonWaterPlan({ item, position, slot }, {
            state: { dimension: 'overworld', inventory: { known: true, uncertain: false }, position: { x: 12.5, y: -51.38, z: 10.5 } },
            raw: { count: 1, stack_id: 1 },
            inventory: { inventoryKnown: true, inventory: [{ slot: 0, name: item, count: 1, stackId: 1 }] },
            world: { getBlock },
            lineOfSight: () => {}
          })
          assert.deepEqual(plan.target, { x: 11, y: -54, z: 10 })
          world.delete('11,-54,10')
          inventory[0].name = 'minecraft:water_bucket'
        }
      }
    }
  }
  assert.equal(await coolLava(ctx, [{ x: 10, y: -55, z: 10 }]), true)
  assert.equal(stayOpt, true, 'cooling pour must never walk off the elevated stand')
  assert.equal(ctx.memory.early.mine.pond.placed, true, 'flowing_water with liquid_depth 0 counts as placed source')
  world.set('10,-55,10', block('obsidian', 'block'))
  assert.equal(await coolLava(ctx, []), true)
  assert.equal(ctx.memory.early.mine.pond, undefined)
  assert.equal(inventory[0].name, 'minecraft:water_bucket')
})

test('coolLava clears a safe blocking window cell from the elevated stand before pouring', async () => {
  const world = new Map([
    ['10,-55,10', block('lava', 'empty', { liquid_depth: 0 })],
    ['11,-55,10', block('deepslate', 'block')],
    ['11,-53,10', block('deepslate', 'block')],
    ['12,-54,10', block('deepslate', 'block')]
  ])
  const getBlock = (x, y, z) => world.get(`${x},${y},${z}`) ?? block('air', 'empty')
  const inventory = [{ name: 'minecraft:water_bucket', slot: 0, count: 1 }]
  const mined = [], poured = []
  const ctx = {
    memory: { early: { mine: {} } }, shared: {}, cancelled: () => false, log: () => {}, now: () => 1000,
    runtime: { inventory: () => observed(inventory) }, getBlock,
    getFeet: () => ({ x: 12.5, y: -53, z: 10.5 }),
    hands: {
      pick: async () => true,
      canMine: () => true,
      mine: async cell => { mined.push(cell); world.delete(`${cell.x},${cell.y},${cell.z}`); return true }
    },
    supplies: {
      waterAt: async (cell, opts) => {
        poured.push({ cell, stay: opts?.stay })
        world.set('11,-54,10', block('water', 'empty', { liquid_depth: 0 }))
        inventory[0].name = 'minecraft:bucket'
        return { done: true }
      }
    }
  }
  assert.equal(await coolLava(ctx, [{ x: 10, y: -55, z: 10 }]), true)
  assert.deepEqual(mined, [{ x: 11, y: -53, z: 10 }])
  assert.equal(poured.length, 0)
  assert.equal(await coolLava(ctx, []), true)
  assert.deepEqual(poured, [{ cell: { x: 11, y: -55, z: 10 }, stay: true }])
  assert.equal(ctx.memory.early.mine.pond.placed, true)
})

test('coolLava rejects stands adjacent to lava and falls back to another safe direction on the same lava', async () => {
  const world = new Map([
    ['10,-55,10', block('lava', 'empty', { liquid_depth: 0 })],
    // East direction: stand (12,-53,10) has lava right beside its floor at (13,-54,10) -> must be rejected.
    ['11,-55,10', block('deepslate', 'block')],
    ['12,-54,10', block('deepslate', 'block')],
    ['13,-54,10', block('lava', 'empty', { liquid_depth: 0 })],
    // West direction: safe stand (8,-53,10).
    ['9,-55,10', block('deepslate', 'block')],
    ['8,-54,10', block('deepslate', 'block')]
  ])
  const getBlock = (x, y, z) => world.get(`${x},${y},${z}`) ?? block('air', 'empty')
  const ctx = {
    memory: { early: { mine: {} } }, shared: {}, cancelled: () => false, log: () => {}, now: () => 1000,
    runtime: { inventory: () => observed([{ name: 'minecraft:water_bucket', slot: 0, count: 1 }]) },
    getBlock, getFeet: () => ({ x: 8.5, y: -53, z: 10.5 }),
    supplies: { waterAt: async () => ({ done: false }) }
  }
  assert.equal(await coolLava(ctx, [{ x: 10, y: -55, z: 10 }]), true)
  assert.deepEqual(ctx.memory.early.mine.pond.stand, { x: 8, y: -53, z: 10 })
})
