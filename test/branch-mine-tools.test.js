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

// Live 2026-12-25 04:36-04:56 JST, plan 3ca68b347d83f0d158a9 at Y48: with the stone pickaxes worn out the iron one
// was the only pickaxe for the rock, and it went from 154 uses to none in the corridor; the shield's iron (0/24) went
// back to the pickaxe's (0/3). The iron came at about 2.5 an hour.
const pick = (slot, tier, left) => ({ slot, name: `minecraft:${tier}_pickaxe`, count: 1, durabilityKnown: true, durabilityRemaining: left })
const stack = (slot, name, count) => ({ slot, name: `minecraft:${name}`, count })
function rockMine (items, { now = () => 0, shared = {} } = {}) {
  const calls = [], lines = []
  const ctx = { cancelled: () => false, memory: { stage: 'early', early: {} }, runtime: { raw: () => null }, shared, now, log: line => lines.push(line),
    supplies: { acquire: async (...args) => { calls.push(args); return { done: false } } } }
  const tools = createMineTools(ctx, { inventory: () => ({ known: true, items }), done: (code, evidence) => ({ code, evidence, status: 'completed', serverConfirmed: true }) })
  return { tools, calls, lines, ctx }
}
const IRON = { resource: 'raw_iron', targetHeld: 24, requester: 'early' }

test('a worn stone pick gets one spare for the first shaft on the home visit, without waiting for a second success', async () => {
  const items = [pick(0, 'stone', 7), stack(1, 'cobblestone', 36), stack(2, 'oak_log', 7)]
  const mine = rockMine(items)
  mine.ctx.shared.playerHouse = { origin: { x: 10, y: 90, z: 10 } }
  mine.ctx.memory.early.mine = { branch: { plan: { id: 'new', shaft: { topY: 90, bottomY: 48 } } } }
  const ask = () => mine.tools({ request: IRON, shaftOnly: true })
  mine.ctx.getFeet = () => ({ x: 41.5, y: 89, z: 11.5 })
  assert.equal((await ask()).code, 'MINE_TOOL_READY', 'no trip back only for a spare')
  mine.ctx.getFeet = () => ({ x: 13.5, y: 91, z: 11.5 })
  items[0].durabilityRemaining = 80
  assert.equal((await ask()).code, 'MINE_TOOL_READY')
  items[0].durabilityRemaining = 7
  assert.equal((await mine.tools({ request: IRON })).code, 'MINE_TOOL_READY')
  assert.equal((await ask()).serverConfirmed === true, false, 'a craft request is not a receipt')
  assert.deepEqual(mine.calls, [['stone_pickaxe', 2]])
  assert.equal((await ask()).code, 'MINE_TOOL_READY', 'a missed optional spare cannot hold up an otherwise usable tool')
  assert.equal(mine.calls.length, 1)
  items.push(pick(4, 'stone', 131))
  assert.equal((await ask()).code, 'MINE_TOOL_READY')
  assert.equal(mine.calls.length, 1)
})

test('the rock waits for a stone pickaxe made of the parts carried: the iron one is kept for the ore only it mines', async () => {
  const items = [pick(0, 'iron', 154), stack(2, 'cobblestone', 64), stack(3, 'stick', 4)]
  const mine = rockMine(items)
  const asked = await mine.tools({ request: IRON })
  assert.equal(asked.code, 'MINE_TOOL_SUPPLY')
  assert.equal(asked.detail, '岩を掘る石のツルハシを作ってから施工します。')
  assert.deepEqual(mine.calls, [['stone_pickaxe', 2]], 'one, and the spare the four sticks make')
  assert.equal(mine.lines.filter(line => /岩に使える石のツルハシがないため/.test(line)).length, 1)
  // Made: the stone one is the hands' pickaxe for the rock and for the iron ore, and nothing more is asked.
  items.push(pick(4, 'stone', 131))
  const ready = await mine.tools({ request: IRON })
  assert.equal(ready.serverConfirmed, true)
  assert.equal(ready.evidence.tool.name, 'minecraft:stone_pickaxe')
  assert.equal(mine.calls.length, 1)
  assert.equal(mine.ctx.shared.mineRockPick, undefined)
  // A face only the iron pickaxe mines is still mined with it.
  const gold = await mine.tools({ request: IRON, blockName: 'minecraft:gold_ore' })
  assert.equal(gold.evidence.tool.name, 'minecraft:iron_pickaxe')
})

