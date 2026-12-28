'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { starterWorld } = require('./helpers/waterguard-starter-world')
const { received, waterguardWorld } = require('./helpers/waterguard-world')
const { accessLayout, crossWaterguard, waterguardInside, waterguardRoom } = require('../src/modes/house/waterguard-access')
const { openDoor } = require('../src/modes/house/house-door')
const { leaveHouse } = require('../src/modes/house/house-exit')
const { chestPairs } = require('../src/modes/house/house-large-chests')
const { NAMES, facility } = require('../src/modes/house/house-facilities')
const { houseDoc, loadHouseSync } = require('../src/modes/house/house-build')
const { createHouseProtection } = require('../src/safety/house-protection')
const { approachHome } = require('../src/modes/dragon-early-home')
const model = require('../src/modes/house/waterguard-blueprint')
const { routingOrigin, routingHouse } = require('../src/modes/house/waterguard-home-access')
const { enclosedHome } = require('../src/modes/house/house-outdoors')

test('a home trip may hand off to local walking without asserting arrival from predicted feet', () => {
  const { localApproach } = require('../src/modes/house/waterguard-home-access')
  const target = { x: 27.5, y: 96, z: -10.5 }, feet = { x: 26.5, y: 95, z: -13.5 }
  const raw = { dimension: 'overworld', position: { x: 12.6, y: 96.6, z: -13.5 }, chunkPublisher: { dimension: 'overworld', center: { x: 26, y: 96, z: -14 } } }
  const ctx = { runtime: { raw: () => raw }, getFeet: () => feet, getBlock: (x, y) => received(y < 95 ? 'stone' : 'air') }
  assert.ok(localApproach(ctx, target))
  assert.equal(raw.position.x, 12.6)
  raw.chunkPublisher.center.x = -38
  assert.equal(localApproach(ctx, target), false)
  raw.chunkPublisher.center.x = 26
  ctx.getBlock = () => ({ known: false })
  assert.equal(localApproach(ctx, target), false)
})

function fixture (rotation = 0, { receive = true, move = true, close = true } = {}) {
  const world = starterWorld({ rotation }), layout = accessLayout(world.origin), clicks = [], walks = []
  let feet = layout.approach, clock = 1000
  const args = { origin: world.origin, getBlock: world.getBlock, getFeet: () => feet, now: () => clock, sleep: async ms => { clock += ms },
    walk: async target => { walks.push({ ...target }); if (move) feet = { ...target }; return true },
    useDoor: async position => {
      assert.deepEqual(position, layout.outer.step.position)
      const open = ![true, 1].includes(world.getBlock(position.x, position.y, position.z).properties.open_bit)
      clicks.push(open)
      if (receive && (open || close)) world.setOpen(layout.outer.step, open)
      return { status: 'completed' }
    },
    useBlock: async () => { throw new Error('A dry starter does not use an iron-door button or bucket') }
  }
  return { world, layout, args, clicks, walks, getFeet: () => feet, setFeet: value => { feet = value } }
}

for (const rotation of [0, 90, 180, 270]) test(`starter ${rotation}° routes through the wooden door and closes it on both received crossings`, async () => {
  const f = fixture(rotation)
  assert.equal(await openDoor(f.args), true)
  assert.equal(waterguardRoom(f.world.origin, f.getFeet()), true)
  assert.deepEqual(f.clicks, [true, false])
  const lines = []
  assert.equal(await leaveHouse({ house: { origin: f.world.origin }, ...f.args, log: line => lines.push(line), door: options => openDoor({ ...f.args, ...options }) }), true)
  assert.match(lines.at(-1), /家のドアから外へ出ました/)
  assert.equal(waterguardInside(f.world.origin, f.getFeet()), false)
  assert.deepEqual(f.clicks, [true, false, true, false])
  assert.equal(f.world.getBlock(f.layout.outer.step.position.x, f.layout.outer.step.position.y, f.layout.outer.step.position.z).properties.open_bit, 0)
})

test('a correction at the starter threshold allows a second short walk while the door is still open', async () => {
  const f = fixture()
  const walk = f.args.walk
  let attempts = 0
  f.args.walk = async point => {
    if (!attempts++) {
      f.setFeet({ ...f.layout.outer.outside, x: f.layout.outer.outside.x - 0.38 })
      return false
    }
    return walk(point)
  }
  assert.equal(await crossWaterguard(f.args), true)
  assert.equal(attempts, 2)
  assert.deepEqual(f.clicks, [true, false])
  assert.ok(waterguardRoom(f.world.origin, f.getFeet()))
})

