'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { createHousePorts } = require('../src/modes/house/house-ports')

// A furnace of three received slots (input, fuel, result) that refuses a
// transfer the way the real one does, and cooks when it can.
function bench ({ furnace, items, known = true, burnTicks = 0, receive = true, cancelAfterTake = false, uncertainAfterTake = false, window = null }) {
  const calls = [], transfers = []
  let cancelled = false, uncertain = false
  const cooked = name => name === 'minecraft:oak_log' ? 'minecraft:charcoal'
    : name === 'minecraft:raw_iron' ? 'minecraft:iron_ingot' : name.replace('minecraft:', 'minecraft:cooked_')
  const give = (name, count) => { const stack = items.find(item => item.name === name); if (stack) stack.count += count; else items.push({ name, count, slot: items.length }) }
  const put = (index, slot, count) => {
    const source = items.find(item => item.slot === slot)
    const held = furnace[index]
    if (!source || source.count < count || held.count > 0 && held.name !== source.name) throw new Error('個数・空き容量・投入先のアイテム種類が一致しません。')
    transfers.push({ index, count })
    furnace[index] = { name: source.name, count: held.count + count }
    source.count -= count
  }
  // One tick of cooking: everything in the input slot, when fuel is there and the result slot agrees.
  const cook = () => {
    const [input, fuel, result] = furnace
    if (!(input.count > 0) || !(fuel.count > 0) && !furnace.lit) return
    if (result.count > 0 && result.name !== cooked(input.name)) return
    if (!furnace.lit) { fuel.count -= 1; furnace.lit = true }
    furnace[2] = { name: cooked(input.name), count: result.count + input.count }
    furnace[0] = { name: null, count: 0 }
  }
  const operations = {
    interactions: { openFurnace: async () => {} },
    crafting: { closeContainer () {} },
    furnace: {
      snapshot: () => ({ window, contentsKnown: known, progress: { burnTicksRemaining: burnTicks }, slots: furnace.map((slot, index) => ({ slot: index, known: slot.known !== false, name: slot.count > 0 ? slot.name : null, count: slot.count })) }),
      putInput: async (slot, count) => { calls.push('input'); put(0, slot, count) },
      putFuel: async (slot, count) => { calls.push('fuel'); put(1, slot, count) },
      waitOutput: async (name, count) => { cook(); if (furnace[2].name !== name || furnace[2].count < count) throw new Error('指定した精錬結果を実スロットで確認できませんでした。') },
      takeOutput: async ({ count, expectedName }) => {
        if (expectedName && furnace[2].name !== expectedName) throw new Error('期待する精錬結果と実際の出力が異なります。')
        calls.push(`take ${furnace[2].name}`); if (receive) give(furnace[2].name, count); furnace[2] = { name: null, count: 0 }; cancelled = cancelAfterTake; uncertain = uncertainAfterTake
      }
    }
  }
  let clock = 0
  const ports = createHousePorts({ operations, getBlock: () => null, getInventory: () => ({ known: !uncertain, uncertain, items }), disposed: () => cancelled, now: () => clock, sleep: async ms => { clock += ms; cook() } })
  return { ports, calls, transfers, elapsed: () => clock }
}
const none = () => ({ name: null, count: 0 })
const count = (items, name) => items.filter(item => item.name === name).reduce((sum, item) => sum + item.count, 0)

test('a result of another kind left in the furnace comes out before the cook', async () => {
  const furnace = [none(), none(), { name: 'minecraft:cooked_chicken', count: 2 }]
  const items = [{ name: 'minecraft:beef', count: 1, slot: 0 }, { name: 'minecraft:coal', count: 1, slot: 1 }]
  const { ports, calls } = bench({ furnace, items })
  assert.equal(await ports.smelt({ x: 0, y: 0, z: 0 }, 'minecraft:beef', 1, 'minecraft:coal', 1, 'minecraft:cooked_beef'), 1)
  assert.equal(count(items, 'minecraft:cooked_chicken'), 2)
  assert.deepEqual(calls, ['take minecraft:cooked_chicken', 'input', 'fuel', 'take minecraft:cooked_beef'])
})

