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
  f.set({ x: 30, y: 62, z: 30 }, { ...received('stone'), runtimeId: 9 })
  f.set({ x: 31, y: 62, z: 31 }, { ...received('stone'), runtimeId: 9 })
  const raw = { network_id: 7, count: 1, stack_id: 5 }
  const inventory = { inventoryKnown: true, inventory: [{ slot: 0, name: 'minecraft:water_bucket', count: 1, stackId: 5 }] }
  const state = { dimension: 'overworld', inventory: { known: true }, position: { x: 30.5, y: 65.62, z: 31.5 } }
  const plan = waterguardUsePlan({ action: 'pour', position: target, slot: 0 }, { state, raw, inventory, world: { getBlock: f.getBlock }, lineOfSight: () => {} })
  assert.deepEqual(plan.clicked, { x: 30, y: 62, z: 30 })
  assert.equal(plan.face, 1)
  // Live 2026-12-02 02:19 JST: sent with the empty cell's id, the server answered nothing.
  assert.equal(plan.blockRuntimeId, 9, 'the click names the floor it clicks')
  const request = { plan, useSourceReceipt: { raw: { network_id: 8, count: 1, stack_id: 5 } }, targetReceiptObserved: true }
  const after = { inventoryKnown: true, inventory: [{ slot: 0, name: 'minecraft:bucket', count: 1, stackId: 5 }] }
  assert.equal(waterguardUseReceived(request, { world: { getBlock: f.getBlock }, inventory: after, raw: { network_id: 8, count: 1, stack_id: 5 } }), false, 'still air: not done')
  f.set(target, { ...received('water', { liquid_depth: 0 }), runtimeId: 2 })
  assert.equal(waterguardUseReceived(request, { world: { getBlock: f.getBlock }, inventory: after, raw: { network_id: 8, count: 1, stack_id: 5 } }), true)
  f.set({ x: 31, y: 62, z: 30 }, { ...received('stone'), runtimeId: 3 })
  assert.throws(() => waterguardUsePlan({ action: 'pour', position: { x: 31, y: 62, z: 30 }, slot: 0 }, { state, raw, inventory, world: { getBlock: f.getBlock }, lineOfSight: () => {} }), /空いたマス/)
  // The first corner's water has flowed into the second: it is poured into all the same; a source is not.
  const second = { x: 31, y: 63, z: 31 }
  f.set(second, { ...received('water', { liquid_depth: 2 }), runtimeId: 4 })
  assert.deepEqual(waterguardUsePlan({ action: 'pour', position: second, slot: 0 }, { state, raw, inventory, world: { getBlock: f.getBlock }, lineOfSight: () => {} }).clicked, { x: 31, y: 62, z: 31 })
  f.set(second, { ...received('water', { liquid_depth: 0 }), runtimeId: 5 })
  assert.throws(() => waterguardUsePlan({ action: 'pour', position: second, slot: 0 }, { state, raw, inventory, world: { getBlock: f.getBlock }, lineOfSight: () => {} }), /空いたマス/)
})

