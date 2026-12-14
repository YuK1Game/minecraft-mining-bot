'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { fieldSpot, fieldWitness } = require('../src/modes/fishing/fishing-field')
const { findFishingSpots } = require('../src/modes/fishing/fishing-spot')
const { noteCatch, provenFirst } = require('../src/modes/fishing/fishing-batch')

const now = 900000
const origin = { x: 0, y: 64, z: 0 }, feet = { x: 1024.5, y: 64, z: 0.5 }
const air = { known: true, name: 'minecraft:air', boundingBox: 'empty' }
const ground = { known: true, name: 'minecraft:grass_block', boundingBox: 'block' }
const water = { known: true, name: 'minecraft:water', boundingBox: 'empty', properties: { liquid_depth: 0 } }

function map (x, y, z) {
  if (y > 63) return air
  if (y === 63 && [4, 5, 1034, 1035].includes(x) && [0, 1].includes(z)) return water
  return ground
}

const spots = findFishingSpots(map, { origin, feet })
const home = spots[0]

function setup () {
  const raw = { phase: 'spawned', dimension: 'overworld', health: 20, position: { ...feet, y: 65.62 },
    positionUpdatedAt: new Date(now).toISOString(), positionSource: 'move_player' }
  const bag = { known: true, items: ['fishing_rod', 'furnace', 'coal'].map((item, slot) => ({ slot, name: 'minecraft:' + item, count: 1 })) }
  bag.items.push({ slot: 3, name: 'minecraft:stone_pickaxe', count: 1, durabilityKnown: true, durabilityRemaining: 131, maxDurability: 131, durabilityUsed: 0 })
  const state = {}, shared = { dragonFoodTrip: true, playerHouse: { origin } }
  let reads = 0
  const ctx = {
    shared, runtime: { raw: () => raw, hostiles: () => ctx.operations.perception.entities() }, getFeet: () => feet,
    getBlock: (...p) => { reads++; return map(...p) }, fieldFishingSafe: () => true,
    operations: {
      food: { snapshot: () => ({ hunger: 9 }) }, perception: { entities: () => [] },
      furnace: { snapshot: () => null, putInput: assert.fail, putFuel: assert.fail, waitOutput: assert.fail, takeOutput: assert.fail },
      playerWorkstations: { recoverAt: assert.fail }, interactions: { openFurnace: assert.fail, placeBlock: assert.fail }, inventory: { equip: assert.fail }
    },
    supplies: { station: assert.fail, stationReserved: () => false }
  }
  const choose = (clock = () => 0, offered = spots) => fieldSpot(ctx, provenFirst(offered, state), state, feet, () => bag, now, clock)
  return { raw, bag, state, shared, ctx, choose, reads: () => reads }
}

test('first expedition food request can prefer an equal known pond with a short safe approach and cooking kit', () => {
  const s = setup(), pick = s.choose()
  assert.ok(home.nearBase && home.feetDist > 1000)
  assert.ok(spots.includes(pick) && pick.sure && !pick.nearBase && pick.feetDist < 10)
  assert.ok(pick.area >= home.area)
  assert.ok(s.reads() > 0 && s.reads() <= 160)
  assert.equal(spots[0], home)
})

test('ordinary orders, a proven catch, another miss and a closed kitchen retain their order', () => {
  for (const change of [
    s => { delete s.ctx.fieldFishingSafe }, s => { s.shared.dragonFoodTrip = false },
    s => { s.ctx.fieldFishingSafe = () => false }, s => { s.state.failCount = 1 },
    s => { s.ctx.operations.food.snapshot = () => ({ hunger: 18 }) },
    s => { s.shared.fieldKitchenMiss = { at: now - 1, count: 3 } },
    s => { s.shared.fieldKitchen = { at: origin } }, s => { noteCatch(s.state, now, home) }
  ]) {
    const s = setup(); change(s)
    assert.equal(s.choose(), home)
    assert.equal(s.reads(), 0)
  }
  const s = setup(), proven = spots.find(spot => !spot.nearBase)
  noteCatch(s.state, now, proven)
  assert.equal(s.choose(), proven)
  assert.equal(s.reads(), 0)
})

test('missing cooking supplies, uncertain receipts or no inventory space do not divert a fishing trip', () => {
  for (const change of [
    s => { s.bag.items.splice(1, 1) }, s => { s.bag.items.pop() }, s => { s.bag.items.splice(2, 1) },
    s => { s.bag.items[0].durabilityRemaining = 0 },
    s => { s.bag.items[3].durabilityRemaining = 0 },
    s => { s.bag.known = false }, s => { s.bag.uncertain = true },
    s => { s.bag.items[1].slot = 0 }, s => { s.bag.items[1].slot = 36 },
    s => { for (let slot = 4; slot < 35; slot++) s.bag.items.push({ slot, name: 'minecraft:stone', count: 1 }) },
    s => { delete s.ctx.operations.interactions.openFurnace }, s => { delete s.ctx.operations.interactions.placeBlock },
    s => { delete s.ctx.operations.playerWorkstations.recoverAt }, s => { delete s.ctx.operations.furnace.takeOutput },
    s => { s.ctx.supplies.stationReserved = () => true }
  ]) {
    const s = setup(); change(s)
    assert.equal(s.choose(), home)
  }
})

