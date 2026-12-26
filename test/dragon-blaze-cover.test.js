'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { stepNether } = require('../src/modes/dragon-nether')
const { retrieve } = require('../src/modes/dragon-nether-route')

function scene () {
  const spawner = { x: 4, y: 60, z: 2 }
  const cells = new Map(), key = p => [p.x, p.y, p.z].join()
  const getBlock = (x, y, z) => {
    const override = cells.get([x, y, z].join())
    if (override === '?') return { known: false }
    const name = override ?? (x === 4 && y === 60 && z === 2 ? 'mob_spawner'
      : y < 60 || (x < 0 && (z !== 0 || y >= 62)) ? 'nether_brick' : 'air')
    return { name: 'minecraft:' + name, extra: [], known: true, boundingBox: name === 'air' ? 'empty' : 'block' }
  }
  const feet = { x: 0.5, y: 60, z: 0.5 }, dug = [], calls = []
  for (let x = -1; x >= -9; x--) for (const y of [60, 61]) dug.push([x, y, 0].join())
  const nether = { gate: { x: -100, y: 60, z: 0 }, fortress: { x: 2, y: 60, z: 1 }, sheltered: true,
    roundTrip: true, firstReturned: true, blazeSpawner: spawner, fortressTunnel: { dug, goal: { x: 2, z: 1 }, v: 4 } }
  const actors = [-4, 4].map((z, i) => ({ entityType: 'minecraft:blaze', kind: 'mob', hostile: true, distance: 6,
    positionKnown: true, dimension: 'nether', alive: true, runtimeId: String(i + 1), position: { x: 3.5, y: 60, z } }))
  const rod = { kind: 'item', name: 'minecraft:blaze_rod', dimension: 'nether', positionKnown: true, uniqueId: '20', count: 1,
    alive: true, distance: 3, position: { x: 3.5, y: 60, z: 0.5 } }
  const items = [{ name: 'minecraft:cooked_beef', count: 14 }, { name: 'minecraft:iron_sword', count: 1 }]
  const ctx = {
    memory: { stage: 'nether', nether }, shared: { expeditionStarterOnly: true }, getFeet: () => feet,
    where: () => ({ ...feet, y: feet.y + 1.62 }), cancelled: () => false, getBlock,
    hands: { walk: async p => { calls.push({ ...p }); Object.assign(feet, p); return true } },
    runtime: { raw: () => ({ dimension: 'nether', health: 19 }), inventory: () => ({ known: true, items }),
      host: () => ({ entities: { nearby: () => [...actors, rod] }, world: {} }) },
    supplies: { countPotion: () => 0 }
  }
  return { ctx, feet, actors, nether, rod, items, calls, cells, key }
}

test('two blazes covering a dropped rod send the hunt behind a received tunnel wall before pickup', async () => {
  const f = scene()
  const out = await stepNether(f.ctx)
  assert.equal(out.done, false)
  assert.match(out.reason, /射線/)
  assert.ok(f.feet.x < -0.5 && f.feet.z === 0.5, JSON.stringify(f.calls))
  assert.equal(f.items.some(item => item.name === 'minecraft:blaze_rod'), false)
  assert.equal(f.ctx.shared.gateRetreat, undefined)
})

test('a stand between two shooters is skipped until the field clears, without counting the rod', async () => {
  const f = scene()
  const guard = require('../src/modes/nether/blaze-cover').blazeCover(f.ctx, f.nether, f.actors)
  assert.equal(await retrieve(f.ctx, f.nether, [f.rod], guard), null)
  assert.deepEqual(f.calls, [])
  f.actors.length = 0
  const quiet = require('../src/modes/nether/blaze-cover').blazeCover(f.ctx, f.nether, f.actors)
  const got = await retrieve(f.ctx, f.nether, [f.rod], quiet)
  assert.equal(got.done, false)
  assert.equal(f.calls.length, 1)
})

test('an unprotected expedition with a rod already in the bag returns rather than chase another through crossfire', async () => {
  const f = scene()
  f.nether.banked = true
  f.items.push({ name: 'minecraft:blaze_rod', count: 1 })
  const out = await stepNether(f.ctx)
  assert.equal(f.nether.returning, 'secure_rods')
  assert.equal(out.done, false)
  assert.deepEqual(f.calls, [])
  assert.equal(f.nether.fortressReturn, undefined)
})

test('later trips without item retention bank each pair even in a lull', async () => {
  const f = scene()
  f.actors.length = 0
  f.nether.banked = true
  f.items.push({ name: 'minecraft:blaze_rod', count: 2 })
  const out = await stepNether(f.ctx)
  assert.equal(f.nether.returning, 'secure_rods')
  assert.equal(out.done, false)
})

test('unknown walls do not count as cover and a rejected retreat releases the combat hand', async () => {
  const { blazeCover } = require('../src/modes/nether/blaze-cover')
  const f = scene()
  const rear = { x: -5, y: 60, z: 0 }
  assert.equal(blazeCover(f.ctx, f.nether, f.actors).exposure(rear), 0)
  f.ctx.hands.walk = async () => false
  await blazeCover(f.ctx, f.nether, f.actors).retreat()
  assert.equal(f.ctx.shared.gateRetreat, undefined)
  for (let x = -6; x < 0; x++) for (let y = 60; y <= 62; y++) for (let z = -5; z <= 5; z++) {
    if (z) f.cells.set([x, y, z].join(), '?')
  }
  assert.equal(blazeCover(f.ctx, f.nether, f.actors).exposure(rear), 2)
})
