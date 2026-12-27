'use strict'
// The expedition's wait for health (src/modes/dragon-heal.js).
// Real Realm 2026-11-19 19:26-19:34 JST: health 17.03, hunger 16, raw meat 4 (kept for the furnace) and no cooked
// food: 「安全な場所で食事を取り、体力18以上への回復を待ちます。」 for ten minutes, and again after the stall reset.
const test = require('node:test')
const assert = require('node:assert/strict')
const { heal, hungry, feed, unfed, FOOD_TRIP, FOOD_TRIP_MS, WAIT } = require('../src/modes/dragon-heal')
const { keeping, RAW } = require('../src/modes/raw-meat-keep')

const FOOD = /^minecraft:(?:cooked_)?(?:beef|porkchop|mutton|chicken)$|^minecraft:bread$/
const RAW_MEAT = [{ slot: 2, name: 'minecraft:porkchop', count: 1 }, { slot: 3, name: 'minecraft:chicken', count: 1 }, { slot: 4, name: 'minecraft:mutton', count: 2 }]

// The eat preview as actions/food.js answers it, with the real rule for kept meat.
function scene ({ items = RAW_MEAT, hunger = 16, health = 17.03, dim = 'overworld', house = true, gate = false, recovery = null, threatened = false, damageAgo = 60000, hostiles = [] } = {}) {
  const shared = { playerWanted: true, botMode: 'player', playerHouse: house ? { origin: { x: -4901, y: 76, z: -4993 } } : null, dragonOwnsWork: () => true, travelLastDamageAt: 1000000 - damageAgo }
  const calls = []
  const kept = item => RAW.test(item.name) && keeping(shared, { hunger, health })
  const preview = () => {
    const food = items.filter(item => FOOD.test(item.name) && item.count > 0)
    if (food.some(item => !kept(item))) return hunger === 20 ? { ready: false, code: 'HUNGER_FULL' } : { ready: true }
    return { ready: false, code: food.length ? 'FOOD_KEPT' : 'FOOD_NOT_IN_INVENTORY' }
  }
  const record = { nether: { gate }, recovery }
  const run = () => heal({
    ctx: { getFeet: () => ({ x: 0.5, y: 64, z: 0.5 }), operations: { food: { preview, eat: async () => { calls.push('eat') }, snapshot: () => ({ hunger }) } } },
    record, dim, shared, now: () => 1000000,
    runtime: { inventory: () => ({ known: true, items }), hostiles: () => hostiles, travel: () => ({ retreatFromHostiles: async () => { calls.push('retreat') } }) },
    threatened: () => threatened,
    supplies: { acquire: async (name, count) => { calls.push(`acquire ${name} ${count}`); return { done: false, reason: '狩りで得た肉を確認して調理します。' } } },
    nether: async () => { calls.push('nether'); return { phase: 'working', reason: 'nether' } },
    recover: async () => { calls.push('recover'); return { done: false, reason: 'recover' } }
  })
  return { run, calls, record, shared }
}