test('the iron pickaxe digs the rock as before with a diamond pickaxe carried, or with no wood for the sticks', async () => {
  for (const items of [
    [pick(0, 'diamond', 800), pick(1, 'iron', 154), stack(2, 'cobblestone', 64), stack(3, 'stick', 4)],
    [pick(1, 'iron', 154), stack(2, 'cobblestone', 64)],
    [pick(1, 'iron', 154), stack(2, 'cobblestone', 2), stack(3, 'stick', 4)]
  ]) {
    const mine = rockMine(items)
    const ready = await mine.tools({ request: IRON })
    assert.equal(ready.serverConfirmed, true, JSON.stringify(items))
    assert.equal(ready.evidence.tool.name, 'minecraft:iron_pickaxe')
    assert.deepEqual(mine.calls, [])
  }
})

test('the wait for the stone pickaxe is bounded: after ten minutes the rock is dug with what is carried for thirty', async () => {
  let at = 0
  const items = [pick(0, 'iron', 154), stack(2, 'cobblestone', 64), stack(3, 'stick', 4)]
  const mine = rockMine(items, { now: () => at })
  const code = async minutes => { at = minutes * 60000; return (await mine.tools({ request: IRON })).code }
  assert.equal(await code(0), 'MINE_TOOL_SUPPLY')
  assert.equal(await code(9), 'MINE_TOOL_SUPPLY')
  assert.equal(await code(10), 'MINE_TOOL_READY')
  assert.equal(mine.lines.filter(line => /10 分で作れなかったため、30 分は持っているツルハシで掘ります/.test(line)).length, 1, mine.lines.join('\n'))
  assert.equal(await code(39), 'MINE_TOOL_READY')
  assert.equal(mine.calls.length, 2)
  assert.equal(await code(40), 'MINE_TOOL_SUPPLY', 'asked again after the rest')
  assert.equal(mine.calls.length, 3)
})

test('the spare stone pickaxes count the sticks the planks and one log carried make', async () => {
  const ask = async parts => { const mine = rockMine([pick(0, 'iron', 154), stack(2, 'cobblestone', 64), ...parts]); await mine.tools({ request: IRON }); return mine.calls[0] }
  assert.deepEqual(await ask([stack(3, 'oak_planks', 1), stack(4, 'birch_log', 7)]), ['stone_pickaxe', 4], 'two sticks of the plank and eight of one log')
  assert.deepEqual(await ask([stack(3, 'stick', 1), stack(4, 'oak_planks', 2)]), ['stone_pickaxe', 2])
  assert.deepEqual(await ask([stack(4, 'birch_log', 1)]), ['stone_pickaxe', 4])
})

test('the making of a stone pickaxe is not asked again from inside itself', async () => {
  const items = [pick(0, 'iron', 154), stack(2, 'cobblestone', 64), stack(3, 'stick', 4)]
  const mine = rockMine(items)
  let inner = null
  mine.ctx.supplies.acquire = async (...args) => { mine.calls.push(args); inner ??= await mine.tools({ request: { resource: 'cobblestone' } }); return { done: false } }
  await mine.tools({ request: IRON })
  assert.deepEqual(mine.calls, [['stone_pickaxe', 2]])
  assert.equal(inner.code, 'MINE_TOOL_READY')
})

// Away from the house each call of the supplies makes one thing; the next look found the first stone pickaxe and went
// back down without the spares.
test('the spare stone pickaxes are made on the one visit to the table, a step a call while each changes the bag', async () => {
  const items = [pick(0, 'iron', 154), stack(2, 'cobblestone', 64), stack(3, 'stick', 1), stack(4, 'oak_planks', 2)]
  const mine = rockMine(items)
  const bag = name => items.filter(item => item.name === `minecraft:${name}`).reduce((sum, item) => sum + item.count, 0)
  let climbing = true
  mine.ctx.supplies.acquire = async (name, target) => {
    mine.calls.push([name, target])
    if (climbing) return { done: false }
    if (bag('stick') < 2) { items.splice(items.findIndex(item => item.name === 'minecraft:oak_planks'), 1); items.find(item => item.name === 'minecraft:stick').count += 4; return { done: false } }
    items.find(item => item.name === 'minecraft:stick').count -= 2
    items.push(pick(10 + items.length, 'stone', 131))
    return { done: bag('stone_pickaxe') >= target }
  }
  // The first look climbs: nothing in the bag changes, one call.
  assert.equal((await mine.tools({ request: IRON })).code, 'MINE_TOOL_SUPPLY')
  assert.deepEqual(mine.calls, [['stone_pickaxe', 2]])
  // At the table: one plank pair into sticks, then the pickaxe and its spare, in the one look.
  climbing = false
  items.find(item => item.name === 'minecraft:stick').count = 1
  await mine.tools({ request: IRON })
  assert.equal(bag('stone_pickaxe'), 2)
  assert.equal(mine.calls.length, 4, JSON.stringify(mine.calls))
  assert.equal((await mine.tools({ request: IRON })).code, 'MINE_TOOL_READY')
})
