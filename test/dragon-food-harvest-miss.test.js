'use strict'
// Live 2026-12-03 05:35-05:49 JST: from the shut room the walk to the farm failed at once, and the food step asked for
// the same plant for fourteen minutes (「収穫できる距離まで近づきます。」).
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { harvest, missedPlant } = require('../src/modes/dragon-early-food')

test('a plant the approach failed to reach twice is left for five minutes', async () => {
  const state = {}, plant = { x: 1, y: 64, z: 2 }
  const ctx = { hands: { approach: async () => false }, cancelled: () => false }
  await harvest(ctx, plant, { name: 'minecraft:wheat' }, state)
  assert.equal(missedPlant(state, plant), false, 'one miss is tried again')
  await harvest(ctx, plant, { name: 'minecraft:wheat' }, state)
  assert.equal(missedPlant(state, plant), true)
  assert.equal(missedPlant(state, plant, Date.now() + 5 * 60000 + 1), false, 'after five minutes it is tried again')
})

// Live 2026-12-03 13:26-13:54 JST: beside the plant, the preview refused it at every look (「収穫対象への射線と足元を確認します。」).
test('a plant reached but refused by the preview twice is left for five minutes too', async () => {
  const state = {}, plant = { x: 1, y: 64, z: 2 }, started = []
  const ctx = { hands: { approach: async () => true }, cancelled: () => false, operations: { mining: { preview: () => ({ ready: false }), start: async t => started.push(t) } } }
  assert.match((await harvest(ctx, plant, { name: 'minecraft:short_grass' }, state)).reason, /射線と足元/)
  assert.equal(missedPlant(state, plant), false)
  await harvest(ctx, plant, { name: 'minecraft:short_grass' }, state)
  assert.equal(missedPlant(state, plant), true)
  assert.equal(started.length, 0)
  ctx.operations.mining.preview = () => ({ ready: true })
  await harvest(ctx, plant, { name: 'minecraft:short_grass' }, state)
  assert.equal(started.length, 1)
  assert.equal(state.harvestMiss[`${plant.x},${plant.y},${plant.z}`], undefined, 'a dig sent clears the misses')
})

// Live 2026-12-09 13:29-13:34 JST: the seed use threw 「対象の上面が見えていません」 from a stand below the plot, out of the
// step (STEP_THREW), for five minutes. A refused use is a miss of that plot.
test('a seed use the hand refuses is a miss of the plot, not a thrown step', async () => {
  const { tend } = require('../src/modes/dragon-early-food')
  const plot = { x: 5, y: 76, z: 5 }, logs = []
  const getBlock = (x, y, z) => y === plot.y ? { known: true, name: 'minecraft:farmland' } : { known: true, name: 'minecraft:air' }
  const items = [{ slot: 3, name: 'minecraft:wheat_seeds', count: 4 }]
  const ctx = {
    getBlock, getFeet: () => ({ x: 6.5, y: 76, z: 6.5 }), cancelled: () => false, log: line => logs.push(line),
    hands: { approach: async () => true }, runtime: { inventory: () => ({ items }) },
    operations: { inventory: { equip: async slot => ({ phase: 'completed', slot }) }, interactions: { useDragonItem: async () => { throw Error('対象の上面が見えていません。') } } }
  }
  const state = { plots: [plot] }
  assert.match((await tend(ctx, items, plot, state)).reason, /立ち位置/)
  assert.equal(await tend(ctx, items, plot, state), null, 'the second miss lets the plot rest')
  assert.equal(await tend(ctx, items, plot, state), null)
  assert.ok(logs.some(line => /種をまけません（対象の上面が見えていません/.test(line)))
})