test('the pool is wanted only while the known water is far from the plot and a bucket is carried', () => {
  const origin = { x: 0, y: 64, z: 0, blueprint: site.ID, rotation: 0 }
  const items = list => ({ getInventory: () => ({ known: true, items: list }) })
  const two = [{ name: 'minecraft:bucket', count: 1 }, { name: 'minecraft:water_bucket', count: 1 }]
  assert.equal(pool.poolWanted(items(two), { origin, starter: { upgrade: { waterSource: { x: 60, y: 50, z: 8 } } } }), true)
  assert.equal(pool.poolWanted(items(two), { origin, starter: { upgrade: { waterSource: { x: 9, y: 63, z: 22 } } } }), false, 'water by the plot already')
  // Live 2026-12-03 02:20-07:20 JST: water 15 m away horizontally but 6 blocks down a slope caused hundreds of slow climbs.
  assert.equal(pool.poolWanted(items(two), { origin, starter: { upgrade: { waterSource: { x: 9, y: 58, z: 22 } } } }), true, 'water far below the plot still warrants a level pool')
  // Live 2026-12-02 02:08 JST: the plan's one bucket, and the build began with its water 58 m off.
  assert.equal(pool.poolWanted(items([{ name: 'minecraft:water_bucket', count: 1 }]), { origin, starter: { upgrade: { waterSource: { x: 60, y: 50, z: 8 } } } }), true, 'one bucket makes it in two trips')
  assert.equal(pool.poolWanted(items([{ name: 'minecraft:cobblestone', count: 64 }]), { origin, starter: { upgrade: { waterSource: { x: 60, y: 50, z: 8 } } } }), false, 'no bucket, no pool')
  assert.equal(pool.poolWanted(items(two), { origin, starter: { upgrade: { waterSource: { x: 60, y: 50, z: 8 }, pool: { done: true } } } }), false)
})

// Live 2026-12-02 02:08 JST: the upgrade had begun without a pool; the first watering makes it.
test('before the build\'s first watering the pool is made, recorded as the water, and left after three failures', async () => {
  const origin = { x: 0, y: 64, z: 0, blueprint: site.ID, rotation: 0 }, f = flat()
  const logs = []
  const ctx = { getBlock: f.getBlock, getInventory: () => ({ known: true, items: [{ name: 'minecraft:water_bucket', count: 1 }] }), log: line => logs.push(line), cancelled: () => false }
  const state = { origin, failures: {}, starter: { upgrade: { started: true, waterSource: { x: 60, y: 50, z: 8 }, waterProof: { version: 1 } } } }
  const failed = await pool.poolBeforeWatering(ctx, state, async () => ({ status: 'blocked', code: 'WATERGUARD_WATER_SOURCE_UNREACHED' }))
  assert.equal(failed.made, false)
  assert.equal(state.failures['upgrade:pool'].tries, 1)
  let ran = null
  const made = await pool.poolBeforeWatering(ctx, state, async step => {
    ran = step
    for (const cell of step.cells) f.set(cell, received('water', { liquid_depth: 0 }))
    return { status: 'completed', serverConfirmed: true }
  })
  assert.equal(made.made, true)
  assert.equal(ran.kind, 'pool')
  assert.equal(ran.cells.length, 4)
  assert.deepEqual(state.starter.upgrade.waterSource, state.starter.upgrade.pool.corners[0])
  assert.equal(state.starter.upgrade.pool.done, true)
  assert.equal(state.starter.upgrade.waterProof, undefined)
  assert.equal(logs.filter(line => /無限水源（2×2）を作ります/.test(line)).length, 1, 'said once')
  assert.equal(await pool.poolBeforeWatering(ctx, state, async () => { throw new Error('not run again') }), null, 'made: the watering goes on')
  const spent = { origin, failures: { 'upgrade:pool': { tries: 3 } }, starter: { upgrade: { started: true, waterSource: { x: 60, y: 50, z: 8 } } } }
  assert.equal(await pool.poolBeforeWatering(ctx, spent, async () => { throw new Error('not run') }), null, 'three failures: the far water is used')
})

// Live 2026-12-02 02:42 JST: the pool lay made, its making had been counted failed three times, and the far water was used.
test('four received sources are taken as the pool even after its makings were given up', async () => {
  const origin = { x: 0, y: 64, z: 0, blueprint: site.ID, rotation: 0 }, f = flat()
  const found = pool.poolSite(f.getBlock, origin)
  for (const cell of found.cells) f.set(cell, received('water', { liquid_depth: 0 }))
  const ctx = { getBlock: f.getBlock, getInventory: () => ({ known: true, items: [{ name: 'minecraft:water_bucket', count: 1 }] }), log: () => {}, cancelled: () => false }
  const state = { origin, failures: { 'upgrade:pool': { tries: 3, code: 'WATERGUARD_POOL_UNCONFIRMED' } }, starter: { upgrade: { started: true, waterSource: { x: 60, y: 50, z: 8 }, pool: { ...found, said: true } } } }
  const out = await pool.poolBeforeWatering(ctx, state, async () => { throw new Error('nothing is run') })
  assert.equal(out.made, true)
  assert.equal(state.starter.upgrade.pool.done, true)
  assert.deepEqual(state.starter.upgrade.waterSource, found.corners[0])
  assert.equal(state.failures['upgrade:pool'], undefined)
})

