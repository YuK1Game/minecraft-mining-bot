'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { createDragonStronghold } = require('../src/modes/dragon-stronghold')
const { onRoad } = require('../src/modes/stronghold/road-meal')

function camp () {
  const raw = { profile: 'test', realm: { id: 'r' }, dimension: 'overworld', phase: 'spawned', health: 20,
    connectionId: 'c', startedAt: 'start', lifecycle: { deathId: 4 }, runtimeEntityId: '21' }
  const memory = { stage: 'stronghold', stronghold: { departed: true, kitReady: true, triangulated: true, destination: { x: 1234, z: 500 } } }
  const items = ['ender_eye', 'cooked_cod', 'fishing_rod', 'furnace', 'coal'].map((name, slot) =>
    ({ slot, name: 'minecraft:' + name, count: [13, 11, 1, 1, 1][slot] }))
  const feet = { x: 1200.5, y: 64, z: 500.5 }, calls = []
  const ctx = {
    shared: { dragonSurfaceTrip: true, playerHouse: { origin: { x: 50, y: 63, z: 0 } } }, memory,
    getFeet: () => feet, where: () => ({ ...feet, y: feet.y + 1.62 }), cancelled: () => false,
    getBlock: (x, y, z) => ({ known: true, name: y < 64 ? 'minecraft:stone' : 'minecraft:air', boundingBox: y < 64 ? 'block' : 'empty' }),
    runtime: { inventory: () => ({ known: true, items }), raw: () => raw, mineState: () => raw, hostiles: () => [] },
    operations: { quarry: { travelStatus: () => ({ busy: false }) }, foraging: { preview: () => ({ ready: true }) } },
    hands: {}, travelTo: async ({ destination }) => { calls.push(destination) },
    supplies: { acquire: async (name, amount) => {
      assert.equal(onRoad(ctx, amount), true)
      calls.push([name, amount])
      return { done: false, reason: 'preparing' }
    } }
  }
  const bot = createDragonStronghold(ctx)
  return { ctx, raw, items, feet, calls, step: () => bot.step(memory) }
}

test('low field rations are topped up on the last surface approach using the local kitchen, never credited by request', async () => {
  const f = camp()
  await f.step()
  assert.deepEqual(f.calls, [['food', 16]])
  assert.equal(f.items[1].count, 11)
  f.items[1].count = 16
  await f.step()
  assert.deepEqual(f.calls[1], f.ctx.memory.stronghold.destination)
})

test('the last field kitchen allows for meals promised to a survival outpost only when death costs the kit', async () => {
  const f = camp()
  f.ctx.shared.expeditionStarterOnly = true
  f.items[1].count = 17
  await f.step()
  assert.deepEqual(f.calls, [['food', 28]])
  assert.equal(onRoad(f.ctx, 28), false, 'release the camp order after the step')
  f.items[1].count = 28
  await f.step()
  assert.deepEqual(f.calls[1], f.ctx.memory.stronghold.destination)
  const keep = camp()
  keep.ctx.shared.expeditionStarterOnly = true
  keep.raw.gameRules = { keepinventory: true }
  keep.items[1].count = 17
  await keep.step()
  assert.deepEqual(keep.calls, [keep.ctx.memory.stronghold.destination])
})

test('no optional food order at home, during a different task, or without a field kitchen or confirmed fuel', async () => {
  for (const reason of ['home', 'travel', 'threat', 'noOven', 'noFuel', 'delivery', 'repair', 'inventory']) {
    const f = camp()
    if (reason === 'home') f.ctx.shared.playerHouse.origin = { x: 1200, y: 63, z: 500 }
    if (reason === 'travel') f.feet.x -= 500
    if (reason === 'threat') f.ctx.runtime.hostiles = () => [{ position: f.feet }]
    if (reason === 'noOven') f.items[3].count = 0
    if (reason === 'noFuel') f.items[4].count = 0
    if (reason === 'delivery') f.ctx.shared.mineFetch = { name: 'coal' }
    if (reason === 'repair') f.ctx.shared.dragonSurfaceTrip = false
    if (reason === 'inventory') f.items[1].count = 21
    await f.step()
    assert.deepEqual(f.calls, [f.ctx.memory.stronghold.destination], reason)
  }
})

