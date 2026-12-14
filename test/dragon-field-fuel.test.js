'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { provisionFood } = require('../src/modes/dragon-early-food')

// 2026-12-14 22:31 JST: one field cook, then food 0/6 ← coal 0/3 and a trip to an old mine 2.7 km away.
// Neither the remaining heat nor the local supplies were logged: replay the possible states separately.
const feet = { x: 17397.5, y: 64, z: 13217.4 }
const at = { x: 17399, y: 64, z: 13217 }
const origin = { x: 15328, y: 78, z: 11505 }
const stack = (name, count, slot = 0) => ({ name: 'minecraft:' + name, count, slot })
const chest = (name, count) => Array.from({ length: 54 }, (_, slot) => slot ? { slot, count: 0 } : stack(name, count))
function scene ({ held = [], near, tree, remote = 3, neighbour, lit = false, ticks = 0, windowAt = at, busy = false, known = true, occupied = null } = {}) {
  let t = 1e9
  const seen = new Map([['15334,79,11513', chest('coal', remote)]])
  if (near) seen.set('17401,64,13216', chest(near, 1))
  const items = [stack('mutton', 6), ...held.map(([name, count], index) => stack(name, count, index + 1))]
  const slots = [0, 1, 2].map(slot => ({ slot, known: true, count: 0 }))
  if (occupied != null) slots[occupied] = { ...stack(['raw_iron', 'coal', 'iron_ingot'][occupied], 2, occupied), known: true }
  const calls = []
  const ctx = {
    shared: { playerHouse: { origin, done: true }, playerChestMemory: { seen }, fieldKitchen: { at } },
    memory: { early: {} }, cancelled: () => false, now: () => t, sleep: async ms => { t += ms },
    getFeet: () => feet, getBlock: (x, y, z) => {
      if (x === at.x && y === at.y && z === at.z) return { known: true, name: lit ? 'minecraft:lit_furnace' : 'minecraft:furnace', boundingBox: 'block' }
      if (neighbour && x === 17394 && y === 64 && z === 13217) return neighbour
      if (tree && x === 17395 && y === 64 && z === 13217) return { known: true, name: 'minecraft:oak_log', boundingBox: 'block', ...tree }
      return y < 64 ? { known: true, name: 'minecraft:stone', boundingBox: 'block' } : { known: true, name: 'minecraft:air', boundingBox: 'empty' }
    },
    runtime: { inventory: () => ({ known: true, items }), raw: () => ({ dimension: 'overworld', health: 20 }) },
    supplies: { acquire: async (name, count) => { calls.push([name, count]); return { reason: 'gather' } } },
    operations: {
      foraging: { preview: () => ({ ready: false }) }, interactions: { openFurnace: async () => { calls.push(['open']) } },
      crafting: { closeContainer () {} },
      furnace: {
        snapshot: () => ({ window: { coordinates: windowAt }, contentsKnown: known, busy, slots, progress: { burnTicksRemaining: ticks } }),
        putInput: async (slot, count) => { calls.push(['input', count]); items[slot].count -= count; slots[0] = stack('mutton', count) },
        putFuel: async (slot, count) => { calls.push(['fuel', items[slot].name, count]); items[slot].count -= count; slots[1] = stack('fuel', count, 1) },
        waitOutput: async (name, count) => { slots[2] = { slot: 2, name, count }; slots[0].count = 0 },
        takeOutput: async ({ count, expectedName }) => { calls.push(['take', count]); items.push({ name: expectedName, count, slot: items.length }); slots[2].count = 0 }
      }
    }
  }
  return { ctx, calls, items, run: () => provisionFood(ctx, 6) }
}

test('a still-lit field furnace cooks only the quantity its confirmed heat covers before leaving for coal', async () => {
  const s = scene({ lit: true, ticks: 550 })
  const out = await s.run()
  assert.deepEqual(s.calls, [['open'], ['input', 2], ['take', 2]])
  assert.equal(out.result.code, 'FOOD_COOKED')
  assert.equal(s.items[0].count, 4)
})

test('a lit block alone cannot spend raw food, take another output or suppress the last resort', async () => {
  for (const props of [{ ticks: 210 }, { ticks: null }, { busy: true }, { known: false }, { occupied: 0 }, { occupied: 1 }, { occupied: 2 }, { windowAt: { ...at, x: 17398 } }]) {
    const s = scene({ lit: true, ticks: 1600, ...props })
    await s.run()
    assert.deepEqual(s.calls.filter(a => a[0] !== 'open'), [['coal', 3]], JSON.stringify(props))
    assert.equal(s.items[0].count, 6)
    assert.equal(s.ctx.shared.fieldKitchenMiss, undefined)
  }
})

