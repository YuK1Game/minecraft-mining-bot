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

const GEAR = ['iron_helmet', 'iron_chestplate', 'iron_leggings', 'iron_boots', 'iron_sword', 'shield']
// The armour and the sword come before the food in the home kit: both fixtures already hold them, in the chest and in hand.
const stocked = () => Object.fromEntries(GEAR.map((name, i) => [i + 1, slot(i + 1, 'minecraft:' + name, 1)]))
const carried = () => GEAR.map((name, i) => ({ slot: i + 2, name: 'minecraft:' + name, count: 1 }))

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