test('a wounded delivery uses the nearby clear doorway, and falls back when the entrance is blocked', async () => {
  for (const issue of ['safe', 'unknown', 'enemy', 'empty', 'no progress']) {
    let feet = { x: 3.5, y: 65, z: 15.5 }
    const shared = { playerHouse: { origin: { x: 0, y: 64, z: 0 } }, travelLastDamageAt: 99000, expeditionStarterOnly: true }
    const gate = { x: 3, y: 65, z: 16 }, record = { stage: 'nether', nether: { roundTrip: true, homeGate: gate } }
    const actors = [{ entityType: 'minecraft:skeleton', alive: true, positionKnown: true,
      position: { x: 3.5, y: 65, z: issue === 'enemy' ? 7.5 : 23.5 } }]
    const calls = []
    const ctx = { getFeet: () => feet, cancelled: () => false, operations: { interactions: { useDoor () {} } },
      getBlock: (x, y, z) => {
        if (x === 3 && y === 65 && z === 6) return issue === 'unknown' ? { known: false } :
          { known: true, name: 'minecraft:wooden_door', boundingBox: 'block', properties: { open_bit: 1 } }
        const floor = y === 64 || (y === 65 && z === 6 && (x === 2 || x === 4))
        return { known: true, name: floor ? 'minecraft:cobblestone' : 'minecraft:air', boundingBox: floor ? 'block' : 'empty' }
      },
      hands: { walk: async (p, opts) => {
        assert.equal(shared.dragonHazardEscapeActive, true)
        assert.deepEqual(opts, { sprint: true, throughDamage: true })
        calls.push(p)
        if (issue !== 'no progress') feet = p
        return true
      } } }
    const runtime = { raw: () => ({ dimension: 'overworld', health: 7 }), hostiles: () => actors,
      inventory: () => ({ known: true, items: issue === 'empty' ? [] : [{ name: 'minecraft:ender_pearl', count: 5 }] }),
      travel: () => ({ retreatFromHostiles: async () => { calls.push('retreat'); return true } }) }
    const run = () => heal({ ctx, record, dim: 'overworld', shared, runtime, threatened: () => true, now: () => 100000 })
    const out = await run()
    if (issue === 'safe') {
      assert.match(out.reason, /本拠点の入口/)
      assert.deepEqual(feet, { x: 3.5, y: 65, z: 7.5 })
      await run()
      assert.deepEqual(feet, { x: 3.5, y: 65, z: 5.5 })
    } else assert.equal(calls.at(-1), 'retreat', issue)
    assert.equal(shared.dragonHazardEscapeActive, false)
  }
})

test('before the first shelter only the ordinary emergency preview can permit a carried emergency meal', async () => {
  for (const safe of [true, false]) {
    const calls = []
    const food = { snapshot: () => ({ hunger: 17 }), preview: opts => safe && opts?.allowEmergencyRotten
      ? { ready: true, name: 'minecraft:rotten_flesh' } : { ready: false, code: 'FOOD_NOT_IN_INVENTORY' },
    eat: async opts => calls.push(opts) }
    await heal({ ctx: { operations: { food } }, record: { stage: 'early' }, shared: {}, dim: 'overworld',
      runtime: { inventory: () => ({ known: true, items: [{ name: 'minecraft:rotten_flesh', count: 2 }] }) },
      threatened: () => false, supplies: { acquire: async () => calls.push('hunt') } })
    assert.deepEqual(calls, safe ? [{ allowEmergencyRotten: true }] : ['hunt'])
  }
})

test('a hurt player with no house retrieves an accessible emergency meal before trying to hunt', async () => {
  const { createDigWorld } = require('./helpers/dig-world')
  const { ctx } = createDigWorld({ x0: 0, z0: 0, feet: { x: 0.5, y: 64, z: 0.5 }, rows: {}, legend: {} },
    { outside: (x, y, z) => y < 64 ? 'stone' : 'air' })
  const bag = { known: true, items: [] }
  ctx.runtime.inventory = () => bag
  ctx.runtime.raw = () => ({ health: 3, dimension: 'overworld' })
  ctx.operations.food = { snapshot: () => ({ hunger: 16 }), preview: () => ({ ready: false, code: 'FOOD_NOT_IN_INVENTORY' }) }
  ctx.operations.perception.entities = () => [{ kind: 'item', name: 'minecraft:rotten_flesh', position: { x: 2.5, y: 64, z: 0.5 }, dimension: 'overworld', alive: true, positionKnown: true }]
  ctx.hands.walk = async () => { bag.items.push({ name: 'minecraft:rotten_flesh', count: 1 }); return true }
  await heal({ ctx, runtime: ctx.runtime, shared: ctx.shared, dim: 'overworld', record: { stage: 'early' }, threatened: () => false, supplies: { acquire: () => assert.fail('unnecessary food trip') } })
  assert.equal(bag.items.length, 1)
})