test('starter entry refuses unknown door/support, absent receipts, stale feet and unconfirmed closure', async () => {
  for (const options of [{ receive: false }, { move: false }, { close: false }]) {
    const f = fixture(0, options)
    assert.equal(await crossWaterguard(f.args), false, JSON.stringify(options))
  }
  for (const part of ['door', 'floor']) {
    const f = fixture(), at = part === 'door' ? f.layout.outer.step.cells[1] : { x: Math.floor(f.layout.inner.inside.x), y: f.layout.inner.inside.y - 1, z: Math.floor(f.layout.inner.inside.z) }
    f.world.set(at, { known: false })
    assert.equal(await crossWaterguard(f.args), false, part)
    assert.equal(f.clicks.length, 0)
  }
  const open = fixture()
  for (const cell of open.layout.outer.step.cells) open.world.set(cell, received('air'))
  assert.equal(await crossWaterguard(open.args), true, 'a received dry opening remains reachable during owned replacement')
  assert.equal(open.clicks.length, 0)
})

test('the dry starter exposes every home service and keeps its exact stage after a durable reload', () => {
  const f = fixture(), origin = f.world.origin
  assert.equal(chestPairs(origin).length, 2)
  for (const name of NAMES) assert.equal(facility(f.world.getBlock, origin, name).state, 'standing', name)
  const house = { origin, operational: true, done: false, spawn: true }
  const loaded = loadHouseSync('received-home.json', { io: { readFileSync: () => JSON.stringify(houseDoc(house)) } })
  assert.deepEqual(loaded, house)
  for (const pair of chestPairs(origin)) f.world.set(pair[0].position, { known: false })
  assert.equal(facility(f.world.getBlock, loaded.origin, 'chest').state, 'unknown')
})

test('a starter built from nearby birch still has a verified usable wooden entrance', async () => {
  const f = fixture()
  for (const cell of f.layout.outer.step.expectedCells) f.world.set(cell.position, received('birch_door', model.propertiesFor(cell)))
  assert.equal(facility(f.world.getBlock, f.world.origin, 'entrance').state, 'standing')
  assert.equal(await openDoor(f.args), true)
  assert.deepEqual(f.clicks, [true, false])
})

test('temporary walls stay protected while the same origin reserves the full future footprint', () => {
  const f = fixture(), house = { origin: f.world.origin }, overlay = createHouseProtection(() => house)
  const wall = { x: house.origin.x + 2, y: house.origin.y + 1, z: house.origin.z + 7 }, final = { x: house.origin.x, y: house.origin.y + 1, z: house.origin.z }
  assert.equal(overlay(f.world.getBlock(wall.x, wall.y, wall.z), wall.x, wall.y, wall.z).natural, false)
  assert.equal(overlay(received('cobblestone'), final.x, final.y, final.z).natural, false)
  house.origin = { ...house.origin }
  delete house.origin.constructionStage
  assert.equal(overlay(received('cobblestone'), wall.x, wall.y, wall.z).natural, undefined, 'promotion invalidates the temporary-wall protection cache')
})

test('home storage uses the wooden door to reach a received yard chest only in daylight', async () => {
  const f = fixture(), origin = f.world.origin, outside = f.layout.outer.outside
  const chest = { x: Math.floor(outside.x) + 2, y: outside.y, z: Math.floor(outside.z) }
  f.world.set(chest, received('chest'))
  f.setFeet(f.layout.outer.inside)
  const clock = { name: 'minecraft:overworld', source: 'server_sync_world_clocks', time: 15000 }
  const ctx = { shared: { playerHouse: { origin, operational: true, done: false }, worldClocks: { overworld: clock } },
    getBlock: f.world.getBlock, getFeet: f.getFeet, cancelled: () => false, now: f.args.now, sleep: f.args.sleep,
    runtime: { hostiles: () => [] }, operations: { quarry: { travelStatus: () => ({ busy: false }) }, interactions: { useDoor: f.args.useDoor } },
    hands: { walk: f.args.walk, block: f.world.getBlock, feet: f.getFeet, approach: async () => false } }
  assert.equal(await approachHome(ctx, chest, { open: true }), false)
  assert.deepEqual(f.clicks, [])
  clock.time = 3000
  assert.equal(await approachHome(ctx, chest, { open: true }), true)
  assert.deepEqual(f.clicks, [true, false])
  assert.equal(waterguardInside(origin, f.getFeet()), false)
})