test('another kind of input left in the furnace is cooked and taken, not refused forever', async () => {
  const furnace = [{ name: 'minecraft:chicken', count: 1 }, none(), { name: 'minecraft:cooked_mutton', count: 1 }]
  const items = [{ name: 'minecraft:beef', count: 1, slot: 0 }, { name: 'minecraft:coal', count: 1, slot: 1 }]
  const { ports, calls } = bench({ furnace, items })
  assert.equal(await ports.smelt({ x: 0, y: 0, z: 0 }, 'minecraft:beef', 1, 'minecraft:coal', 1, 'minecraft:cooked_beef'), 0)
  assert.match(ports.why(), /残っていた minecraft:chicken/)
  assert.deepEqual(calls, ['take minecraft:cooked_mutton', 'fuel', 'take minecraft:cooked_chicken'])
  assert.equal(count(items, 'minecraft:cooked_chicken'), 1)
  // The furnace is clear now: the next cook is the ordinary one.
  items.push({ name: 'minecraft:coal', count: 1, slot: 9 })
  assert.equal(await ports.smelt({ x: 0, y: 0, z: 0 }, 'minecraft:beef', 1, 'minecraft:coal', 1, 'minecraft:cooked_beef'), 1)
})

test('an earlier furnace load does not send the pickaxe order out for the same three raw iron again', async () => {
  for (const carried of [1, 3]) {
    const furnace = [{ name: 'minecraft:oak_log', count: 2 }, none(), none()]
    const items = [{ name: 'minecraft:raw_iron', count: carried, slot: 0 }, { name: 'minecraft:charcoal', count: 1, slot: 1 }]
    const { ports } = bench({ furnace, items })
    const made = await ports.smelt({ x: 0, y: 0, z: 0 }, 'minecraft:raw_iron', 3, 'minecraft:charcoal', 1, 'minecraft:iron_ingot')
    assert.equal(made, 0)
    assert.equal(count(items, 'minecraft:raw_iron'), carried)
    assert.equal(ports.smeltNeed().input, 3 - carried)
    assert.equal(count(items, 'minecraft:charcoal'), 2)
    if (carried === 3) {
      assert.equal(await ports.smelt({ x: 0, y: 0, z: 0 }, 'minecraft:raw_iron', 3, 'minecraft:charcoal', 1, 'minecraft:iron_ingot'), 3)
      assert.equal(count(items, 'minecraft:iron_ingot'), 3)
      assert.equal(count(items, 'minecraft:raw_iron'), 0)
    }
  }
})

test('a queued plank funds one meal and only a sufficient received stack funds the full load', async () => {
  const at = { x: 0, y: 64, z: 0 }
  for (const [name, charge, amount, expected] of [['oak_planks', 1, 1, 1], ['oak_planks', 1, 2, 0], ['oak_planks', 2, 3, 3], ['warped_planks', 3, 1, 0], ['crimson_planks', 2, 1, 0]]) {
    const furnace = [none(), { name: 'minecraft:' + name, count: charge }, none()]
    const items = [{ name: 'minecraft:beef', count: amount, slot: 0 }]
    const { ports, calls } = bench({ furnace, items, window: { coordinates: at } })
    const made = await ports.smelt(at, 'minecraft:beef', amount, null, 0, 'minecraft:cooked_beef', { queuedOnly: true })
    assert.equal(made, expected)
    assert.equal(count(items, 'minecraft:cooked_beef'), expected)
    assert.equal(calls.includes('fuel'), false)
    if (!expected) assert.equal(calls.includes('input'), false)
  }
})

