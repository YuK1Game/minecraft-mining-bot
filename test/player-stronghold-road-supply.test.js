'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { explore } = require('../src/modes/dragon-supply-gather')
const { onRoad, nextSearch } = require('../src/modes/stronghold/road-meal')
const { searchAhead, searchLeg } = require('../src/modes/stronghold/road-supply')

function road () {
  let feet = { x: 75.5, y: 64, z: 0.5 }
  const memory = { stage: 'stronghold', lastDeath: { at: 12 }, early: {}, stronghold: {
    departed: true, kitReady: true, refitting: 12, triangulated: true, destination: { x: 2075, z: 0 }
  } }
  const items = ['iron_sword', 'iron_pickaxe', 'water_bucket', 'shield', 'bed', 'bow', 'ender_eye', 'cobblestone', 'cooked_cod', 'feather']
    .map((name, slot) => ({ slot, name: 'minecraft:' + name, count: [1, 1, 1, 1, 1, 1, 13, 64, 16, 25][slot] }))
  const bag = { known: true, items }
  const armor = { known: true, worn: ['helmet', 'chestplate', 'leggings', 'boots'].map(part => ({ name: 'minecraft:iron_' + part })) }
  const trips = [], ctx = {
    shared: { dragonSurfaceTrip: true, playerHouse: { origin: { x: 0, y: 63, z: 0 } } }, memory,
    getFeet: () => feet, cancelled: () => false, runtime: { raw: () => ({ dimension: 'overworld', health: 20 }), inventory: () => bag, armor: () => armor },
    getBlock: (x, y, z) => ({ known: true, name: y >= 64 ? 'minecraft:air' : x === 115 && y === 63 && z === 0 ? 'minecraft:gravel' : 'minecraft:stone',
      boundingBox: y >= 64 ? 'empty' : 'block' }),
    operations: { quarry: { travelStatus: () => ({ busy: false }) } }, hands: { approach: async () => false },
    travelTo: async ({ destination }, options) => { trips.push({ destination, options }); return { ended: 'finished' } }
  }
  return { ctx, trips, bag, armor, s: memory.stronghold, move: x => { feet = { ...feet, x } } }
}

test('while replacing spent arrows choose a search leg towards the known stronghold, preserving the actual kit and eye survey', async () => {
  const { ctx, trips, bag, s, move } = road()
  const survey = JSON.stringify(s)
  await explore(ctx, 'flint')
  assert.equal(trips.length, 1)
  const { destination, options } = trips[0]
  assert.ok(destination.x > 150 && destination.x <= 300 && Math.abs(destination.z) < 5)
  assert.equal(options.until(), false)
  move(110)
  assert.equal(options.until(), true, 'fresh received gravel is a reason to inspect the area')
  assert.equal(bag.items.some(i => /arrow|flint|gravel/.test(i.name)), false)
  assert.equal(JSON.stringify(s), survey)
})

test('a field food order follows the eye route only after the first departure and iron delivery', () => {
  const { ctx, s, move } = road()
  assert.equal(onRoad(ctx, 32), true)
  assert.ok(nextSearch(ctx, ctx.getFeet(), 0).x > 110)
  move(35)
  assert.equal(onRoad(ctx, 32), false)
  move(95)
  s.ironOven = { x: -70, y: 70, z: 0 }
  assert.equal(onRoad(ctx, 32), false)
  assert.ok(nextSearch(ctx, ctx.getFeet(), 0).x < 95)
  delete s.ironOven
  delete s.refitting
  assert.equal(onRoad(ctx, 32), false)
  assert.equal(onRoad(ctx, 6), true)
  s.departed = false
  assert.equal(onRoad(ctx, 6), false)
})

test('no prospecting leg for initial provisioning, broken kit, unresolved inventory, recovery or an active delivery', () => {
  for (const change of [
    w => { w.s.departed = false }, w => { w.s.refitting-- }, w => { w.s.triangulated = false },
    w => { w.ctx.memory.recovery = {} }, w => { w.ctx.shared.mineFetch = {} }, w => { w.s.ironOven = {} },
    w => { w.s.portal = {} }, w => { w.s.surface = {} }, w => { w.bag.uncertain = true },
    w => { w.ctx.shared.inventoryUncertain = true }, w => { w.armor.known = false }, w => { w.armor.worn.pop() },
    w => { w.ctx.runtime.combatOwns = () => true }, w => { w.ctx.cancelled = () => true },
    w => { w.bag.items[6].count = 11 }, w => { w.bag.items[8].count = 0 }, w => { w.move(2010) },
    w => { w.bag.items.push({ name: 'minecraft:gravel', count: 1 }) },
    w => { w.ctx.runtime.raw = () => ({ dimension: 'nether', health: 20 }) },
    w => { w.ctx.runtime.raw = () => ({ dimension: 'overworld', health: 10 }) }
  ]) {
    const world = road()
    change(world)
    assert.equal(searchLeg(world.ctx, 'flint'), null, String(change))
  }
  assert.equal(searchLeg(road().ctx, 'log'), null)
})

test('after a blocked search the next heading changes sides while still drawing nearer to the eye destination', async () => {
  const { ctx, s } = road(), next = []
  ctx.travelTo = async ({ destination }) => { next.push(destination); return { ended: 'spent' } }
  for (let i = 0; i < 5; i++) assert.equal(await searchAhead(ctx, 'flint', () => false), true)
  assert.ok(next[1].z > 0 && next[2].z < 0 && next[3].z > 0 && next[4].z < 0)
  assert.ok(next.every(p => Math.hypot(s.destination.x - p.x, s.destination.z - p.z) < 2000))
})

test('with a meal supply, a fruitless food search also leads away from home on the stronghold heading', async () => {
  const w = road()
  w.move(38)
  const { ctx, bag, trips } = w
  bag.items.find(i => i.name === 'minecraft:cooked_cod').count = 12
  ctx.shared.playerFishing = { restUntil: 250000 }
  ctx.now = () => 100000
  ctx.operations.perception = { entities: () => [] }
  ctx.operations.foraging = { preview: () => ({ ready: false, code: 'NO_KNOWN_FOOD_SOURCE' }) }
  const out = await require('../src/modes/dragon-early-food').provisionFood(ctx, 32)
  assert.equal(out.done, false)
  assert.equal(trips.length, 1)
  assert.ok(trips[0].destination.x > 145 && Math.abs(trips[0].destination.z) <= 1)
  assert.equal(trips[0].options.until(), false)
  ctx.operations.foraging.preview = () => ({ ready: true, target: { runtimeId: 123 }, distance: 3 })
  assert.equal(trips[0].options.until(), true)
  bag.items.find(i => i.name === 'minecraft:cooked_cod').count = 7
  assert.equal(searchLeg(ctx, 'food'), null)
})

test('a seed-only refit follows the active survey point for food and gravel, without using a legacy ray', async () => {
  const { ctx, trips, s } = road()
  s.seedGuess = s.destination
  delete s.triangulated
  delete s.destination
  s.rays = [{ x: 5, z: 5, dx: -1, dz: 0 }]
  await explore(ctx, 'flint')
  assert.ok(trips[0].destination.x > 150)
  s.frameSearch = { point: { x: 75, z: 1400 } }
  assert.ok(nextSearch(ctx, ctx.getFeet(), 0).z > 40)
  assert.ok(searchLeg(ctx, 'food').z > 100)
  assert.equal(s.portal, undefined)
})
