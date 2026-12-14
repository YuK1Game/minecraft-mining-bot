'use strict'

// Synthetic field kitchen and distant stock. Exercise the food, supply, station
// and chest decisions together, with simulated inventory and cooking receipts.
const test = require('node:test')
const assert = require('node:assert/strict')
const { createDragonSupplies } = require('../src/modes/dragon-supplies')
const { ID } = require('../src/modes/house/waterguard-blueprint')
const feet = { x: 1745.5, y: 80, z: 1226.5 }
const origin = { x: 222, y: 94, z: 242, rotation: 0, blueprint: ID }
const stack = (name, count, slot = 0) => ({ name: 'minecraft:' + name, count, slot, known: true })
const stock = name => Array.from({ length: 54 }, (_, slot) => slot ? { slot, count: 0, known: true } : stack(name, 1))
const tableKey = '1747,80,1226', chestKey = '1745,80,1228'
const solid = name => ({ known: true, name: 'minecraft:' + name, boundingBox: 'block', extra: [] })

function scene ({ held = {}, table, chest, preview = true, refuse = false } = {}) {
  let now = 1e9, opened, window
  const lines = [], calls = [], travel = [], asked = [], world = new Map()
  const items = Object.entries({ salmon: 3, cobblestone: 8, ...held }).map(([name, count], slot) => stack(name, count, slot))
  const seen = new Map([['232,95,249', stock('furnace')], ['231,95,249', stock('crafting_table')]])
  if (table) world.set(tableKey, { ...solid('crafting_table'), ...table })
  if (chest) { world.set(chestKey, solid('chest')); seen.set(chestKey, stock(chest)) }
  const give = (name, count) => items.push({ name, count, slot: items.length })
  const use = (item, count) => { assert.ok(item?.count >= count); item.count -= count }
  const slots = [0, 1, 2].map(slot => ({ slot, count: 0, known: true }))
  const bin = chest && stock(chest)
  const ctx = {
    runtime: { raw: () => ({ dimension: 'overworld', health: 17 }), inventory: () => ({ known: true, items }) },
    shared: { playerHouse: { origin, done: true }, playerChestMemory: { seen } }, memory: { early: {} },
    getFeet: () => feet, getBlock: (x, y, z) => world.get([x, y, z].join(',')) ??
      (y < 80 ? solid('stone') : { known: true, name: 'minecraft:air', boundingBox: 'empty', extra: [] }),
    now: () => now, sleep: async ms => { now += ms }, cancelled: () => false,
    travelTo: async ({ destination }) => { travel.push(destination) }, log: line => lines.push(line),
    judge: { need: name => { asked.push(name); return () => {} } },
    hands: { walk: async () => false, approach: async () => false },
    operations: {
      foraging: { preview: () => ({ ready: false }) }, quarry: { travelStatus: () => ({ busy: false }) },
      food: { snapshot: () => ({ hunger: 14 }) },
      crafting: {
        openInventory: async () => {}, closeContainer () {},
        preview: name => name === 'minecraft:furnace' ? { ready: false, needsCraftingTable: preview } : { ready: preview },
        craft: async name => {
          calls.push(name)
          if (refuse) return
          const plank = name.endsWith('_planks')
          const suffix = plank ? '_log' : name === 'minecraft:crafting_table' ? '_planks' : ':cobblestone'
          let need = plank ? 1 : suffix === '_planks' ? 4 : 8
          for (const i of items.filter(i => i.count && i.name.endsWith(suffix))) {
            const used = Math.min(need, i.count)
            use(i, used); need -= used
          }
          assert.equal(need, 0)
          give(name, plank ? 4 : 1)
        }
      },
      interactions: {
        openCraftingTable: async () => {}, previewOpenChest: () => ({ ready: true }),
        placeBlock: async ({ position: { x, y, z }, slot }) => {
          use(items[slot], 1)
          world.set([x, y, z].join(','), solid(items[slot].name.slice(10)))
        },
        openFurnace: async at => { opened = at }
      },
      chest: {
        open: async position => { window = { id: 1, position, slotCount: 54 } },
        close: () => { window = null }, snapshot: () => ({ window, contentsKnown: true, slots: bin }),
        withdrawItem: async ({ chestSlot, count, expectedName }) => {
          use(bin[chestSlot], count); give(expectedName, count); calls.push('take:' + expectedName)
        }
      },
      furnace: {
        snapshot: () => ({ window: { coordinates: opened }, contentsKnown: true, busy: false, slots, progress: { burnTicksRemaining: 0 } }),
        putInput: async (slot, count) => { use(items[slot], count); slots[0] = { slot: 0, name: items[slot].name, count } },
        putFuel: async (slot, count) => { use(items[slot], count); slots[1] = { slot: 1, name: items[slot].name, count } },
        waitOutput: async (name, count) => { slots[2] = { slot: 2, name, count }; slots[0].count = 0 },
        takeOutput: async ({ count, expectedName }) => { give(expectedName, count); slots[2].count = 0 }
      }
    }
  }
  ctx.supplies = createDragonSupplies(ctx)
  return { ctx, lines, travel, asked, calls, items, world, bin, run: () => ctx.supplies.acquire('food', 6) }
}

