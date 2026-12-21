'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { createDragonSupplies } = require('../src/modes/dragon-supplies')
const { createStoragePorts } = require('../src/modes/player-storage-ports')

function materials (stocks) {
  let at = 1e9
  const items = Object.entries(stocks).map(([name, count], slot) => ({ name: 'minecraft:' + name, slot, count }))
  const bag = () => ({ known: true, items: items.filter(i => i.count > 0) })
  const calls = []
  const ctx = {
    memory: { early: {} }, shared: {}, cancelled: () => false, now: () => at, sleep: async ms => { at += ms },
    getFeet: () => ({ x: 0.5, y: 65, z: 0.5 }),
    getBlock: (x, y, z) => ({ known: true, runtimeId: 2, name: y < 65 ? 'minecraft:stone'
      : x === 1 && z === 0 && y === 65 ? 'minecraft:crafting_table' : 'minecraft:air',
    boundingBox: y < 65 || x === 1 && z === 0 && y === 65 ? 'block' : 'empty' }),
    runtime: { inventory: bag, raw: () => ({ dimension: 'overworld' }) },
    hands: { approach: async () => true, walk: async () => true },
    operations: {
      perception: { entities: () => [] }, interactions: { openCraftingTable: async () => { calls.push('open') } },
      crafting: {
        closeContainer: () => {},
        craft: async (name, { times }) => {
          calls.push(times)
          for (const key of ['flint', 'stick', 'feather']) items.find(i => i.name === 'minecraft:' + key).count -= times
          const out = items.find(i => i.name === name)
          if (out) out.count += times * 4
          else items.push({ name, count: times * 4, slot: items.length })
          return { phase: 'completed', output: { name, count: times * 4 } }
        }
      }
    }
  }
  return { ctx, calls, items }
}

test('acquire arrows crafts the available complete recipes in one table visit, capped at the requested amount and one stack', async () => {
  for (const [held, target, flint, expected] of [[0, 16, 6, 4], [0, 128, 22, 16], [13, 128, 3, 3], [59, 128, 9, 1], [5, 10, 9, 2]]) {
    const { ctx, calls, items } = materials({ arrow: held, flint, stick: 32, feather: 19 })
    const out = await createDragonSupplies(ctx).acquire('arrow', target)
    assert.deepEqual(calls, ['open', expected])
    assert.equal(out.done, held + 4 * expected >= target)
    assert.equal(items[0].count, held + 4 * expected)
    assert.equal(items[1].count, flint - expected)
  }
})

test('a partial arrow update cannot confirm the whole reported table output', async () => {
  const w = materials({ arrow: 1, flint: 3, stick: 3, feather: 3 })
  w.ctx.operations.crafting.craft = async name => {
    w.items[0].count += 4
    return { phase: 'completed', output: { name, count: 12 } }
  }
  const ports = createStoragePorts({ ...w.ctx, getInventory: w.ctx.runtime.inventory })
  assert.equal(await ports.craftAtTable({ x: 1, y: 65, z: 0 }, 'minecraft:arrow', 3), false)
})