test('after eating the last meal in a starter, regeneration finishes before another hunting trip', async () => {
  const food = { snapshot: () => ({ hunger: 20 }), preview: () => ({ ready: false, code: 'FOOD_NOT_IN_INVENTORY' }) }
  const calls = []
  const out = await heal({ ctx: { operations: { food } }, runtime: { raw: () => ({ health: 13 }), inventory: () => ({ known: true, items: [] }) },
    record: { stage: 'early' }, dim: 'overworld', shared: { expeditionStarterOnly: true }, threatened: () => false,
    supplies: { acquire: () => calls.push('hunt') } })
  assert.deepEqual(calls, [])
  assert.equal(out.reason, WAIT)
})

test('as at 19:26 JST: only kept raw meat and hunger 16: the wait goes for food (hunt, cook at home) and does not stand', async () => {
  const f = scene()
  const out = await f.run()
  assert.deepEqual(f.calls, ['acquire food 1'])
  assert.notEqual(out.reason, WAIT)
})

test('the same pack with hunger 18 or more regenerates: the wait stands and eats nothing', async () => {
  for (const hunger of [18, 19]) {
    const f = scene({ hunger })
    assert.deepEqual(await f.run(), { phase: 'recovering', reason: WAIT })
    assert.deepEqual(f.calls, [])
  }
})

test('health 12 or less, or hunger under 10: the raw meat is not kept, and it is eaten here', async () => {
  for (const vitals of [{ health: 11.5 }, { hunger: 9 }]) {
    const f = scene(vitals)
    assert.equal((await f.run()).reason, WAIT)
    assert.deepEqual(f.calls, ['eat'])
  }
})

test('cooked food is eaten before anything else; an empty pack goes for food as before', async () => {
  const fed = scene({ items: [...RAW_MEAT, { slot: 7, name: 'minecraft:cooked_mutton', count: 1 }] })
  await fed.run()
  assert.deepEqual(fed.calls, ['eat'])
  const empty = scene({ items: [], hunger: 19 })
  await empty.run()
  assert.deepEqual(empty.calls, ['acquire food 1'])
})

test('the ways back to food are the same as for an empty pack: the Nether gate, the death recovery, then the home', async () => {
  const nether = scene({ dim: 'nether', gate: true })
  await nether.run()
  assert.deepEqual(nether.calls, ['nether'])
  assert.equal(nether.record.nether.returning, 'supplies')
  const died = scene({ recovery: { dimension: 'overworld' } })
  await died.run()
  assert.deepEqual(died.calls, ['recover'])
  const far = scene({ dim: 'nether' })
  assert.equal((await far.run()).reason, WAIT)
  assert.deepEqual(far.calls, [])
})

test('a hit with an enemy near still retreats first', async () => {
  const f = scene({ threatened: true, damageAgo: 2000 })
  const out = await f.run()
  assert.deepEqual(f.calls, ['retreat'])
  assert.match(out.reason, /退避/)
})

test('unfed: an unreceived hunger does not regenerate; food a meal refuses for another reason is waited for', () => {
  const inventory = { items: RAW_MEAT }
  assert.equal(unfed({ meal: { ready: false, code: 'FOOD_KEPT' }, inventory, hunger: null }), true)
  assert.equal(unfed({ meal: { ready: false, code: 'FOOD_KEPT' }, inventory, hunger: 17 }), true)
  assert.equal(unfed({ meal: { ready: false, code: 'FOOD_KEPT' }, inventory, hunger: 18 }), false)
  assert.equal(unfed({ meal: { ready: false, code: 'INVENTORY_UNKNOWN' }, inventory, hunger: 12 }), false)
  assert.equal(unfed({ meal: { ready: false, code: 'HUNGER_FULL' }, inventory, hunger: 20 }), false)
  assert.equal(unfed({ meal: { ready: true }, inventory: { items: [] }, hunger: 5 }), false)
  assert.equal(unfed({ meal: { ready: false, code: 'FOOD_NOT_IN_INVENTORY' }, inventory: { items: [] }, hunger: 20 }), true)
})

