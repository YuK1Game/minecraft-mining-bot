'use strict'
// Room in the reserve chest (src/modes/dragon-reserve-room.js): a deposit into a
// full chest moves nothing, so one stack of rubble comes out first.
const test = require('node:test')
const assert = require('node:assert/strict')
const { reserveRoom } = require('../src/modes/dragon-reserve-room')
const { createDragonSupplies } = require('../src/modes/dragon-supplies')

const position = { x: 3, y: 67, z: 3 }
const slot = (index, name = null, count = 0) => ({ slot: index, known: true, name, count })
const fullOf = (name, special = {}) => Array.from({ length: 54 }, (_, index) => special[index] ?? slot(index, name, 64))

test('an empty slot or a stack with space is room; otherwise the smallest stack of rubble is named', () => {
  const beef = [{ name: 'minecraft:cooked_beef', count: 32 }], pick = [{ name: 'minecraft:iron_pickaxe', count: 1 }]
  assert.equal(reserveRoom(fullOf('minecraft:cobblestone', { 7: slot(7) }), pick).fits, true)
  assert.equal(reserveRoom(fullOf('minecraft:cobblestone', { 7: slot(7, 'minecraft:cooked_beef', 40) }), beef).fits, true)
  // A tool does not stack onto another tool.
  const tools = reserveRoom(fullOf('minecraft:cobblestone', { 7: slot(7, 'minecraft:iron_pickaxe', 1), 9: slot(9, 'minecraft:diorite', 12) }), pick)
  assert.deepEqual(tools, { fits: false, evict: { slot: 9, name: 'minecraft:diorite', count: 12 } })
  // Valuables and the kit stay in the chest; an unknown slot is neither room nor rubble.
  const kept = reserveRoom(fullOf('minecraft:diamond', { 0: slot(0, 'minecraft:iron_sword', 1), 1: { slot: 1, known: false } }), pick)
  assert.deepEqual(kept, { fits: false, evict: null })
  assert.deepEqual(reserveRoom(null, pick), { fits: false, evict: null })
})

// The real reserve and the real chest ports over a chest whose slots follow the transfers.
function fixture (chest, items, ports = {}) {
  const window = { id: 5, epoch: 1, scope: 'ABC', position, slotCount: 54 }
  const calls = []
  const held = name => items.find(item => item.name === name)
  const operations = {
    crafting: { closeContainer () {} },
    chest: {
      snapshot: () => ({ window, slots: chest, contentsKnown: true }),
      open: async () => ({ windowId: 5 }),
      depositItem: async ({ sourceSlot, count, expectedName }) => {
        const target = chest.find(entry => !entry.name && !entry.count)
        if (!target) throw Object.assign(new Error('full'), { code: 'CONTAINER_FULL' })
        calls.push(`deposit ${expectedName} ${count}`)
        const source = items.find(item => item.slot === sourceSlot)
        source.count -= count
        Object.assign(target, { name: expectedName, count })
        return { serverConfirmed: true, inventoryConfirmed: true, containerConfirmed: true, count }
      },
      withdrawItem: async ({ chestSlot, count, expectedName }) => {
        calls.push(`withdraw ${expectedName} ${count}`)
        const source = chest.find(entry => entry.slot === chestSlot)
        Object.assign(source, { name: null, count: 0 })
        const stack = held(expectedName)
        if (stack) stack.count += count; else items.push({ slot: items.length, name: expectedName, count })
        return { serverConfirmed: true, inventoryConfirmed: true, containerConfirmed: true, count }
      }
    }
  }
  const ctx = { operations, getFeet: () => position, shared: {}, getBlock: () => null, cancelled: () => false,
    runtime: { inventory: () => ({ known: true, items: items.filter(item => item.count > 0) }), armor: () => null, host: () => ({}) }, ...ports }
  return { api: createDragonSupplies(ctx), calls, ctx }
}

test('a full home chest makes room for pearls before a second trip and respects the stack limit', async () => {
  const name = 'minecraft:ender_pearl'
  const chest = fullOf('minecraft:cobblestone', { 1: slot(1, name, 16), 3: slot(3, 'minecraft:dirt', 3) })
  const { api, calls } = fixture(chest, [slot(0, name, 7)])
  assert.equal(reserveRoom(chest, [{ name, count: 7 }]).fits, false)
  await api.store(position, 'ender_pearl', 23)
  await api.store(position, 'ender_pearl', 23)
  assert.deepEqual(calls, ['withdraw minecraft:dirt 3', 'deposit minecraft:ender_pearl 7'])
  assert.equal(reserveRoom(chest, [{ name, count: 7 }]).fits, true)
})