async function cooked (s) {
  for (let n = 0; n < 5; n++) {
    const out = await s.run()
    assert.deepEqual(s.travel, [], s.lines.join(' / '))
    if (out.result?.code === 'FOOD_COOKED') {
      assert.ok(s.items.some(i => i.name === 'minecraft:cooked_salmon' && i.count > 0))
      return
    }
    if (s.asked.at(-1) === 'planks' && !out.result) assert.match(out.reason, /^planks の所持数/)
    else assert.equal(out.result?.code, 'COOK_STATION')
  }
  assert.fail('no cooking receipt: ' + s.calls)
}

async function home (s) {
  assert.equal((await s.run()).result?.code, 'COOK_STATION')
  assert.deepEqual(s.asked.slice(-2), ['food', 'furnace'])
  assert.match(s.lines.join(' '), /furnace は記録済みのチェスト \(232, 95, 249\) に 1 個.*不足 1/)
  assert.deepEqual(s.travel, [{ x: 240.5, y: 95, z: 256.5 }])
}

test('a placed table in reach with eight stones and fuel cooks the catch without a remote furnace trip', async () => {
  const s = scene({ table: {}, held: { coal: 1 } })
  await cooked(s)
  assert.deepEqual(s.calls, ['minecraft:furnace'])
  assert.equal(s.ctx.shared.dragonStoredTried?.['232,95,249:furnace'], undefined)
})

test('the table inside the same field cook is not fetched from home; recheck after each received craft', async () => {
  for (const held of [{ coal: 1, oak_planks: 4 }, { charcoal: 1, oak_log: 1 }, { oak_planks: 5 }, { oak_log: 2 }, { oak_log: 1, oak_planks: 1 }]) {
    const s = scene({ held })
    await cooked(s)
    assert.equal(s.calls.filter(name => name === 'minecraft:crafting_table').length, 1)
  }
})

test('only the extra wood burns; if the table would cost the last fuel, the known furnace remains available', async () => {
  for (const held of [{ oak_planks: 4 }, { oak_log: 1 }, { coal: 1, oak_planks: 3 }]) {
    const s = scene({ held })
    if (held.oak_log) await s.run() // the fuel step first turns a single log into four planks
    await home(s)
    assert.deepEqual(s.calls, held.oak_log ? ['minecraft:oak_planks'] : [])
  }
  await cooked(scene({ table: {}, held: { oak_planks: 1 } }))
})

test('a table or furnace in an accessible nearby chest is still verified and taken first', async () => {
  for (const chest of ['crafting_table', 'furnace']) {
    const s = scene({ held: { coal: 1 }, chest })
    await cooked(s)
    assert.equal(s.calls[0], 'take:minecraft:' + chest)
  }
  const stale = scene({ held: { coal: 1 }, chest: 'crafting_table' })
  stale.bin[0].count = 0
  await stale.run()
  assert.deepEqual(stale.calls, [])
  await home(stale)
})