test('ordinary expedition home use reaches the starter furnace before iron exists', async () => {
  const f = fixture(), furnace = f.world.steps.find(step => step.item === 'furnace')
  const ctx = { shared: { playerHouse: { origin: f.world.origin, operational: true, done: false } }, getBlock: f.world.getBlock, getFeet: f.getFeet,
    cancelled: () => false, now: f.args.now, sleep: f.args.sleep, runtime: {},
    operations: { quarry: { travelStatus: () => ({ busy: false }) }, interactions: { useDoor: f.args.useDoor } },
    hands: { walk: f.args.walk, block: f.world.getBlock, feet: f.getFeet, useBlock: f.args.useBlock,
      approach: async target => { f.setFeet({ x: target.x + 0.5, y: target.y, z: target.z - 0.5 }); return true } } }
  assert.equal(await approachHome(ctx, furnace.position, { open: true }), true)
  assert.deepEqual(f.clicks, [true, false])
  assert.equal(waterguardRoom(f.world.origin, f.getFeet()), true)
})

test('during upgrade a received final entrance serves home use and exit while the durable starter marker remains', async () => {
  const w = waterguardWorld(), layout = accessLayout(w.origin), origin = { ...w.origin, constructionStage: 'starter' }, clicks = [], pending = []
  let feet = layout.outer.outside, clock = 1000
  const ctx = { shared: { playerHouse: { origin, operational: true }, playerWaterguard: { origin, starter: { upgrade: { started: true } } } },
    getBlock: w.getBlock, getFeet: () => feet, cancelled: () => false, now: () => clock,
    sleep: async ms => { clock += ms; for (const action of pending.splice(0)) { if (action.until <= clock) w.setOpen(action.step, false); else pending.push(action) } },
    runtime: { raw: () => ({ dimension: 'overworld' }) }, operations: { quarry: { travelStatus: () => ({ busy: false }) }, interactions: { useDoor: () => { throw Error('The old wooden door is gone') } } },
    hands: { block: w.getBlock, feet: () => feet, walk: async at => { feet = { ...at }; return true },
      approach: async at => { feet = { x: at.x + 0.5, y: at.y, z: at.z - 0.5 }; return true },
      useBlock: async request => {
        const door = [layout.inner, layout.outer].find(door => door.buttons.some(button => w.key(button.position) === w.key(request.position)))
        assert.ok(door, 'only received final-entrance buttons are used')
        clicks.push(request.position); w.setOpen(door.step, true); pending.push({ step: door.step, until: clock + 1000 }); return true
      } } }
  const furnace = w.steps.find(step => step.item === 'furnace')
  assert.equal(routingOrigin(ctx).constructionStage, undefined)
  assert.equal(await approachHome(ctx, furnace.position, { open: true }), true)
  assert.deepEqual(clicks, [layout.outer.buttons[0].position, layout.inner.buttons[1].position])
  assert.equal(ctx.shared.playerHouse.origin.constructionStage, 'starter')
  const home = enclosedHome(ctx)
  assert.equal(home.origin.constructionStage, undefined, 'outdoor gathering uses the same routing view')
  const access = { origin: home.origin, getBlock: w.getBlock, getFeet: ctx.getFeet, walk: ctx.hands.walk, useBlock: ctx.hands.useBlock, now: ctx.now, sleep: ctx.sleep }
  assert.equal(await leaveHouse({ house: routingHouse(ctx), ...access, door: options => openDoor({ ...access, ...options }) }), true)
  assert.equal(waterguardInside(w.origin, feet), false)
  assert.equal(ctx.shared.playerHouse.origin, origin, 'routing does not publish a premature final home')
  w.set({ ...layout.outer.step.position, y: layout.outer.step.position.y - 1 }, { known: false })
  assert.equal(routingOrigin(ctx), origin, 'an unknown final passage never authorizes the routing transition')
})