const GEAR = ['iron_helmet', 'iron_chestplate', 'iron_leggings', 'iron_boots', 'iron_sword', 'shield']
// The armour and the sword come before the food in the home kit: both fixtures already hold them, in the chest and in hand.
const stocked = () => Object.fromEntries(GEAR.map((name, i) => [i + 1, slot(i + 1, 'minecraft:' + name, 1)]))
const carried = () => GEAR.map((name, i) => ({ slot: i + 2, name: 'minecraft:' + name, count: 1 }))

function outpost (amounts) {
  const chest = Array.from({ length: 54 }, (_, i) => slot(i))
  const items = []
  const gear = [...GEAR, 'diamond_pickaxe', 'bow', 'water_bucket']
  for (const name of [...gear, 'shield', 'diamond_sword', 'diamond_pickaxe', 'bow', 'water_bucket']) {
    items.push(slot(items.length, 'minecraft:' + name, 1))
  }
  for (const [name, n] of Object.entries(amounts)) {
    for (let q = n; q > 0; q -= 64) items.push(slot(items.length, 'minecraft:' + name, Math.min(64, q)))
  }
  const f = fixture(chest, items)
  f.ctx.shared.expeditionStarterOnly = true
  f.ctx.memory = { stage: 'stronghold', stronghold: { departed: true, kitReady: true, bed: { ...position, z: 6 },
    outpostChest: position, portal: { ...position, y: 60 }, spawnAt: 1 }, early: {} }
  f.ctx.runtime.raw = () => ({ dimension: 'overworld', health: 20 })
  f.ctx.runtime.armor = () => ({ known: true, worn: [] })
  const transfer = async mode => {
    let result
    for (let i = 0; i < 25; i++) {
      result = await f.api.reserve(position, { mode, kit: 'end' })
      if (result.done || result.missing) break
    }
    return result
  }
  return { ...f, items, chest, gear, transfer }
}

test('the End outpost splits the actual departure allowance, retaining combat supplies and a complete equipment set for recovery', async () => {
  const { count } = require('../src/modes/dragon-supply-kit')
  const f = outpost({ arrow: 96, cobblestone: 128, cooked_beef: 32 })
  const answer = await f.transfer('stock')
  assert.ok(answer.done, JSON.stringify(answer))
  for (const [name, wanted, left] of [['arrow', 32, 64], ['cobblestone', 64, 64], ['food', 16, 16]]) {
    assert.equal(count(name, f.chest), wanted)
    assert.equal(count(name, f.items), left)
  }
  assert.ok(f.gear.every(name => count(name, f.chest) === 1))
  assert.ok(['diamond_sword', 'diamond_pickaxe', 'water_bucket', 'bow', 'shield'].every(name => count(name, f.items) === 1))
  f.ctx.memory.stage = 'end'
  f.ctx.memory.stronghold.reserve = true
  f.items.length = 0
  const recovered = await f.transfer('recover')
  assert.ok(recovered.done, JSON.stringify(recovered))
  assert.equal(count('arrow', f.items), 32)
  assert.ok(f.gear.every(name => count(name, f.items) === 1))
})

test('the outpost keeps full supplies at full stock and never accepts missing gear or empty combat supplies', async () => {
  const { count } = require('../src/modes/dragon-supply-kit')
  const f = outpost({ arrow: 192, cobblestone: 256, cooked_beef: 64 })
  assert.ok((await f.transfer('stock')).done)
  for (const [name, amount] of [['arrow', 64], ['cobblestone', 128], ['food', 32]]) {
    assert.equal(count(name, f.chest), amount)
  }
  const short = outpost({ arrow: 20, cobblestone: 120, cooked_beef: 32 })
  const missing = await short.transfer('stock')
  assert.equal(missing.missing?.name, 'arrow')
  assert.equal(count('arrow', short.items), 20)
  const noBow = outpost({ arrow: 120, cobblestone: 120, cooked_beef: 32 })
  noBow.items.find(i => i.name === 'minecraft:bow').count = 0
  assert.equal((await noBow.transfer('stock')).missing?.name, 'bow')
})