// Real Realm 2026-11-24 08:16 JST: hunger 6, no food, health 19.5: the expedition went on preparing the mine.
function hungryScene ({ items = [], hunger = 6, stage = 'early', dim = 'overworld', house = true, recovery = null, threatened = false } = {}) {
  const calls = []
  const preview = () => items.some(item => FOOD.test(item.name)) ? { ready: true } : { ready: false, code: 'FOOD_NOT_IN_INVENTORY' }
  const ctx = { operations: { food: { preview, eat: async () => { calls.push('eat') }, snapshot: () => ({ hunger }) } } }
  const supplies = { acquire: async (name, count) => { calls.push(`acquire ${name} ${count}`); return { done: false, reason: 'hunt' } } }
  const run = async () => {
    const want = hungry({ ctx, record: { stage, recovery }, dim, shared: { playerHouse: house ? { origin: { x: 9877, y: 64, z: 10138 } } : null }, runtime: { inventory: () => ({ known: true, items }) }, threatened: () => threatened })
    return want ? feed(want, { ctx, supplies }) : null
  }
  return { run, calls }
}

test('as at 08:16 JST: hunger 6 and nothing to eat, health whole: the food comes before the work', async () => {
  const f = hungryScene()
  assert.deepEqual(await f.run(), { done: false, reason: 'hunt' })
  assert.deepEqual(f.calls, [`acquire food ${FOOD_TRIP}`])
})

test('a hungry food trip keeps stocking cooked provisions after hunger reaches 18 until FOOD_TRIP is held', async () => {
  const shared = { playerHouse: { origin: { x: 9877, y: 64, z: 10138 } } }
  const calls = []
  let hunger = 17
  let items = []
  const preview = () => items.some(item => FOOD.test(item.name)) ? { ready: true } : { ready: false, code: 'FOOD_NOT_IN_INVENTORY' }
  const ctx = { operations: { food: { preview, eat: async () => { calls.push('eat') }, snapshot: () => ({ hunger }) } } }
  const supplies = { acquire: async (name, count) => { calls.push(`acquire ${name} ${count}`); return { done: false, reason: 'hunt' } } }
  const step = async () => {
    const want = hungry({ ctx, record: { stage: 'early', recovery: null }, dim: 'overworld', shared, runtime: { inventory: () => ({ known: true, items }) }, threatened: () => false })
    return want ? feed(want, { ctx, supplies }) : null
  }
  // Starts the food trip when hunger drops below 18 with 0 food.
  await step()
  assert.equal(shared.dragonFoodTrip, true)
  // After eating up to hunger 18 with cooked 0, keep gathering instead of returning to the mine empty-handed.
  hunger = 18
  items = [{ slot: 1, name: 'minecraft:beef', count: 2 }]
  await step()
  assert.equal(shared.dragonFoodTrip, true)
  assert.deepEqual(calls, [`acquire food ${FOOD_TRIP}`, `acquire food ${FOOD_TRIP}`])
  // Once cooked provisions reach FOOD_TRIP, end the food trip and resume normal work.
  items = [{ slot: 1, name: 'minecraft:cooked_beef', count: FOOD_TRIP }]
  assert.equal(await step(), null)
  assert.equal(shared.dragonFoodTrip, undefined)
})