test('missing materials, unreceived, spent, obscured or flooded table, no room or no recipe: keep the fallback', async () => {
  const make = extra => scene({ held: { coal: 1 }, table: {}, ...extra })
  await home(make({ held: { coal: 1, cobblestone: 7 } }))
  for (const table of [null, { known: false }, { extra: [{ name: 'minecraft:water' }] }]) await home(make({ table }))
  const spent = make()
  spent.ctx.goal = { spent: ({ stage }) => stage === 'station' }
  await home(spent)
  for (const block of [{ known: false }, solid('stone')]) {
    const blocked = make()
    for (const y of [80, 81]) blocked.world.set('1746,' + y + ',1226', block)
    await home(blocked)
  }
  const reserved = make()
  reserved.ctx.stationKeepOut = () => true
  await home(reserved)
  await home(make({ preview: false }))
})

test('no success on a missing inventory receipt; re-evaluate when the local option disappears', async () => {
  const s = scene({ table: {}, held: { coal: 1 }, refuse: true })
  assert.equal((await s.run()).result?.code, 'COOK_STATION')
  assert.deepEqual(s.calls, ['minecraft:furnace'])
  assert.deepEqual(s.travel, [])
  s.world.delete(tableKey)
  await home(s)
})

test('normal requests, cancellation and uncertain inventory do not use the new preference', async () => {
  const s = scene({ table: {}, held: { coal: 1 } })
  await s.ctx.supplies.acquire('furnace', 1)
  assert.equal(s.travel.length, 1)
  for (const stop of [ctx => { ctx.shared.inventoryUncertain = true }, ctx => { ctx.cancelled = () => true }]) {
    const paused = scene({ table: {}, held: { coal: 1 } })
    stop(paused.ctx)
    paused.ctx.supplies = createDragonSupplies(paused.ctx)
    await paused.run()
    assert.deepEqual(paused.travel, [])
    assert.deepEqual(paused.calls, [])
  }
})

test('an unconfirmed craft never suppresses the existing three-minute kitchen limit', async () => {
  const s = scene({ table: {}, held: { coal: 1 }, refuse: true })
  for (let step = 0; step < 7; step++) {
    assert.equal((await s.run()).result?.code, 'COOK_STATION')
    await s.ctx.sleep(30000)
  }
  assert.equal((await s.run()).result?.code, 'COOK_NOTHING')
  assert.equal(require('../src/modes/field-kitchen').open(s.ctx.shared, s.ctx.now()), false)
  assert.equal(s.items[0].count, 3)
  assert.equal(s.items.find(i => i.name === 'minecraft:coal').count, 1)
})

test('the same kit avoids a new trip for a stored workstation in a mine, without dropping the last resort', async () => {
  for (const [type, planks] of [['furnace', 4], ['crafting_table', 4], ['furnace', 0]]) {
    const s = scene({ held: { coal: 1, oak_planks: planks } }), { ctx } = s
    const approach = { x: 178, y: 88, z: 279 }, pos = { x: 178, y: 32, z: 281 }
    ctx.memory.early.mine = { sites: [{ shaft: {}, storage: { pairs: { p: true } },
      plan: { id: 'old', shaft: { approach }, storage: [{ layer: 'upper', pairs: [{ id: 'p', positions: [pos] }] }] } }] }
    ctx.shared.playerChestMemory.seen.set('178,32,281', stock(type))
    ctx.cancelled = () => !!ctx.shared.mineFetch
    ctx.minePorts = { storage: { withdraw: () => assert.fail('dispatch check only') } }
    ctx.supplies = createDragonSupplies(ctx)
    if (planks) {
      await cooked(s)
      assert.equal(ctx.shared.mineFetch, undefined)
    } else {
      await s.run()
      assert.equal(ctx.shared.mineFetch?.name, 'furnace')
      assert.equal(ctx.shared.mineFetch?.target, 1)
    }
  }
})