test('supplies used on the road leave the combat minimum intact and never change the reserve of a different chest', async () => {
  const { count } = require('../src/modes/dragon-supply-kit')
  const f = outpost({ arrow: 89, cobblestone: 116, cooked_beef: 28 })
  assert.ok((await f.transfer('stock')).done)
  assert.equal(count('arrow', f.items), 64)
  assert.equal(count('arrow', f.chest), 25)
  assert.equal(count('food', f.items), 16)
  assert.equal(count('cobblestone', f.items), 64)
  const other = outpost({ arrow: 96, cobblestone: 128, cooked_beef: 32 })
  other.ctx.memory.stronghold.outpostChest = { ...position, x: position.x + 5 }
  assert.equal((await other.transfer('stock')).missing?.name, 'arrow')
  const noSupplies = outpost({})
  noSupplies.items.length = 0
  noSupplies.ctx.memory.stage = 'end'
  assert.equal((await noSupplies.transfer('recover')).done, false)
})

test('the compact departure kit cannot spend its outpost share on a stale top-up allowance', async () => {
  const { count } = require('../src/modes/dragon-supply-kit')
  const prepare = async (stock, passed) => {
    const f = outpost({ arrow: 96, cobblestone: 128, cooked_beef: 32, ...stock })
    f.ctx.memory.stronghold = {}
    f.ctx.operations.perception = { entities: () => [] }
    f.ctx.runtime.armor = () => ({ known: true, worn: ['helmet', 'chestplate', 'leggings', 'boots']
      .map(piece => ({ name: 'minecraft:diamond_' + piece, count: 1 })) })
    const asked = []
    // The next operation receives an uncertain inventory. Stop at the
    // order boundary without inventing any of its missing items.
    f.ctx.judge = { need (name, have, target) { asked.push([name, have, target]); f.ctx.shared.inventoryUncertain = true } }
    f.ctx.shared.dragonKitPassed = {}
    f.ctx.shared.netherTopUp = {}
    for (const key of ['arrow', 'food', 'cobblestone']) {
      const pass = 'reserve-end-compact:' + key
      if (passed) f.ctx.shared.dragonKitPassed[pass] = true
      else f.ctx.shared.netherTopUp[pass] = { seen: 1, skipUntil: Number.MAX_SAFE_INTEGER }
    }
    const result = await f.api.prepare('reserve-end-compact')
    return { result, asked, items: f.items }
  }
  for (const passed of [true, false]) {
    for (const [item, name, amount, goal] of [['arrow', 'arrow', 87, 96], ['cooked_beef', 'food', 27, 32], ['cobblestone', 'cobblestone', 111, 128]]) {
      const f = await prepare({ [item]: amount }, passed)
      assert.equal(f.result.done, false, name)
      assert.deepEqual(f.asked, [[name, amount, goal]])
      assert.equal(count(name, f.items), amount)
    }
    const sufficient = await prepare({ arrow: 88, cooked_beef: 28, cobblestone: 112 }, passed)
    assert.equal(sufficient.result.done, true, JSON.stringify(sufficient.asked))
  }
})

test('before a large stone refill, order the remaining outpost iron and the second bucket together', async () => {
  for (const [bucket, ingots, first, goal] of [[0, 0, 'iron_ingot', 14], [1, 0, 'iron_ingot', 11], [0, 14, 'cobblestone', 128]]) {
    const f = outpost({ cooked_beef: 20, arrow: 80, cobblestone: 20, bucket, iron_ingot: ingots })
    f.ctx.memory.stronghold = {}
    f.ctx.memory.nether = { finished: true }
    f.ctx.runtime.armor = () => ({ known: true, worn: ['helmet','chestplate','leggings','boots'].map(p => ({ name: 'minecraft:diamond_' + p })) })
    for (const name of ['iron_chestplate', 'iron_sword', 'shield', 'water_bucket']) {
      f.items.find(item => item.name === 'minecraft:' + name).count = 0
    }
    const asked = []
    f.ctx.judge = { need (name, have, target) { asked.push([name, target]); f.ctx.shared.inventoryUncertain = true } }
    const result = await f.api.prepare('end')
    assert.equal(result.done, false)
    assert.deepEqual(asked, [[first, goal]])
  }
})