test('hunger below 18 with food in the pack: the meal is taken here; hunger 18+, or unreceived: the work goes on', async () => {
  const fed = hungryScene({ hunger: 17, items: [{ slot: 1, name: 'minecraft:bread', count: 1 }] })
  assert.equal((await fed.run()).phase, 'recovering')
  assert.deepEqual(fed.calls, ['eat'])
  const lowNoFood = hungryScene({ hunger: 17, items: [] })
  assert.deepEqual(await lowNoFood.run(), { done: false, reason: 'hunt' })
  assert.deepEqual(lowNoFood.calls, [`acquire food ${FOOD_TRIP}`])
  for (const hunger of [18, 20, null]) {
    const f = hungryScene({ hunger })
    assert.equal(await f.run(), null)
    assert.deepEqual(f.calls, [])
  }
})

test('not for the hungry step: an enemy near, no home, a death recovery or another dimension', async () => {
  for (const over of [{ threatened: true }, { house: false }, { recovery: { dimension: 'overworld' } }, { dim: 'nether' }]) {
    const f = hungryScene(over)
    assert.equal(await f.run(), null)
    assert.deepEqual(f.calls, [])
  }
})

test('during recovery gear crafting (recovery.gather non-food), low health or hunger prioritizes food acquisition', async () => {
  const lowHp = scene({ items: [], hunger: 0, health: 0.8, recovery: { dimension: 'overworld', gather: { name: 'iron_boots', count: 1 } } })
  await lowHp.run()
  assert.deepEqual(lowHp.calls, ['acquire food 1'])

  const lowHunger = hungryScene({ items: [], hunger: 0, recovery: { dimension: 'overworld', gather: { name: 'iron_boots', count: 1 } } })
  await lowHunger.run()
  assert.deepEqual(lowHunger.calls, [`acquire food ${FOOD_TRIP}`])

  // Recovery already gathering food still delegates to recover.
  const foodRecovery = scene({ items: [], hunger: 0, health: 0.8, recovery: { dimension: 'overworld', gather: { name: 'food', count: 6 } } })
  await foodRecovery.run()
  assert.deepEqual(foodRecovery.calls, ['recover'])
})

// Live 2026-12-01 18:40:12 JST: at health 11.5 with a witch 3.7 m off and a sword in the hand, 「被弾したため、攻撃を中断して
// 退避します。」 took the input from the fight; the next hit came two seconds later, and the Bot died as it killed her.
test('armed, with an enemy within the sword\'s few steps, the heal does not retreat: the fight finishes it', async () => {
  const { FIGHT } = require('../src/modes/dragon-heal')
  const sword = { slot: 0, name: 'minecraft:stone_sword', count: 1 }, at = (type, x) => ({ entityType: type, hostile: true, alive: true, position: { x, y: 64, z: 0.5 } })
  const held = scene({ items: [sword], health: 11.5, threatened: true, damageAgo: 500, hostiles: [at('minecraft:witch', 4.2)] })
  assert.equal((await held.run()).reason, FIGHT)
  assert.deepEqual(held.calls, [])
  for (const [label, over] of [['unarmed', { items: RAW_MEAT }], ['farther than the hold', { hostiles: [at('minecraft:witch', 9)] }], ['a creeper', { hostiles: [at('minecraft:creeper', 3)] }]]) {
    const f = scene({ items: [sword], health: 11.5, threatened: true, damageAgo: 500, hostiles: [at('minecraft:witch', 4.2)], ...over })
    await f.run()
    assert.deepEqual(f.calls, ['retreat'], label)
  }
})

