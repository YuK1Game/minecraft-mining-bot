'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { takeFoodStock, stockedFuel } = require('../src/modes/food-stock')
const { storedItems } = require('../src/modes/dragon-stored-items')
const { fuelWanted } = require('../src/modes/cook-fuel')
const { count } = require('../src/modes/dragon-supply-kit')

// Live 2026-12-09 10:15-10:35 JST: 「food 0/6 ← log 0/2」 at hunger 12 with raw meat and coal in the home's chests.
const origin = { x: 100, y: 64, z: 100 }
const large = rows => { const slots = Array.from({ length: 54 }, (_, slot) => ({ slot, name: null, count: 0 })); rows.forEach(([name, n], i) => { slots[i] = { slot: i, name: 'minecraft:' + name, count: n } }); return slots }
function fixture ({ feet = { x: 103.5, y: 64, z: 103.5 }, chests, bag = [] }) {
  const shared = { playerHouse: { origin }, playerChestMemory: { seen: new Map(chests) } }
  const calls = [], logs = []
  let clock = 1000
  const state = { feet: { ...feet }, bag: bag.map(([name, n]) => ({ name: 'minecraft:' + name, count: n })) }
  const ctx = { shared, runtime: { raw: () => ({ dimension: 'overworld' }) }, getFeet: () => state.feet, getBlock: () => ({ known: true, name: 'minecraft:air' }), cancelled: () => false, now: () => clock, log: line => logs.push(line) }
  const ports = {
    held: name => count(name, state.bag), pending: reason => ({ done: false, reason }),
    bank: async (pos, item, amount, take) => { calls.push(['bank', pos.x, item, amount, take]); return { done: false, reason: 'chest' } },
    approachHome: async (_, pos) => { calls.push(['walk', pos.x]); return false }
  }
  return { ctx, ports, calls, logs, state, tick: ms => { clock += ms } }
}

test('raw meat and cooked food in a recorded chest are things the stored items know', () => {
  const shared = { playerHouse: { origin }, playerChestMemory: { seen: new Map([['104,65,104', large([['beef', 3], ['porkchop', 3], ['mutton', 1], ['cooked_beef', 2], ['apple', 3]])]]) } }
  const feet = { x: 102, y: 64, z: 102 }
  assert.deepEqual(storedItems(shared, 'raw_food', feet, 6).map(e => e.count), [7], 'every kind of raw meat counts as one group')
  assert.deepEqual(storedItems(shared, 'food', feet, 6).map(e => e.count), [2], 'cooked food only: an apple is not a provision')
})

test('cooked food in a chest is taken first, raw meat when there is none', async () => {
  const both = fixture({ chests: [['104,65,104', large([['cooked_beef', 4], ['beef', 8]])]] })
  assert.notEqual(await takeFoodStock(both.ctx, 6, both.ports), null)
  assert.deepEqual(both.calls, [['bank', 104, 'food', 4, true]], 'the four cooked there; the raw meat for the rest comes on a later look')
  const raw = fixture({ chests: [['104,65,104', large([['beef', 3], ['porkchop', 3], ['chicken', 1], ['coal', 7]])]] })
  assert.notEqual(await takeFoodStock(raw.ctx, 6, raw.ports), null)
  assert.deepEqual(raw.calls, [['bank', 104, 'raw_food', 6, true]])
  assert.match(raw.logs[0], /raw_food は記録済みのチェスト \(104, 65, 104\) に 7 個あるため、作る前にそこから取り出します（不足 6）/)
})

test('ordinary food restocking takes only the surplus over the eight reserved meals', async () => {
  for (const [stock, have, take] of [[8, 15, 0], [11, 15, 3], [8, 0, 8]]) {
    const f = fixture({ chests: [['104,65,104', large([['cooked_beef', stock]])]], bag: [['bread', have]] })
    f.ctx.shared.expeditionStarterOnly = true
    f.ctx.memory = { stage: 'early', early: { reserveReady: true, reserveAt: { x: 104, y: 65, z: 104 } } }
    await takeFoodStock(f.ctx, 32, f.ports)
    assert.deepEqual(f.calls, take ? [['bank', 104, 'food', have + take, true]] : [])
  }
})

test('what the bag already holds, cooked or raw, is not asked of the chest again', async () => {
  const f = fixture({ chests: [['104,65,104', large([['beef', 30]])]], bag: [['cooked_beef', 2], ['mutton', 3]] })
  assert.notEqual(await takeFoodStock(f.ctx, 8, f.ports), null)
  assert.deepEqual(f.calls, [['bank', 104, 'raw_food', 6, true]], 'three raw held and three more make the six that are not cooked yet')
  f.state.bag = [{ name: 'minecraft:cooked_beef', count: 2 }, { name: 'minecraft:mutton', count: 6 }]
  assert.equal(await takeFoodStock(f.ctx, 8, f.ports), null, 'enough to cook is carried: the food step cooks it')
})