test('the compact outpost order uses a spare at home before committing the iron order', async () => {
  const chest = Array.from({ length: 54 }, (_, i) => slot(i))
  chest[12] = slot(12, 'minecraft:iron_chestplate', 1)
  const items = [slot(0, 'minecraft:cooked_beef', 20), slot(1, 'minecraft:iron_helmet', 1), slot(2, 'minecraft:iron_leggings', 1)]
  const f = fixture(chest, items)
  f.ctx.shared = { expeditionStarterOnly: true, playerHouse: { origin: { x: 0, y: 66, z: 0 } },
    playerChestMemory: { seen: new Map([['3,67,3', chest]]) } }
  f.ctx.memory = { stage: 'stronghold', stronghold: {}, early: {} }
  f.ctx.runtime.raw = () => ({ dimension: 'overworld', health: 20 })
  f.ctx.runtime.armor = () => ({ known: true, worn: ['helmet', 'chestplate', 'leggings', 'boots']
    .map(armour => ({ name: 'minecraft:diamond_' + armour, count: 1 })) })
  const iron = () => new Map(require('../src/modes/dragon-supply-kit').compactReserveKit(items)).get('iron_ingot')
  assert.equal(iron(), 15)
  const answer = await f.api.prepare('reserve-end-compact')
  assert.ok(!answer.done)
  assert.deepEqual(f.calls, ['withdraw minecraft:iron_chestplate 1'])
  assert.equal(iron(), 7)
})

test('a new Nether outfit uses the gold boots it will need, after the sword and shield, without duplicating iron boots', async () => {
  const chest = Array.from({ length: 54 }, (_, i) => slot(i))
  const items = ['iron_helmet', 'iron_chestplate', 'iron_leggings', 'iron_pickaxe', 'bucket'].map((name, i) => slot(i, 'minecraft:' + name, 1))
  items.push(slot(5, 'minecraft:cooked_beef', 12))
  const f = fixture(chest, items)
  f.ctx.shared.expeditionStarterOnly = true
  f.ctx.memory = { stage: 'nether', early: { reserveReady: true }, nether: { roundTrip: true, pearlGoal: 14 },
    recovery: { rearm: true, lootChecked: true, gather: { name: 'iron_sword', count: 1 } } }
  f.ctx.runtime.raw = () => ({ dimension: 'overworld' })
  f.ctx.runtime.armor = () => ({ known: true, worn: [] })
  const step = () => f.api.reserve(position, { mode: 'recover', kit: 'home' })
  assert.equal((await step()).missing.name, 'iron_sword')
  const { home, refitIronCost } = require('../src/modes/dragon-supply-kit')
  const kit = () => require('../src/modes/dragon-reserve-room').returnKit(f.ctx, home, chest, items, [])
  assert.equal(refitIronCost(items, [], kit()), 3, 'only the sword and shield remain')
  f.ctx.memory.recovery.repeated = true
  assert.equal(kit(), home, 'a second loss preserves the reserve contract')
  delete f.ctx.memory.recovery.repeated
  f.ctx.memory.early.reserveReady = false
  assert.equal(kit(), home, 'an incomplete reserve never changes the stocking list')
  f.ctx.memory.early.reserveReady = true
  f.ctx.runtime.armor = () => ({ known: false })
  assert.equal(kit(), home, 'unreceived boots cannot be treated as missing')
  f.ctx.runtime.armor = () => ({ known: true, worn: [] })
  items.push(slot(6, 'minecraft:iron_sword', 1))
  assert.equal((await step()).missing.name, 'shield')
  items.push(slot(7, 'minecraft:shield', 1))
  assert.equal((await step()).missing.name, 'golden_boots')
  chest[5] = slot(5, 'minecraft:iron_boots', 1)
  assert.equal(kit(), home)
  await step()
  assert.deepEqual(f.calls, ['withdraw minecraft:iron_boots 1'])
  assert.equal((await step()).done, true)
  items.pop()
  items.push(slot(8, 'minecraft:golden_boots', 1))
  assert.equal((await step()).done, true)
  f.ctx.memory.stage = 'early'
  assert.equal((await step()).missing.name, 'iron_boots')
})