test('a queued fuel cook rechecks the exact live furnace, its three slots and the actual food gain', async () => {
  const at = { x: 0, y: 64, z: 0 }
  for (const variant of ['valid', 'wrong window', 'unknown', 'occupied', 'empty', 'planks', 'missing food']) {
    const window = { coordinates: variant === 'wrong window' ? { ...at, x: 1 } : at }
    const furnace = [none(), { name: 'minecraft:charcoal', count: 1 }, none()]
    if (variant === 'empty') furnace[1] = none()
    if (variant === 'unknown') furnace[1].known = false
    if (variant === 'occupied') furnace[2] = { name: 'minecraft:iron_ingot', count: 1 }
    if (variant === 'planks') furnace[1].name = 'minecraft:oak_planks'
    const items = [{ name: 'minecraft:beef', count: 3, slot: 0 }]
    const { ports, calls } = bench({ furnace, items, window, receive: variant !== 'missing food' })
    const made = await ports.smelt(at, 'minecraft:beef', 3, null, 0, 'minecraft:cooked_beef', { queuedOnly: true })
    assert.equal(made, variant === 'valid' ? 3 : 0, variant)
    assert.deepEqual(calls, ['valid', 'missing food'].includes(variant) ? ['input', 'take minecraft:cooked_beef'] : [], variant)
  }
})

test('another fuel already in the furnace is used instead of ours', async () => {
  const furnace = [none(), { name: 'minecraft:oak_planks', count: 2 }, none()]
  const items = [{ name: 'minecraft:beef', count: 1, slot: 0 }, { name: 'minecraft:coal', count: 1, slot: 1 }]
  const { ports, calls } = bench({ furnace, items })
  assert.equal(await ports.smelt({ x: 0, y: 0, z: 0 }, 'minecraft:beef', 1, 'minecraft:coal', 1, 'minecraft:cooked_beef'), 1)
  assert.deepEqual(calls, ['input', 'take minecraft:cooked_beef'])
  assert.equal(count(items, 'minecraft:coal'), 1)
})

for (const { title, fuel, input, output, amount, heat } of [
  { title: 'an insufficient last plank lights before charcoal is added for four gold ingots',
    fuel: 'minecraft:charcoal', input: 'minecraft:raw_gold', output: 'minecraft:gold_ingot', amount: 4, heat: 0 },
  { title: 'a single queued matching plank with unknown heat is topped up after ignition for two chops',
    fuel: 'minecraft:oak_planks', input: 'minecraft:porkchop', output: 'minecraft:cooked_porkchop', amount: 2, heat: null }
]) test(title, async () => {
  const slots = [none(), { name: 'minecraft:oak_planks', count: 1 }, none()]
  const items = [{ name: input, count: amount, slot: 0 }, { name: fuel, count: 2, slot: 1 }]
  const calls = []
  let t = 0
  const operations = {
    interactions: { openFurnace: async () => {} },
    crafting: { closeContainer () {} },
    furnace: {
      snapshot: () => ({ contentsKnown: true, slots: slots.map((row, slot) => ({ slot, known: true, ...row })), progress: { burnTicksRemaining: t ? 298 : heat } }),
      putInput: async (slot, count) => { slots[0] = { name: items[slot].name, count }; items[slot].count -= count },
      putFuel: async (slot, count) => {
        calls.push(['fuel', slots[1].count, count])
        slots[1] = { name: items[slot].name, count }; items[slot].count -= count
      },
      waitOutput: async (name, count) => {
        calls.push(['wait', count])
        if (!t || slots[1].name !== fuel) throw new Error('stalled after the first output')
        slots[0] = none(); slots[2] = { name, count }
      },
      takeOutput: async ({ count, expectedName }) => { items.push({ slot: 2, name: expectedName, count }); slots[2] = none() }
    }
  }
  const ports = createHousePorts({ operations, getInventory: () => ({ known: true, items }), now: () => t,
    sleep: async ms => { t += ms; if (slots[0].count && slots[1].name === 'minecraft:oak_planks') slots[1] = none() } })
  const got = await ports.smelt(at, input, amount, fuel, fuel === 'minecraft:charcoal' ? 1 : 2, output)
  assert.deepEqual(calls, [['fuel', 0, 1], ['wait', amount]])
  assert.equal(got, amount)
  assert.equal(count(items, output), amount)
  assert.ok(t <= 1000)
})

