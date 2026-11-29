'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const pool = require('../src/modes/house/waterguard-water-pool')
const site = require('../src/modes/house/waterguard-site')
const { waterguardUsePlan, waterguardUseReceived } = require('../src/actions/waterguard-use')
const { received, key } = require('./helpers/waterguard-world')

function flat (level = 64) {
  const blocks = new Map(), stone = received('stone'), air = received('air')
  const getBlock = (x, y, z) => blocks.get(`${x},${y},${z}`) ?? (y < level ? stone : air)
  return { getBlock, blocks, set: (at, b) => blocks.set(key(at), b) }
}

test('the pool is dug in natural ground beside the plot, never on the plot or its rim', () => {
  const f = flat(), origin = { x: 0, y: 64, z: 0, blueprint: site.ID, rotation: 0 }
  const found = pool.poolSite(f.getBlock, origin)
  assert.ok(found)
  const b = site.siteBounds(origin)
  for (const c of found.cells) {
    assert.equal(c.y, 63, 'the pit is the top layer of the ground')
    assert.ok(c.x < b.minX - 1 || c.x > b.maxX + 1 || c.z < b.minZ - 1 || c.z > b.maxZ + 1, `${key(c)} stays off the plot`)
  }
  assert.equal(found.corners.length, 2)
  assert.notEqual(found.corners[0].x, found.corners[1].x)
  assert.notEqual(found.corners[0].z, found.corners[1].z)
})

test('a pit is not planned where its side wall is open or unreceived', () => {
  const f = flat(), origin = { x: 0, y: 64, z: 0, blueprint: site.ID, rotation: 0 }
  const first = pool.poolSite(f.getBlock, origin)
  const side = { x: first.cells[0].x - 1, y: first.cells[0].y, z: first.cells[0].z }
  f.set(side, received('air'))
  const second = pool.poolSite(f.getBlock, origin)
  assert.ok(second)
  assert.ok(!second.cells.some(c => key(c) === key(first.cells[0])), 'a leaking side moves the pit elsewhere')
})

test('the pool counts as made only when all four cells are received as source water', () => {
  const f = flat(), cells = [{ x: 30, y: 63, z: 30 }, { x: 31, y: 63, z: 30 }, { x: 30, y: 63, z: 31 }, { x: 31, y: 63, z: 31 }]
  const water = received('water', { liquid_depth: 0 })
  for (const c of cells.slice(0, 3)) f.set(c, water)
  assert.equal(pool.made(f.getBlock, { cells }), false)
  f.set(cells[3], water)
  assert.equal(pool.made(f.getBlock, { cells }), true)
})

test('pouring a water bucket clicks the top of the floor and is done only on a received source and an emptied bucket', () => {
  const f = flat(), target = { x: 30, y: 63, z: 30 }
  f.set(target, { ...received('air'), runtimeId: 1 })
  const raw = { network_id: 7, count: 1, stack_id: 5 }
  const inventory = { inventoryKnown: true, inventory: [{ slot: 0, name: 'minecraft:water_bucket', count: 1, stackId: 5 }] }
  const state = { dimension: 'overworld', inventory: { known: true }, position: { x: 30.5, y: 65.62, z: 31.5 } }
  const plan = waterguardUsePlan({ action: 'pour', position: target, slot: 0 }, { state, raw, inventory, world: { getBlock: f.getBlock }, lineOfSight: () => {} })
  assert.deepEqual(plan.clicked, { x: 30, y: 62, z: 30 })
  assert.equal(plan.face, 1)
  const request = { plan, useSourceReceipt: { raw: { network_id: 8, count: 1, stack_id: 5 } }, targetReceiptObserved: true }
  const after = { inventoryKnown: true, inventory: [{ slot: 0, name: 'minecraft:bucket', count: 1, stackId: 5 }] }
  assert.equal(waterguardUseReceived(request, { world: { getBlock: f.getBlock }, inventory: after, raw: { network_id: 8, count: 1, stack_id: 5 } }), false, 'still air: not done')
  f.set(target, { ...received('water', { liquid_depth: 0 }), runtimeId: 2 })
  assert.equal(waterguardUseReceived(request, { world: { getBlock: f.getBlock }, inventory: after, raw: { network_id: 8, count: 1, stack_id: 5 } }), true)
  f.set({ x: 31, y: 62, z: 30 }, { ...received('stone'), runtimeId: 3 })
  assert.throws(() => waterguardUsePlan({ action: 'pour', position: { x: 31, y: 62, z: 30 }, slot: 0 }, { state, raw, inventory, world: { getBlock: f.getBlock }, lineOfSight: () => {} }), /空いたマス/)
})

test('the pool is wanted only while the known water is far from the plot and two buckets are carried', () => {
  const origin = { x: 0, y: 64, z: 0, blueprint: site.ID, rotation: 0 }
  const items = list => ({ getInventory: () => ({ known: true, items: list }) })
  const two = [{ name: 'minecraft:bucket', count: 1 }, { name: 'minecraft:water_bucket', count: 1 }]
  assert.equal(pool.poolWanted(items(two), { origin, starter: { upgrade: { waterSource: { x: 60, y: 50, z: 8 } } } }), true)
  assert.equal(pool.poolWanted(items(two), { origin, starter: { upgrade: { waterSource: { x: 9, y: 63, z: 22 } } } }), false, 'water by the plot already')
  assert.equal(pool.poolWanted(items([{ name: 'minecraft:bucket', count: 1 }]), { origin, starter: { upgrade: { waterSource: { x: 60, y: 50, z: 8 } } } }), false, 'one bucket cannot start a pool')
  assert.equal(pool.poolWanted(items(two), { origin, starter: { upgrade: { waterSource: { x: 60, y: 50, z: 8 }, pool: { done: true } } } }), false)
})