test('a short reserve approach after sleeping can use a reachable chest face across the bed aisle', async () => {
  const chest = Array.from({ length: 54 }, (_, i) => slot(i))
  chest[0] = slot(0, 'minecraft:iron_pickaxe', 1)
  let feet = { x: position.x - 3.5, y: position.y, z: position.z + 2.6 }
  const getBlock = (x, y, z) => {
    const name = x === position.x && y === position.y && z === position.z ? 'chest'
      : y < position.y ? 'stone' : y === position.y && x === position.x - 2 && z === position.z + 1 ? 'bed' : 'air'
    return { known: true, name: 'minecraft:' + name, boundingBox: name === 'air' ? 'empty' : 'block', extra: [] }
  }
  const f = fixture(chest, [], { getBlock, getFeet: () => feet, hands: { approach: async () => false, walk: async p => { feet = p; return true } } })
  const read = () => f.api.reserve(position, { mode: 'recover', kit: 'home' })
  await read()
  assert.deepEqual(f.calls, ['withdraw minecraft:iron_pickaxe 1'])
  assert.ok(require('../src/modes/open-stand').createOpenStand({ getFeet: () => feet, getBlock }).here(position))
})

test('after a second loss, use the weapons and armour still in the home chest before gathering the missing iron', async () => {
  const chest = Array.from({ length: 54 }, (_, i) => slot(i))
  chest[2] = slot(2, 'minecraft:stone_sword', 1)
  chest[5] = slot(5, 'minecraft:iron_boots', 1)
  chest[9] = slot(9, 'minecraft:bucket', 1)
  const f = fixture(chest, [])
  const step = () => f.api.reserve(position, { mode: 'recover', kit: 'home' })
  for (let i = 0; i < 3; i++) assert.equal((await step()).done, false)
  assert.deepEqual(f.calls, ['withdraw minecraft:stone_sword 1', 'withdraw minecraft:iron_boots 1', 'withdraw minecraft:bucket 1'])
  assert.deepEqual((await step()).missing, { name: 'iron_pickaxe', count: 1 })
})

test('after spending the iron reserve, an empty slot takes spare light armour without completing the iron order', async () => {
  const chest = Array.from({ length: 54 }, (_, i) => slot(i))
  chest[2] = slot(2, 'minecraft:golden_helmet', 1)
  chest[5] = slot(5, 'minecraft:leather_leggings', 1)
  chest[6] = slot(6, 'minecraft:leather_chestplate', 1)
  const f = fixture(chest, [{ slot: 0, name: 'minecraft:diamond_chestplate', count: 1 }])
  const step = () => f.api.reserve(position, { mode: 'recover', kit: 'home' })
  await step()
  await step()
  assert.deepEqual(f.calls.sort(), ['withdraw minecraft:golden_helmet 1', 'withdraw minecraft:leather_leggings 1'])
  assert.deepEqual((await step()).missing, { name: 'iron_pickaxe', count: 1 })
})

test('an iron sword in the chest takes precedence over an emergency stone sword', async () => {
  const chest = Array.from({ length: 54 }, (_, i) => slot(i))
  chest[2] = slot(2, 'minecraft:stone_sword', 1)
  chest[3] = slot(3, 'minecraft:iron_sword', 1)
  const f = fixture(chest, [])
  await f.api.reserve(position, { mode: 'recover', kit: 'home' })
  assert.deepEqual(f.calls, ['withdraw minecraft:iron_sword 1'])
})

test('a full reserve chest: rubble comes out, then the kit goes in', async () => {
  const chest = fullOf('minecraft:cobblestone', { 0: slot(0, 'minecraft:iron_pickaxe', 1), ...stocked(), 20: slot(20, 'minecraft:andesite', 9) })
  const items = [{ slot: 0, name: 'minecraft:iron_pickaxe', count: 1 }, { slot: 1, name: 'minecraft:cooked_beef', count: 64 }, ...carried()]
  const f = fixture(chest, items)
  const first = await f.api.reserve(position, { mode: 'stock', kit: 'home' })
  assert.equal(first.done, false)
  assert.match(first.reason, /満杯のため、andesite を取り出して food の場所を空けます（9 個）/)
  assert.deepEqual(f.calls, ['withdraw minecraft:andesite 9'], 'nothing was sent into the full chest')
  const second = await f.api.reserve(position, { mode: 'stock', kit: 'home' })
  assert.equal(second.done, false)
  assert.deepEqual(f.calls, ['withdraw minecraft:andesite 9', 'deposit minecraft:cooked_beef 8'])
  assert.equal(chest[20].name, 'minecraft:cooked_beef')
})

