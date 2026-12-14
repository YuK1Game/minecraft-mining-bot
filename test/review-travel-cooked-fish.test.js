'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createRuntimeOperations } = require('../src/runtime/runtime-operations')
const { isSupportedFood } = require('../src/actions/food')
const { hasFood } = require('../src/modes/player-food')
const kit = require('../src/modes/dragon-supply-kit')

const item = (name, slot, count = 1) => ({ name: 'minecraft:' + name, slot, count })

function setup (items, hunger = 9) {
  const current = {
    phase: 'spawned', connectionId: 'first', dimension: 'overworld', health: 20,
    position: { x: 0.5, y: 65.62, z: 0.5 }, inventory: { known: true, items: [...items] }
  }
  const shared = { vitals: { hunger }, botMode: 'player', playerWanted: true, dragonOwnsWork: () => true }
  const meals = []
  const rt = {
    host: { shared, log () {} }, raw: () => current, working: () => current, allActors: () => [],
    require: name => require('../src/' + name.replace(/^\.\//, '')),
    requireIdle () {}, longTravelLogAllowance: () => true, travelRuntime: {},
    food: { eat: async options => {
      meals.push(options)
      current.inventory.items.find(i => i.slot === options.slot).count--
      shared.vitals.hunger = 20
    } }
  }
  const { operations } = createRuntimeOperations(rt)
  const gather = args => operations.quarry.prepGather({ logs: 0, ...args })
  return { current, shared, operations, meals, gather }
}

for (const name of ['cooked_cod', 'cooked_salmon']) {
  test(name + ' is a travel meal just as it is an ordinary meal and a cooked provision', async () => {
    const fish = item(name, 7, 2)
    const f = setup([fish])
    assert.equal(isSupportedFood(fish.name), true)
    assert.equal(hasFood(f.current.inventory), true)
    assert.equal(kit.count('food', [fish]), 2)
    const result = await f.gather()
    assert.deepEqual(f.meals.map(m => m.slot), [7])
    assert.equal(result.food, 1)
    assert.equal(result.hunger, 20)
  })
}

test('a cooked fish never displaces the first existing snack, even from an earlier slot', async () => {
  const f = setup([item('cooked_salmon', 0), item('carrot', 4), item('bread', 6)])
  const result = await f.gather()
  assert.deepEqual(f.meals.map(m => m.slot), [4])
  assert.equal(result.food, 2)
})

test('a cooked fish is available while the kitchen keeps raw meat', async () => {
  const f = setup([item('beef', 1), item('cooked_cod', 3)], 17)
  f.shared.playerHouse = { origin: { x: 5, y: 64, z: 5 } }
  await f.gather()
  assert.deepEqual(f.meals.map(m => m.slot), [3])
  assert.equal(f.current.inventory.items[0].count, 1)
})

test('travel does not select or count raw, unsafe, unidentified or invalid fish stacks', async () => {
  const f = setup([item('cod', 0), item('salmon', 1), item('pufferfish', 2), item('tropical_fish', 3),
    item('cooked_cod', 4, 0), item('cooked_salmon', 36), item('cooked_cod', -1), item('cooked_cod'),
    { ...item('cooked_salmon', 6), name: 'mod:cooked_salmon' }])
  assert.equal((await f.gather()).food, 0)
  assert.deepEqual(f.meals, [])
  for (const flags of [{ known: false }, { uncertain: true }, { inventoryUncertain: true }]) {
    const g = setup([item('cooked_salmon', 4)])
    if (flags.inventoryUncertain) g.shared.inventoryUncertain = true
    else Object.assign(g.current.inventory, flags)
    assert.equal((await g.gather()).food, 0)
    assert.deepEqual(g.meals, [])
  }
})

test('the kit, shortage check and travel inventory agree at the target and one below it', async () => {
  for (const count of [2, 3]) {
    const f = setup([item('bed', 0), item('crafting_table', 1), item('oak_boat', 2), item('oak_planks', 3, 3), item('stick', 4),
      item('cooked_cod', 5, 3), item('cooked_salmon', 6, count), item('salmon', 7, 7)], 18)
    const result = await f.gather({ food: 6 })
    assert.equal(result.food, 3 + count)
    assert.deepEqual(f.meals, [])
    const asked = []
    f.operations.quarry.prepGather = async request => {
      asked.push(request.food)
      f.current.inventory.items.push(item('bread', 9))
    }
    const out = await f.operations.quarry.prepKit({ food: 6 })
    assert.deepEqual(asked, count === 2 ? [6] : [])
    assert.equal(out.kit.food, 6)
  }
})

test('a cancelled fish meal cannot continue preparing the next leg', async () => {
  const f = setup([item('cooked_cod', 4, 2)])
  const controller = new AbortController()
  let calls = 0
  f.operations.food.eat = async options => {
    calls++
    assert.equal(options.signal, controller.signal)
    controller.abort()
  }
  await assert.rejects(f.gather({ signal: controller.signal }), { code: 'LONG_TRAVEL_CANCELLED' })
  assert.equal(calls, 1)
})