test('a seed candidate gets the same final field meal check without a bearing', async () => {
  const f = camp(), s = f.ctx.memory.stronghold
  s.seedGuess = s.destination
  delete s.triangulated
  delete s.destination
  await f.step()
  assert.deepEqual(f.calls, [['food', 16]])
  f.items[1].count = 16
  await f.step()
  assert.deepEqual(f.calls[1], s.seedGuess)
  assert.equal(s.portal, undefined)
})

test('a failed optional top-up is bounded and never spends the last eye, sets a portal, or completes the End kit', async () => {
  const f = camp()
  for (let i = 0; i < 18; i++) await f.step()
  assert.ok(f.calls.some(Array.isArray))
  assert.deepEqual(f.calls.at(-1), f.ctx.memory.stronghold.destination)
  assert.equal(f.items[0].count, 13)
  assert.equal(f.ctx.memory.stronghold.portal, undefined)
  assert.equal(f.ctx.memory.stronghold.prepared, undefined)
})

test('a mushroom island has no tree, wooden planks or furnace fuel in its giant mushroom stems', async () => {
  const f = camp()
  const get = f.ctx.getBlock
  f.items[4].count = 0
  f.ctx.getBlock = (x, y, z) => x === 1202 && z === 500 && y >= 64 && y < 71
    ? { known: true, name: 'minecraft:mushroom_stem', boundingBox: 'block' } : get(x, y, z)
  const { inView } = require('../src/modes/dragon-supply-gather')
  const { matches } = require('../src/modes/dragon-supply-kit')
  assert.deepEqual(inView(f.ctx, 'log'), [])
  for (const n of ['oak_log', 'crimson_stem', 'warped_stem', 'mushroom_stem', 'pumpkin_stem']) {
    assert.equal(matches('log', { name: 'minecraft:' + n, count: 1 }), !['mushroom_stem', 'pumpkin_stem'].includes(n))
  }
  await f.step()
  assert.deepEqual(f.calls, [f.ctx.memory.stronghold.destination])
})

test('on the actual supply path the local furnace must return five cooked fish to raise eleven to sixteen', async () => {
  for (const credit of [true, false]) {
    const f = camp()
    const { ctx, items, calls } = f
    let time = 100000
    ctx.now = () => time
    ctx.sleep = async ms => { time += ms }
    ctx.log = () => {}
    ctx.signal = new AbortController().signal
    ctx.operations.foraging.preview = () => ({ ready: false, code: 'NO_KNOWN_FOOD_SOURCE' })
    ctx.operations.perception = { entities: () => [] }
    items.push({ name: 'minecraft:cod', count: 5, slot: 5 })
    const read = ctx.getBlock
    ctx.getBlock = (x, y, z) => x === 1201 && y === 64 && z === 500
      ? { known: true, name: 'minecraft:furnace', boundingBox: 'block' } : read(x, y, z)
    const slots = [0, 1, 2].map(slot => ({ slot, count: 0 }))
    ctx.operations.interactions = { openFurnace: async at => calls.push([at.x, at.y, at.z]) }
    ctx.operations.crafting = { closeContainer: () => {} }
    ctx.operations.furnace = {
      snapshot: () => ({ contentsKnown: true, slots }),
      putInput: async (slot, count) => { items[slot].count -= count; Object.assign(slots[0], { name: items[slot].name, count }) },
      putFuel: async (slot, count) => { items[slot].count -= count; slots[1].count = count },
      waitOutput: async (name, count) => {
        if (slots[0].count !== count || slots[1].count !== 1) throw Error('missing stock')
        slots[0].count = 0
        Object.assign(slots[2], { name, count })
      },
      takeOutput: async ({ count }) => { slots[2].count = 0; if (credit) items[1].count += count }
    }
    ctx.supplies = require('../src/modes/dragon-supplies').createDragonSupplies(ctx)
    const outcome = await f.step()
    assert.deepEqual(calls, [[1201, 64, 500]])
    assert.equal(items[1].count, credit ? 16 : 11)
    assert.equal(outcome.result?.code === 'FOOD_COOKED', credit)
    assert.equal(onRoad(ctx, 16), false, 'the temporary camp request is released')
  }
})