test('a resumed furnace with an empty fuel slot waits for only the iron its remaining heat can finish', async () => {
  const slots = [{ name: 'minecraft:raw_iron', count: 12 }, none(), none()]
  const items = [], waits = []
  let heat = 1295, partial = 106
  const operations = {
    interactions: { openFurnace: async () => {} },
    crafting: { closeContainer () {} },
    furnace: {
      snapshot: () => ({ contentsKnown: true, slots: slots.map((row, slot) => ({ slot, known: true, ...row })),
        progress: { burnTicksRemaining: heat, cookTicks: partial } }),
      waitOutput: async (name, count) => {
        waits.push(count)
        heat = partial = 0
        slots[0].count -= 7
        slots[2] = { name, count: 7 }
        if (count > 7) throw Error('fuel exhausted')
      },
      takeOutput: async ({ count, expectedName }) => { items.push({ slot: 0, name: expectedName, count }); slots[2] = none() }
    }
  }
  const ports = createHousePorts({ operations, getInventory: () => ({ known: true, items }) })
  assert.equal(await ports.smelt(at, 'minecraft:raw_iron', 16, null, 0, 'minecraft:iron_ingot'), 7)
  assert.deepEqual(waits, [7])
  assert.equal(slots[0].count, 5)
  assert.equal(ports.smeltNeed()?.fuel, true)
  assert.equal(ports.smeltNeed()?.input, 4)
})

const at = { x: 0, y: 0, z: 0 }
const smelt = (ports, amount = 1) => ports.smelt(at, 'minecraft:beef', amount, 'minecraft:coal', 1, 'minecraft:cooked_beef')

test('a ready result is received with neither raw material nor fuel in the bag', async () => {
  const items = [], furnace = [none(), none(), { name: 'minecraft:cooked_beef', count: 2 }]
  const { ports, calls } = bench({ furnace, items })
  assert.equal(await smelt(ports), 2)
  assert.equal(count(items, 'minecraft:cooked_beef'), 2)
  assert.deepEqual(calls, ['take minecraft:cooked_beef'])
})

test('furnace fuel works with no held fuel, and matching held fuel is not added again', async () => {
  for (const coal of [0, 3]) {
    const items = [{ name: 'minecraft:beef', count: 1, slot: 0 }, { name: 'minecraft:coal', count: coal, slot: 1 }]
    const { ports, calls } = bench({ items, furnace: [none(), { name: 'minecraft:coal', count: 1 }, none()] })
    assert.equal(await smelt(ports), 1)
    assert.deepEqual(calls, ['input', 'take minecraft:cooked_beef'])
    assert.equal(count(items, 'minecraft:coal'), coal)
  }
})

test('matching input already in the furnace is not deposited twice or required in the bag', async () => {
  for (const meat of [0, 3]) {
    const items = [{ name: 'minecraft:beef', count: meat, slot: 0 }]
    const { ports, calls } = bench({ items, furnace: [{ name: 'minecraft:beef', count: 1 }, { name: 'minecraft:coal', count: 1 }, none()] })
    assert.equal(await smelt(ports), 1)
    assert.deepEqual(calls, ['take minecraft:cooked_beef'])
    assert.equal(count(items, 'minecraft:beef'), meat)
  }
})

test('three raw chops use one remaining plank and one matching refill, never the entire offered fuel stack', async () => {
  const items = [{ name: 'minecraft:porkchop', count: 3, slot: 0 }, { name: 'minecraft:oak_planks', count: 4, slot: 1 }]
  const furnace = [none(), { name: 'minecraft:oak_planks', count: 1 }, none()]
  const { ports, transfers } = bench({ items, furnace })
  assert.equal(await ports.smelt(at, 'minecraft:porkchop', 3, 'minecraft:oak_planks', 2, 'minecraft:cooked_porkchop'), 3)
  assert.deepEqual(transfers, [{ index: 0, count: 3 }, { index: 1, count: 1 }])
  assert.equal(count(items, 'minecraft:oak_planks'), 3)
})