test('no chest holds food: the food step hunts as before', async () => {
  const f = fixture({ chests: [['104,65,104', large([['oak_log', 12]])]] })
  assert.equal(await takeFoodStock(f.ctx, 6, f.ports), null)
  assert.deepEqual(f.calls, [])
  // Apples and the like, with no meat stored, are taken to be eaten as they are (live 2026-12-11 19:14-19:18 JST,
  // health 5.18 and nothing in the bag, five apples and a carrot at home).
  const snacks = fixture({ chests: [['104,65,104', large([['oak_log', 12], ['apple', 5], ['carrot', 1]])]] })
  assert.notEqual(await takeFoodStock(snacks.ctx, 6, snacks.ports), null)
  assert.deepEqual(snacks.calls, [['bank', 104, 'apple', 5, true]])
  const nether = fixture({ chests: [['104,65,104', large([['beef', 12]])]] })
  nether.ctx.runtime.raw = () => ({ dimension: 'nether' })
  assert.equal(await takeFoodStock(nether.ctx, 6, nether.ports), null)
})

test('from afar the way home is walked, and from inside the mine the mine is left first', async () => {
  const far = fixture({ feet: { x: 300.5, y: 70, z: 100.5 }, chests: [['104,65,104', large([['beef', 12]])]] })
  const out = await takeFoodStock(far.ctx, 6, far.ports)
  assert.match(out.reason, /raw_food を記録済みのチェスト \(104, 65, 104\) へ取りに向かっています/)
  assert.deepEqual(far.calls, [['walk', 104]])
  const mine = fixture({ feet: { x: 120.5, y: 12, z: 120.5 }, chests: [['104,65,104', large([['beef', 12]])]] })
  let left = 0
  const leaving = { done: false, reason: '採掘場から地上へ戻ります。' }
  assert.equal(await takeFoodStock(mine.ctx, 6, { ...mine.ports, inMine: true, leaveMine: async () => { left++; return leaving } }), leaving)
  assert.deepEqual(mine.calls, [], 'no walk home through the rock')
  assert.notEqual(await takeFoodStock(mine.ctx, 6, { ...mine.ports, inMine: true, leaveMine: async () => { left++; return null } }), null)
  assert.equal(left, 2)
  assert.deepEqual(mine.calls, [['walk', 104]])
  const none = fixture({ feet: { x: 120.5, y: 12, z: 120.5 }, chests: [] })
  assert.equal(await takeFoodStock(none.ctx, 6, { ...none.ports, inMine: true, leaveMine: async () => { throw new Error('not left for nothing') } }), null)
})

test('the cook\'s fuel is the coal a recorded chest holds, before a tree is looked for', () => {
  const f = fixture({ chests: [['104,65,104', large([['coal', 7]])]] })
  assert.deepEqual(stockedFuel(f.ctx), { name: 'coal', count: 4 }, 'one visit brings the coal of a kit\'s food, not one piece a batch')
  assert.deepEqual(fuelWanted([{ name: 'minecraft:beef', count: 6 }], 3, f.ctx), { name: 'coal', count: 4 })
  const two = fixture({ chests: [['104,65,104', large([['coal', 2]])]] })
  assert.deepEqual(stockedFuel(two.ctx), { name: 'coal', count: 2 }, 'no more than the chest holds')
  assert.equal(fuelWanted([{ name: 'minecraft:beef', count: 6 }, { name: 'minecraft:charcoal', count: 1 }], 3, f.ctx), null, 'fuel in the bag is used as before')
  const none = fixture({ chests: [['104,65,104', large([['oak_log', 7]])]] })
  assert.equal(stockedFuel(none.ctx), null)
  assert.equal(fuelWanted([{ name: 'minecraft:beef', count: 6 }], 3, none.ctx).name, 'coal', 'no tree in the received terrain and no mine: coal as before')
})

// Through the supplies themselves: the food ask reaches the chest before any hunt is planned.
test('the supplies\' food ask goes to the recorded chest that holds raw meat', async () => {
  const { createDragonSupplies } = require('../src/modes/dragon-supplies')
  const raw = { profile: 'p', realm: { id: 'current' }, dimension: 'overworld', phase: 'spawned', health: 20, connectionId: 'c', startedAt: 'now', runtimeEntityId: '1', lifecycle: { deathId: 0 } }
  const inventory = { known: true, items: [{ slot: 0, name: 'minecraft:stone_sword', count: 1 }] }
  const logs = [], asked = []
  const ctx = {
    operations: { foraging: { preview: () => { throw new Error('the hunt is not planned while a chest holds food') } } },
    getFeet: () => ({ x: 103.5, y: 64, z: 103.5 }), getBlock: () => null, cancelled: () => false, log: line => logs.push(line),
    shared: { playerHouse: { origin }, playerChestMemory: { seen: new Map([['104,65,104', large([['beef', 3], ['porkchop', 3], ['coal', 7]])]]) } },
    runtime: { raw: () => raw, inventory: () => inventory }, minePorts: {},
    judge: { need: name => { asked.push(name); return () => {} } },
    memory: { early: {} }
  }
  const out = await createDragonSupplies(ctx).acquire('food', 6)
  assert.equal(out.done, false)
  assert.deepEqual(asked, ['food'])
  assert.ok(logs.some(line => /raw_food は記録済みのチェスト \(104, 65, 104\) に 6 個あるため、作る前にそこから取り出します/.test(line)), logs.join('\n'))
})