test('when home cooking is blocked, hungry clears dragonFoodTrip and yields once hunger reaches 18', async () => {
  const shared = {
    playerWanted: true,
    botMode: 'player',
    dragonOwnsWork: () => true,
    playerHouse: { origin: { x: 15325, y: 78, z: 11505 } },
    dragonFoodTrip: true,
    dragonHomeCookBlocked: { until: 200000, count: 2, at: 100000 }
  }
  let hunger = 11
  const items = [{ slot: 9, name: 'minecraft:porkchop', count: 2 }, { slot: 17, name: 'minecraft:mutton', count: 4 }]
  const kept = item => RAW.test(item.name) && keeping(shared, { hunger, health: 14 }, 110000)
  const preview = () => items.some(item => FOOD.test(item.name) && !kept(item))
    ? { ready: true }
    : { ready: false, code: 'FOOD_KEPT' }
  const ctx = { now: () => 110000, operations: { food: { preview, eat: async () => {}, snapshot: () => ({ hunger }) } } }
  const runtime = { inventory: () => ({ known: true, items }) }
  assert.equal(hungry({ ctx, record: { stage: 'early', recovery: null }, dim: 'overworld', shared, runtime, threatened: () => false }), 'eat')
  assert.equal(shared.dragonFoodTrip, undefined)
  hunger = 18
  assert.equal(hungry({ ctx, record: { stage: 'early', recovery: null }, dim: 'overworld', shared, runtime, threatened: () => false }), null)
  assert.equal(shared.dragonFoodTrip, undefined)
})

// Live 2026-12-09 07:08-07:20 JST: at the nether stage on the overworld, no food left, health 6 among seven enemies.
test('the nether stage on the overworld goes for food too', async () => {
  const f = hungryScene({ stage: 'nether' })
  assert.deepEqual(await f.run(), { done: false, reason: 'hunt' })
  assert.deepEqual(f.calls, [`acquire food ${FOOD_TRIP}`])
})

// Live 2026-12-11 19:2x-19:41 JST: hunger 20, raw salmon 3, raw cod 3, apples 2, a carrot, no cooked food: the trip walked
// for logs to cook toward six with the End kit waiting.
test('a food trip at hunger 18+ ends when raw meat and snacks carried make FOOD_TRIP, or after FOOD_TRIP_MS', () => {
  let now = 5000000
  const run = (shared, items, hunger = 20) => hungry({
    ctx: { now: () => now, operations: { food: { preview: () => ({ ready: false, code: 'HUNGER_FULL' }), snapshot: () => ({ hunger }) } } },
    record: { stage: 'stronghold', recovery: null }, dim: 'overworld', shared,
    runtime: { inventory: () => ({ known: true, items }) }, threatened: () => false
  })
  const house = { origin: { x: 15325, y: 78, z: 11505 } }
  const live = [
    { slot: 1, name: 'minecraft:salmon', count: 3 }, { slot: 2, name: 'minecraft:cod', count: 3 },
    { slot: 3, name: 'minecraft:apple', count: 2 }, { slot: 4, name: 'minecraft:carrot', count: 1 }
  ]
  const carried = { playerHouse: house, dragonFoodTrip: true, dragonFoodTripSince: now }
  assert.equal(run(carried, live), null)
  assert.equal(carried.dragonFoodTrip, undefined)
  assert.equal(carried.dragonFoodTripSince, undefined)
  // Two apples only: the trip goes on, then ends once it has run FOOD_TRIP_MS.
  const few = [{ slot: 3, name: 'minecraft:apple', count: 2 }]
  const boxed = { playerHouse: house, dragonFoodTrip: true, dragonFoodTripSince: now }
  assert.equal(run(boxed, few), 'food')
  now += FOOD_TRIP_MS
  assert.equal(run(boxed, few), null)
  assert.equal(boxed.dragonFoodTrip, undefined)
  // Hungry again with nothing to eat: a new trip with its own start.
  const again = { playerHouse: house, dragonFoodTripSince: now - 2 * FOOD_TRIP_MS }
  const hungryPreview = hungry({
    ctx: { now: () => now, operations: { food: { preview: () => ({ ready: false, code: 'FOOD_NOT_IN_INVENTORY' }), snapshot: () => ({ hunger: 10 }) } } },
    record: { stage: 'stronghold', recovery: null }, dim: 'overworld', shared: again,
    runtime: { inventory: () => ({ known: true, items: [] }) }, threatened: () => false
  })
  assert.equal(hungryPreview, 'food')
  assert.equal(again.dragonFoodTripSince, now)
})
