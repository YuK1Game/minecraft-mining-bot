'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { createMineTools } = require('../src/modes/mining/mine-tools')
const { hasWorkingPick } = require('../src/modes/dragon-supply-kit')

test('mine admission uses iron-or-below tools down to Bedrock last use (0), and guards unknown durability or reserved diamond', async () => {
  for (const remaining of [1, 0]) {
    const usable = [{ name: 'minecraft:iron_pickaxe', slot: 0, count: 1, durabilityKnown: true, durabilityRemaining: remaining }]
    assert.equal(hasWorkingPick(usable, 'iron'), true)
    const readyTools = createMineTools(
      { cancelled: () => false, runtime: { raw: () => null }, supplies: { acquire: async () => assert.fail('disposable iron pick is usable until broken') } },
      { inventory: () => ({ known: true, items: usable }), done: (code, evidence) => ({ code, evidence, status: 'completed', serverConfirmed: true }) }
    )
    assert.equal((await readyTools({ request: { resource: 'diamond' } })).serverConfirmed, true)
  }

  {
    const items = [{ name: 'minecraft:iron_pickaxe', slot: 0, count: 1, durabilityKnown: false, durabilityRemaining: null }], calls = []
    assert.equal(hasWorkingPick(items, 'iron'), true)
    const ctx = { cancelled: () => false, runtime: { raw: () => null }, supplies: { acquire: async (...args) => calls.push(args) } }
    const tools = createMineTools(ctx, { inventory: () => ({ known: true, items }) })
    const result = await tools({ request: { resource: 'diamond' } })
    assert.equal(result.code, 'MINE_TOOL_SUPPLY')
    assert.deepEqual(calls, [['iron_pickaxe', 2]])
  }
})

// A diamond one down to its kept uses is left for obsidian (dig-tool.js PREMIUM_KEEP); one well above them is used.
test('received usable higher-tier tools satisfy a lower-tier mine without making a duplicate', async () => {
  const items = [{ name: 'minecraft:diamond_pickaxe', slot: 0, count: 1, durabilityKnown: true, durabilityRemaining: 800 }]
  const ctx = { cancelled: () => false, supplies: { acquire: async () => assert.fail('already has a usable tool') } }
  const tools = createMineTools(ctx, { inventory: () => ({ known: true, items }), done: (code, evidence) => ({ code, evidence, status: 'completed', serverConfirmed: true }) })
  assert.equal((await tools({ request: { resource: 'raw_iron' } })).serverConfirmed, true)
})


test('the early mine uses carried goal diamonds for its next pick rather than replacing iron first', async () => {
  const amount = { name: 'minecraft:diamond', slot: 1, count: 4 }
  const items = [{ name: 'minecraft:iron_pickaxe', slot: 0, count: 1, durabilityKnown: false, durabilityRemaining: null }, amount]
  const calls = []
  const ctx = { cancelled: () => false, memory: { stage: 'early', early: { reserveReady: true } },
    runtime: { raw: () => null }, supplies: { acquire: async (...args) => calls.push(args) } }
  const tools = createMineTools(ctx, { inventory: () => ({ known: true, items }) })
  const request = { resource: 'diamond', targetHeld: 3, requester: 'early' }
  await tools({ request })
  amount.count = 2
  await tools({ request })
  assert.deepEqual(calls, [['diamond_pickaxe', 1], ['iron_pickaxe', 2]])
})

test('a remaining deep diamond block chooses a usable pick despite an older iron request', async () => {
  const diamonds = { name: 'minecraft:diamond', slot: 2, count: 4 }
  const items = [
    { name: 'minecraft:iron_pickaxe', slot: 0, count: 1, durabilityKnown: false, durabilityRemaining: null },
    { name: 'minecraft:stone_pickaxe', slot: 1, count: 1, durabilityKnown: true, durabilityRemaining: 110 },
    diamonds
  ]
  const calls = []
  const ctx = {
    cancelled: () => false,
    memory: { stage: 'early', early: { reserveReady: true } },
    runtime: { raw: () => null },
    supplies: { acquire: async (...args) => calls.push(args) }
  }
  const tools = createMineTools(ctx, { inventory: () => ({ known: true, items }) })
  const request = { resource: 'raw_iron', targetHeld: 3, requester: 'early' }
  await tools({ request, blockName: 'minecraft:deepslate_diamond_ore' })
  diamonds.count = 2
  await tools({ request, blockName: 'minecraft:deepslate_diamond_ore' })
  items.pop()
  items.pop()
  await tools({ request, blockName: 'minecraft:stone' })
  assert.deepEqual(calls, [['diamond_pickaxe', 1], ['iron_pickaxe', 2], ['stone_pickaxe', 1]])
})