test('a full chest with nothing to take out says so and sends nothing', async () => {
  const chest = fullOf('minecraft:diamond', { 0: slot(0, 'minecraft:iron_pickaxe', 1), ...stocked() })
  const items = [{ slot: 0, name: 'minecraft:iron_pickaxe', count: 1 }, { slot: 1, name: 'minecraft:cooked_beef', count: 64 }, ...carried()]
  const f = fixture(chest, items)
  const answer = await f.api.reserve(position, { mode: 'stock', kit: 'home' })
  assert.equal(answer.done, false)
  assert.match(answer.reason, /満杯で、取り出せる石材もありません（food を入れられません）/)
  assert.deepEqual(f.calls, [])
})

test('a stocked survival outpost splits travel expenses within the existing accepted kit floors', async () => {
  const { count } = require('../src/modes/dragon-supply-kit')
  for (const [arrows, food, rock] of [[85, 27, 160], [72, 24, 96]]) {
    const f = outpost({ arrow: arrows, cooked_beef: food, cobblestone: rock })
    const stock = await f.transfer('stock')
    assert.ok(stock.done, JSON.stringify(stock))
    for (const [name, kept, stashed] of [['arrow', arrows - 24, 24], ['food', food - 12, 12], ['cobblestone', rock / 2, rock / 2]]) {
      assert.equal(count(name, f.items), kept)
      assert.equal(count(name, f.chest), stashed)
    }
    assert.ok(f.gear.every(name => count(name, f.chest) === 1))
    const s = f.ctx.memory.stronghold
    s.reserve = true
    f.ctx.shared.playerHouse = { origin: { x: 1500, y: 64, z: 0 } }
    f.ctx.operations.food = { snapshot: () => ({ hunger: 20 }) }
    f.ctx.operations.perception = { entities: () => [] }
    f.ctx.runtime.armor = () => ({ known: true, worn: ['helmet', 'chestplate', 'leggings', 'boots']
      .map(piece => ({ name: 'minecraft:diamond_' + piece, count: 1 })) })
    f.ctx.getBlock = (x, y, z) => x === s.bed.x && y === s.bed.y && z === s.bed.z ? { known: true, name: 'minecraft:bed' }
      : y === s.portal.y && Math.abs(x - s.portal.x) <= 1 && Math.abs(z - s.portal.z) <= 1 ? { known: true, name: 'minecraft:end_portal' } : { known: false }
    f.ctx.shared.dragonKitPassed = {}
    const ready = await f.api.prepare('end')
    assert.ok(ready.done, JSON.stringify(ready))
    f.ctx.memory.stage = 'end'
    f.items.length = 0
    assert.ok((await f.transfer('recover')).done)
    assert.equal(count('arrow', f.items), 24)
    assert.equal(count('food', f.items), 12)
  }
})

test('an outpost with less than the two accepted stocks must still replenish the shortage', async () => {
  for (const [name, delta] of [['arrow', { arrow: 71 }], ['food', { cooked_beef: 23 }], ['cobblestone', { cobblestone: 95 }]]) {
    const f = outpost({ arrow: 85, cooked_beef: 27, cobblestone: 160, ...delta })
    assert.equal((await f.transfer('stock')).missing?.name, name)
  }
})

test('meals eaten on the way home do not send a Nether recovery hunting again', async () => {
  const chest = Array.from({ length: 54 }, (_, i) => slot(i))
  const items = [...GEAR, 'iron_pickaxe', 'bucket'].map((name, i) => slot(i, 'minecraft:' + name, 1))
  const food = slot(20, 'minecraft:cooked_beef', 7)
  items.push(food)
  const f = fixture(chest, items)
  f.ctx.memory = { stage: 'nether', recovery: {} }
  const step = () => f.api.reserve(position, { mode: 'recover', kit: 'home' })
  assert.equal((await step()).done, true)
  food.count = 3
  assert.deepEqual((await step()).missing, { name: 'food', count: 8 })
  food.count = 7; f.ctx.memory.stage = 'early'
  assert.deepEqual((await step()).missing, { name: 'food', count: 8 })
  // Meals in the chest are still taken.
  f.ctx.memory.stage = 'nether'; Object.assign(chest[9], { name: 'minecraft:bread', count: 1 })
  await step()
  assert.deepEqual(f.calls, ['withdraw minecraft:bread 1'])
})