test('a burning furnace with less than one recipe left gets fresh fuel only within its material limit', async () => {
  for (const spare of [0, 1]) {
    const items = [{ name: 'minecraft:mutton', count: 1, slot: 0 }, { name: 'minecraft:oak_planks', count: 4, slot: 1 }]
    const furnace = [none(), none(), none()]
    furnace.lit = true
    const { ports, transfers } = bench({ items, furnace, burnTicks: 28 })
    await ports.smelt(at, 'minecraft:mutton', 1, 'minecraft:oak_planks', 1, 'minecraft:cooked_mutton',
      { materialLimits: { 'minecraft:mutton': 1, 'minecraft:oak_planks': spare } })
    assert.equal(transfers.filter(t => t.index === 1).length, spare)
  }
})

test('a received burning-fuel duration is used even when the fuel slot is empty', async () => {
  const items = [{ name: 'minecraft:beef', count: 1, slot: 0 }, { name: 'minecraft:coal', count: 1, slot: 1 }]
  const furnace = [none(), none(), none()]; furnace.lit = true
  const { ports, calls } = bench({ items, furnace, burnTicks: 400 })
  assert.equal(await smelt(ports), 1)
  assert.deepEqual(calls, ['input', 'take minecraft:cooked_beef'])
  assert.equal(count(items, 'minecraft:coal'), 1)
})

test('ready output reduces the requested batch before another input is inserted', async () => {
  const items = [{ name: 'minecraft:beef', count: 3, slot: 0 }]
  const furnace = [none(), { name: 'minecraft:coal', count: 1 }, { name: 'minecraft:cooked_beef', count: 1 }]
  const { ports, transfers } = bench({ items, furnace })
  assert.equal(await smelt(ports, 3), 3)
  assert.deepEqual(transfers, [{ index: 0, count: 2 }])
  assert.equal(count(items, 'minecraft:beef'), 1)
})

test('without any fuel the raw item stays in hand and the missing fuel is reported', async () => {
  const items = [{ name: 'minecraft:beef', count: 1, slot: 0 }]
  const { ports, calls } = bench({ items, furnace: [none(), none(), none()] })
  assert.equal(await smelt(ports), 0)
  assert.deepEqual(ports.smeltNeed(), { input: 0, fuel: true })
  assert.deepEqual(calls, [])
  assert.equal(count(items, 'minecraft:beef'), 1)
})

test('an unreceived furnace sends no transfers and its wait is finite', async () => {
  const { ports, calls, elapsed } = bench({ items: [], furnace: [none(), none(), { name: 'minecraft:cooked_beef', count: 1 }], known: false })
  assert.equal(await smelt(ports), 0)
  assert.deepEqual(calls, [])
  assert.match(ports.why(), /3枠の受信/)
  assert.equal(elapsed(), 4000)
})

test('a take request without a received inventory increase is not counted as food', async () => {
  const { ports, elapsed } = bench({ items: [], furnace: [none(), none(), { name: 'minecraft:cooked_beef', count: 1 }], receive: false })
  assert.equal(await smelt(ports), 0)
  assert.equal(elapsed(), 3000)
})

test('cancellation after recovering output prevents all subsequent deposits', async () => {
  const items = [{ name: 'minecraft:beef', count: 3, slot: 0 }, { name: 'minecraft:coal', count: 1, slot: 1 }]
  const { ports, calls } = bench({ items, furnace: [none(), none(), { name: 'minecraft:cooked_beef', count: 1 }], cancelAfterTake: true })
  assert.equal(await smelt(ports, 3), 1)
  assert.deepEqual(calls, ['take minecraft:cooked_beef'])
})

test('inventory that becomes uncertain during a take is not counted and no further deposits are sent', async () => {
  const items = [{ name: 'minecraft:beef', count: 3, slot: 0 }, { name: 'minecraft:coal', count: 1, slot: 1 }]
  const { ports, calls, elapsed } = bench({ items, furnace: [none(), none(), { name: 'minecraft:cooked_beef', count: 1 }], uncertainAfterTake: true })
  assert.equal(await smelt(ports, 3), 0)
  assert.deepEqual(calls, ['take minecraft:cooked_beef'])
  assert.equal(elapsed(), 3000)
})