test('the alternate needs a current living server position in the surveyed cell', () => {
  for (const change of [
    s => { s.raw.positionSource = 'unknown' }, s => { s.raw.onGround = false },
    s => { s.raw.dead = true }, s => { s.raw.health = 8 },
    s => { s.raw.positionUpdatedAt = new Date(now - 10001).toISOString() },
    s => { s.raw.positionSource = 'client_prediction' }, s => { s.raw.positionServerConfirmed = false },
    s => { s.raw.position.x -= 0.21 }, s => { s.raw.position.y += 0.06 },
    s => { s.raw.position.x += 1 }, s => { s.ctx.getFeet = () => ({ ...feet, z: 2 }) }
  ]) {
    const s = setup(); change(s)
    assert.equal(s.choose(), home)
    assert.equal(s.reads(), 0)
  }
})

test('the current path, cast, water and cooking site all need a bounded, known, safe witness', () => {
  for (const obstruct of [
    (x, y, z) => x === 1029 ? { known: false } : map(x, y, z),
    (x, y, z) => x === 1029 ? ground : map(x, y, z),
    (x, y, z) => x === 1034 && y === 63 ? ground : map(x, y, z),
    (x, y, z) => x === 1034 && y === 63 ? { ...water, properties: { liquid_depth: 3 } } : map(x, y, z),
    (x, y, z) => x === 1031 && y === 64 && z === 1 ? { ...air, name: 'minecraft:lava' } : map(x, y, z)
  ]) {
    const s = setup(); s.ctx.getBlock = obstruct
    assert.equal(s.choose(), home)
  }
  for (const enemies of [[{ hostile: true }], [{ hostile: true, position: { x: 1029, y: 64, z: 7.5 } }], null]) {
    const s = setup(); s.ctx.operations.perception.entities = () => enemies
    assert.equal(s.choose(), home)
  }
})

test('a spent time or candidate budget never turns an incomplete search into a different destination', () => {
  const s = setup()
  let t = 0
  assert.equal(s.choose(() => t++), home)
  assert.ok(s.reads() <= 4)
  const limited = setup()
  assert.equal(limited.choose(() => limited.reads() >= 7 ? 5 : 0), home)
  assert.equal(limited.reads(), 7)
  const capped = setup()
  assert.equal(capped.choose(() => 0, [...spots, ...Array(257).fill(home)]), home)
  assert.equal(capped.reads(), 0)
})

test('arrival at another cell, a vanished kit or an unsafe owner invalidates the extra destination before casting', () => {
  const s = setup(), near = s.choose()
  assert.notEqual(near, home)
  const check = () => fieldWitness(s.ctx, s.bag, now, near.stand)
  assert.equal(check(), null)
  const here = { x: near.stand.x + 0.5, y: near.stand.y, z: near.stand.z + 0.5 }
  s.ctx.getFeet = () => here
  assert.equal(check(), null)
  s.raw.position = { ...here, y: here.y + 1.62 }
  assert.ok(check())
  s.ctx.fieldFishingSafe = () => false
  assert.equal(check(), null)
  s.ctx.fieldFishingSafe = () => true
  s.bag.items.splice(1, 1)
  assert.equal(check(), null)
})

test('a longer level approach must not exceed the block budget even when the clock never advances', () => {
  const s = setup(), original = s.ctx.getBlock, near = setup().choose()
  const shifted = { ...near, stand: { ...near.stand, x: near.stand.x + 3 }, water: { ...near.water, x: near.water.x + 3 }, feetDist: near.feetDist + 3 }
  s.ctx.getBlock = (x, y, z) => original(x - 3, y, z)
  assert.equal(s.choose(() => 0, [home, shifted]), home)
  assert.equal(s.reads(), 160)
})

test('a nearby or unlocated threat keeps the original order before any extra sight or map checks', () => {
  for (const hosts of [undefined, [{ position: { x: feet.x + 18, y: 64, z: 0 } }], [{}], Array(257).fill({})]) {
    const s = setup()
    s.ctx.runtime.hostiles = () => hosts
    s.ctx.fieldFishingSafe = assert.fail
    assert.equal(s.choose(), home)
    assert.equal(s.reads(), 0)
  }
})