test('a finished 2x2 pool whose received cells are drained is detected as broken and rebuilt', async () => {
  const origin = { x: 0, y: 64, z: 0, blueprint: site.ID, rotation: 0 }, f = flat()
  const found = pool.poolSite(f.getBlock, origin)
  for (const cell of found.cells) f.set(cell, received('air'))
  const ctx = { getBlock: f.getBlock, getInventory: () => ({ known: true, items: [{ name: 'minecraft:water_bucket', count: 1 }] }), log: () => {}, cancelled: () => false }
  const state = { origin, failures: {}, starter: { upgrade: { started: true, waterSource: found.corners[0], pool: { ...found, done: true, said: true } } } }
  let rebuilt = null
  const out = await pool.poolBeforeWatering(ctx, state, async step => {
    rebuilt = step
    for (const cell of step.cells) f.set(cell, received('water', { liquid_depth: 0 }))
    return { status: 'completed', serverConfirmed: true }
  })
  assert.equal(out.made, true)
  assert.equal(rebuilt.kind, 'pool')
  assert.equal(state.starter.upgrade.pool.done, true)
  assert.equal(await pool.poolBeforeWatering(ctx, state, async () => { throw new Error('not run again after rebuild') }), null)
})

test('poolBroken detects any received dry cell without treating unreceived cells as dry, and poolWanted stops once base is done', () => {
  const origin = { x: 0, y: 64, z: 0, blueprint: site.ID, rotation: 0 }, f = flat()
  const found = pool.poolSite(f.getBlock, origin)
  const unknown = { known: false }
  const partialGet = (x, y, z) => {
    if (x === found.cells[0].x && y === found.cells[0].y && z === found.cells[0].z) return received('air')
    if (found.cells.some(c => c.x === x && c.y === y && c.z === z)) return unknown
    return f.getBlock(x, y, z)
  }
  assert.equal(pool.poolBroken(partialGet, found), true, 'one received dry cell is enough to know the pool is broken')
  const allUnknown = (x, y, z) => found.cells.some(c => c.x === x && c.y === y && c.z === z) ? unknown : f.getBlock(x, y, z)
  assert.equal(pool.poolBroken(allUnknown, found), false, 'unreceived cells alone are never treated as dry')
  f.set(found.corners[0], received('water', { liquid_depth: 0 }))
  f.set(found.corners[1], received('air'))
  assert.equal(pool.poolWaterNeeded(f.getBlock, found), 1, 'only the unpoured corner still needs a water bucket')
  const ctx = { getBlock: f.getBlock, getInventory: () => ({ known: true, items: [{ name: 'minecraft:bucket', count: 2 }] }) }
  assert.equal(pool.poolWanted(ctx, { origin, done: true, starter: { upgrade: { waterSource: { x: 60, y: 50, z: 8 } } } }), false, 'completed base does not rebuild the pool')
  assert.equal(pool.poolWanted(ctx, { origin, done: false, starter: { upgrade: { waterSource: found.corners[1] } } }), true, 'a nearby remembered waterSource that is received dry still wants a pool')
  const step = pool.poolStep(ctx, { origin, done: false, failures: {}, starter: { upgrade: {} } })
  assert.equal(step?.kind, 'pool', 'an empty-bucket state with no remembered waterSource still produces a pool step')
})