test('remainingPickBlock includes non-slab floor ores so floor replacement requests an iron pickaxe instead of looping on MINE_TOOL_SUPPLY', async () => {
  const { remainingPickBlock } = require('../src/modes/mining/mine-controller')
  const { createMineGeometry, mineSteps, stepCells } = require('../src/modes/mining/mine-geometry')
  const plan = createMineGeometry({
    scope: { profile: 'test', realmId: '1', dimension: 'overworld' },
    anchor: { x: 0, z: 0 }, surfaceY: 64
  })
  const step = mineSteps(plan, { layer: 'upper' }).find(s => s.kind === 'branch')
  const cells = stepCells(plan, step)
  const floorCell = cells.floor[0].position ?? cells.floor[0]
  const blocks = new Map()
  for (const p of cells.clear) blocks.set(`${p.x},${p.y},${p.z}`, { known: true, name: 'minecraft:air', boundingBox: 'empty' })
  blocks.set(`${floorCell.x},${floorCell.y},${floorCell.z}`, { known: true, name: 'minecraft:gold_ore', boundingBox: 'block' })
  const ctx = {
    getBlock: (x, y, z) => blocks.get(`${x},${y},${z}`) ?? { known: true, name: 'minecraft:stone', boundingBox: 'block' },
    getFeet: () => cells.stand
  }
  const picked = remainingPickBlock(ctx, { plan }, step)
  assert.equal(picked, 'minecraft:gold_ore')

  const calls = []
  const items = [{ name: 'minecraft:stone_pickaxe', slot: 0, count: 1, durabilityKnown: true, durabilityRemaining: 80 }]
  const tools = createMineTools(
    { cancelled: () => false, runtime: { raw: () => null }, supplies: { acquire: async (...args) => calls.push(args) } },
    { inventory: () => ({ known: true, items }) }
  )
  const res = await tools({ request: { resource: 'raw_iron' }, blockName: picked })
  assert.equal(res.code, 'MINE_TOOL_SUPPLY')
  assert.deepEqual(calls, [['iron_pickaxe', 1]])

  // Once all floor cells are bottom cobblestone slabs, floor no longer asks for any pickaxe.
  for (const entry of cells.floor) {
    const p = entry.position ?? entry
    blocks.set(`${p.x},${p.y},${p.z}`, {
      known: true, name: 'minecraft:cobblestone_slab', boundingBox: 'block',
      properties: { 'minecraft:vertical_half': 'bottom' }
    })
  }
  assert.equal(remainingPickBlock(ctx, { plan }, step), null)
})

// Live 2026-12-03 04:15-04:20 JST: a cobblestone request made 13 stone pickaxes, none counted as the tool.
test('a cobblestone request is served by a carried stone pickaxe, not by making another', async () => {
  const items = [{ name: 'minecraft:stone_pickaxe', slot: 0, count: 1, durabilityKnown: true, durabilityRemaining: 130 }]
  const ctx = { cancelled: () => false, runtime: { raw: () => null }, supplies: { acquire: async () => assert.fail('a stone pickaxe is carried') } }
  const tools = createMineTools(ctx, { inventory: () => ({ known: true, items }), done: (code, evidence) => ({ code, evidence, status: 'completed', serverConfirmed: true }) })
  assert.equal((await tools({ request: { resource: 'cobblestone' } })).serverConfirmed, true)
})

// Live 2026-12-05 08:31 - 2026-12-06 08:31 JST: 18 stone picks, a climb to the surface table for each one or two.
test('a stone pick asked for in the mine brings up to three spares made from the parts carried', async () => {
  const { createMineTools } = require('../src/modes/mining/mine-tools')
  const ask = async (cobblestone, stick) => {
    const calls = []
    const items = [{ name: 'minecraft:cobblestone', slot: 2, count: cobblestone }, { name: 'minecraft:stick', slot: 3, count: stick }]
    const ctx = { cancelled: () => false, memory: { stage: 'early', early: {} }, runtime: { raw: () => null }, supplies: { acquire: async (...args) => calls.push(args) } }
    await createMineTools(ctx, { inventory: () => ({ known: true, items }) })({ request: { resource: 'raw_iron', targetHeld: 3 }, blockName: 'minecraft:stone' })
    return calls[0]
  }
  assert.deepEqual(await ask(64, 10), ['stone_pickaxe', 4])
  assert.deepEqual(await ask(64, 5), ['stone_pickaxe', 2], 'as many as the sticks carried make')
  assert.deepEqual(await ask(3, 2), ['stone_pickaxe', 1])
})