test('unknown or missing inventory confidence cannot establish a before-count or open the furnace', async () => {
  for (const confidence of [{ known: false }, {}, { known: true, uncertain: true }]) {
    let inventory = { ...confidence, items: [] }, opens = 0
    const ports = createHousePorts({ getBlock: () => null, getInventory: () => inventory,
      operations: {
        interactions: { openFurnace: async () => { opens++; inventory = { known: true, items: [{ name: 'minecraft:cooked_beef', count: 5, slot: 0 }] } } },
        crafting: { closeContainer () {} }, furnace: { snapshot: () => ({ contentsKnown: true, slots: [0, 1, 2].map(slot => ({ slot, count: 0 })) }) }
      } })
    assert.equal(await smelt(ports), 0, 'restoring already owned food is not a smelt result')
    assert.equal(opens, 0)
    assert.equal(ports.smeltNeed(), null)
  }
})

test('missing confidence after the take cannot count otherwise present output rows', async () => {
  let inventory = { known: true, items: [] }, clock = 0
  const output = { slot: 2, name: 'minecraft:cooked_beef', count: 1 }
  const ports = createHousePorts({ getBlock: () => null, getInventory: () => inventory, now: () => clock, sleep: async ms => { clock += ms },
    operations: {
      interactions: { openFurnace: async () => {} }, crafting: { closeContainer () {} },
      furnace: { snapshot: () => ({ contentsKnown: true, slots: [{ slot: 0, count: 0 }, { slot: 1, count: 0 }, output] }),
        takeOutput: async () => { output.count = 0; inventory = { items: [{ name: 'minecraft:cooked_beef', count: 1, slot: 0 }] } } }
    } })
  assert.equal(await smelt(ports), 0)
  assert.equal(clock, 3000)
})

test('with no fuel carried only what the heat and fuel in the furnace cook goes in, the rest stays in the bag', async () => {
  for (const [name, charge, burnTicks, expected] of [['oak_planks', 2, 0, 3], ['oak_planks', 1, 0, 1], ['charcoal', 1, 400, 10]]) {
    const furnace = [none(), { name: 'minecraft:' + name, count: charge }, none()]
    const items = [{ name: 'minecraft:raw_iron', count: 24, slot: 0 }]
    const { ports, transfers } = bench({ furnace, items, burnTicks })
    assert.equal(await ports.smelt({ x: 0, y: 0, z: 0 }, 'minecraft:raw_iron', 24, null, 0, 'minecraft:iron_ingot'), expected)
    assert.deepEqual(transfers, [{ index: 0, count: expected }])
    assert.equal(count(items, 'minecraft:raw_iron'), 24 - expected)
  }
  // Heat for less than one item: nothing goes in, and fuel is asked for.
  const items = [{ name: 'minecraft:raw_iron', count: 24, slot: 0 }]
  const { ports, transfers } = bench({ furnace: [none(), none(), none()], items, burnTicks: 150 })
  assert.equal(await ports.smelt({ x: 0, y: 0, z: 0 }, 'minecraft:raw_iron', 24, null, 0, 'minecraft:iron_ingot'), 0)
  assert.deepEqual(transfers, [])
  assert.equal(ports.smeltNeed().fuel, true)
})

test('another load is not waited for longer than its heat', async () => {
  const furnace = [{ name: 'minecraft:raw_iron', count: 21 }, none(), none()]
  const items = [{ name: 'minecraft:oak_log', count: 1, slot: 0 }]
  const { ports, elapsed } = bench({ furnace, items, burnTicks: 300 })
  assert.equal(await ports.smelt({ x: 0, y: 0, z: 0 }, 'minecraft:oak_log', 1, null, 0, 'minecraft:charcoal'), 0)
  assert.ok(elapsed() <= 20000, String(elapsed()))
})