test('a short first plank stack gives a meal without asking for coal or combining split stacks', async () => {
  const s = scene({ held: [['oak_planks', 1], ['oak_planks', 9]] })
  await s.run()
  assert.deepEqual(s.calls, [['open'], ['input', 1], ['fuel', 'minecraft:oak_planks', 1], ['take', 1]])
})

test('held charcoal and the mixed-log craft keep their priority', async () => {
  const s = scene({ held: [['charcoal', 1]], tree: {} })
  await s.run()
  assert.deepEqual(s.calls, [['open'], ['input', 6], ['fuel', 'minecraft:charcoal', 1], ['take', 6]])
  const mix = scene({ held: [['oak_log', 1], ['birch_log', 1]], tree: {} })
  await mix.run()
  assert.deepEqual(mix.calls, [['planks', 4]])
})

test('a nearby chest is used before a tree; a received log is preferred to a distant coal chest', async () => {
  for (const near of ['coal', 'charcoal', 'planks', 'log']) {
    const s = scene({ near: { log: 'birch_log', planks: 'oak_planks' }[near] ?? near, tree: {} })
    await s.run()
    assert.deepEqual(s.calls, [[near, 1]], near)
  }
  const s = scene({ tree: {} })
  await s.run()
  assert.deepEqual(s.calls, [['log', 1]])
})

test('no candidate, protected, unreceived and spent trees all keep the remote fallback', async () => {
  for (const tree of [null, { protected: true }, { protectionSource: 'base' }, { known: false }, { name: 'minecraft:stripped_oak_log' }, { extra: [{ name: 'minecraft:water' }] }]) {
    const s = scene({ tree })
    await s.run()
    assert.deepEqual(s.calls, [['coal', 3]])
  }
  for (const neighbour of [{ known: false }, { known: true, name: 'minecraft:lava' }, { known: true, name: 'minecraft:water' }]) {
    const s = scene({ tree: {}, neighbour })
    await s.run()
    assert.deepEqual(s.calls, [['coal', 3]])
  }
  const resting = scene({ tree: {} })
  require('../src/modes/supply-cell-rest').cellRest(resting.ctx.shared, 'overworld', { now: resting.ctx.now, getBlock: resting.ctx.getBlock })
    .miss({ x: 17395, y: 64, z: 13217 }, 2, 2)
  await resting.run()
  assert.deepEqual(resting.calls, [['coal', 3]])
  const spent = scene({ tree: {} })
  spent.ctx.shared.gatherSpent = { log: { left: [{ ...feet, at: spent.ctx.now() }] } }
  await spent.run()
  assert.deepEqual(spent.calls, [['coal', 3]])
})

test('without a local alternative, the distant request stays capped at the remembered count or the four-piece trip', async () => {
  for (const remote of [1, 2, 3, 4, 8]) {
    const s = scene({ remote })
    await s.run()
    assert.deepEqual(s.calls, [['coal', Math.min(remote, 4)]])
  }
})

// Stop at the dispatch boundary. Exercise the real supply and mine selectors, with no movement.
test('food uses an old four-coal room for exactly the requested three only when no local cook is possible', async () => {
  const { createDragonSupplies } = require('../src/modes/dragon-supplies')
  for (const lit of [false, true]) {
    const s = scene({ lit, ticks: 550 }), { ctx } = s
    const approach = { x: 15282, y: 72, z: 11543 }
    const pos = { x: 15282, y: 16, z: 11545 }
    ctx.memory.early.mine = { sites: [{ shaft: {}, storage: { pairs: { p: true } },
      plan: { id: 'old', shaft: { approach }, storage: [{ layer: 'upper', pairs: [{ id: 'p', positions: [pos] }] }] } }] }
    ctx.shared.playerChestMemory.seen.set('15282,16,11545', chest('coal', 4))
    const asked = [], lines = []
    ctx.log = line => { lines.push(line) }
    ctx.cancelled = () => !!ctx.shared.mineFetch
    ctx.judge = { need: (name, n, want) => { asked.push([name, want]); return () => {} } }
    ctx.minePorts = { storage: { withdraw: () => assert.fail('dispatch check only') } }
    ctx.supplies = createDragonSupplies(ctx)
    await ctx.supplies.acquire('food', 6)
    if (lit) {
      assert.deepEqual(asked, [['food', 6]])
      assert.deepEqual(s.calls, [['open'], ['input', 2], ['take', 2]])
      assert.equal(ctx.shared.mineFetch, undefined)
    } else {
      assert.deepEqual(asked, [['food', 6], ['coal', 3]])
      assert.equal(ctx.shared.mineFetch?.target, 3)
      assert.match(lines.join('\n'), /coal は過去の採掘場 \(15282, 11543\).* 4 個.*必要 3/)
    }
  }
})
