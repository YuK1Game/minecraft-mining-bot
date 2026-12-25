'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { starterWool } = require('../src/modes/wool-stock')

function world (items, choices, consume = true) {
  const made = []
  const stacks = () => Object.entries(items).filter(([, n]) => n > 0).map(([n, count], slot) => ({ slot, name: 'minecraft:' + n, count }))
  const plan = output => choices.find(c => 'minecraft:' + c.output === output && Object.entries(c.inputs).every(([n, k]) => items[n] >= k))
  const ctx = {
    shared: { expeditionStarterOnly: true }, cancelled: () => false,
    memory: { early: { waterguard: { stage: 'B1', origin: { x: 0, y: 64, z: 0 }, starter: { ready: false } } } },
    runtime: { travel: () => ({ travelClock: () => ({ time: 5000, source: 'server_set_time' }) }), inventory: () => ({ known: true, items: stacks() }) },
    getFeet: () => ({ x: 0.5, y: 65, z: 0.5 }),
    operations: { perception: { entities: () => [] }, crafting: { preview: output => {
      const p = plan(output)
      return !p ? { ready: false } : { ready: true, output: { name: output, count: p.n ?? 1 },
        materials: Object.entries(p.inputs).map(([n, count]) => ({ name: 'minecraft:' + n, count })) }
    } } },
    house: { craft: async (output, times) => {
      assert.equal(times, 1)
      const p = plan(output)
      made.push(p.output)
      if (consume) {
        for (const [n, k] of Object.entries(p.inputs)) items[n] -= k
        items[p.output] = (items[p.output] ?? 0) + (p.n ?? 1)
      }
      return true
    } }
  }
  return { ctx, made, run: () => starterWool(ctx) }
}

test('a bone and the third fleece of a different colour finish one matching bed set through received recipes', async () => {
  const bag = { white_wool: 2, brown_wool: 1, bone: 1 }
  const f = world(bag, [{ output: 'bone_meal', inputs: { bone: 1 }, n: 3 },
    { output: 'white_dye', inputs: { bone_meal: 1 } }, { output: 'white_wool', inputs: { brown_wool: 1, white_dye: 1 } }])
  for (let step = 0; step < 4; step++) await f.run()
  assert.deepEqual(f.made, ['bone_meal', 'white_dye', 'white_wool'])
  assert.equal(bag.white_wool, 3)
  assert.equal(bag.brown_wool, 0)
})

test('a ready string recipe is used once, and an unchanged inventory or missing recipe cannot supply a bed', async () => {
  const recipe = [{ output: 'white_wool', inputs: { string: 4 } }]
  const exact = world({ white_wool: 2, string: 4 }, recipe)
  await exact.run()
  assert.deepEqual(exact.made, ['white_wool'])
  const missing = world({ white_wool: 2, string: 4 }, [])
  assert.equal(await missing.run(), null)
  const stale = world({ white_wool: 2, string: 4 }, recipe, false)
  assert.equal(await stale.run(), null)
  assert.equal(await stale.run(), null)
  assert.equal(stale.made.length, 1)
  const reserve = world({ white_wool: 1, brown_wool: 2, string: 4 }, recipe)
  assert.equal(await reserve.run(), null)
  assert.deepEqual(reserve.made, [])
})
