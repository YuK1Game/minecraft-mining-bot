'use strict'

// Live 2026-12-05 10:49-11:00 JST: 24 gravel carried, arrows asking for flint, every dig a walk to new gravel.
const test = require('node:test')
const assert = require('node:assert/strict')
const { siftFlint } = require('../src/modes/flint-sift')

function world ({ gravel = 3, flintOn = 2, around = 'stone' } = {}) {
  const blocks = new Map(), items = [{ slot: 0, name: 'minecraft:iron_pickaxe', count: 1 }, { slot: 1, name: 'minecraft:gravel', count: gravel }]
  const get = (x, y, z) => blocks.get(`${x},${y},${z}`) ?? (y < 65 ? { known: true, name: `minecraft:${around}`, boundingBox: 'block' } : { known: true, name: 'minecraft:air', boundingBox: 'empty' })
  let digs = 0, placed = 0
  const count = name => items.filter(i => i.name === name).reduce((n, i) => n + i.count, 0)
  const take = name => { const i = items.find(i => i.name === name && i.count > 0); i.count--; if (!i.count) items.splice(items.indexOf(i), 1) }
  const give = name => { const i = items.find(i => i.name === name); if (i) i.count++; else items.push({ slot: 2 + items.length, name, count: 1 }) }
  const ctx = {
    now: () => 0, sleep: async () => {}, cancelled: () => false,
    getFeet: () => ({ x: 0.5, y: 65, z: 0.5 }), getBlock: get,
    runtime: { raw: () => ({ dimension: 'overworld' }), inventory: () => ({ known: true, items: items.map(i => ({ ...i })) }) },
    operations: { inventory: { equip: async () => {} }, interactions: { placeBlock: async ({ position, slot }) => {
      assert.equal(items.find(i => i.slot === slot)?.name, 'minecraft:gravel')
      take('minecraft:gravel'); placed++
      blocks.set(`${position.x},${position.y},${position.z}`, { known: true, name: 'minecraft:gravel', boundingBox: 'block', runtimeId: 7 })
    } } },
    hands: { mine: async p => {
      assert.equal(p.accessPreparation, 'quarry'); assert.equal(p.expectedName, 'minecraft:gravel')
      blocks.delete(`${p.x},${p.y},${p.z}`); digs++
      give(digs === flintOn ? 'minecraft:flint' : 'minecraft:gravel')
      return true
    } }
  }
  return { ctx, count, take, give, blocks, stats: () => ({ digs, placed }) }
}

test('a gravel placement blocked by leaf litter at the feet uses a clear line from a nearby stance', async () => {
  const w = world({ flintOn: 1 })
  w.blocks.set('0,65,0', { known: true, name: 'minecraft:leaf_litter', boundingBox: 'empty' })
  let feet = { x: 0.5, y: 65, z: 0.5 }
  w.ctx.getFeet = () => feet
  w.ctx.cells = () => new Map([['safe', { x: 2, y: 65, z: 0 }]])
  w.ctx.walk = async target => { feet = target; return true }
  const place = w.ctx.operations.interactions.placeBlock
  w.ctx.operations.interactions.placeBlock = async options => {
    if (feet.x === 0.5) throw Error('blocked by leaf litter')
    return place(options)
  }
  assert.equal(await siftFlint(w.ctx), true)
  assert.equal(feet.x, 2.5)
  assert.equal(w.count('minecraft:flint'), 1)
})

test('the gravel carried is set down beside the feet and dug again until a flint drops', async () => {
  const w = world({ gravel: 3, flintOn: 2 })
  assert.equal(await siftFlint(w.ctx), true)
  assert.equal(w.count('minecraft:flint'), 1)
  assert.deepEqual(w.stats(), { digs: 2, placed: 2 })
  assert.equal(w.count('minecraft:gravel'), 2)
})

test('a batch keeps sifting only up to the requested received gain and the same six-dig limit', async () => {
  const w = world({ gravel: 8, flintOn: 1 })
  const mine = w.ctx.hands.mine
  w.ctx.hands.mine = async p => {
    await mine(p)
    if (w.stats().digs > 1) { w.take('minecraft:gravel'); w.give('minecraft:flint') }
    return true
  }
  await siftFlint(w.ctx, { batch: 3 })
  assert.deepEqual(w.stats(), { digs: 3, placed: 3 })
  assert.equal(w.count('minecraft:flint'), 3)
  const unlucky = world({ gravel: 4, flintOn: 1 })
  await siftFlint(unlucky.ctx, { batch: 4 })
  assert.deepEqual(unlucky.stats(), { digs: 6, placed: 6 })
  assert.equal(unlucky.count('minecraft:flint'), 1)
})

test('no gravel, or no solid ground beside the feet: nothing is done here', async () => {
  assert.equal(await siftFlint(world({ gravel: 0 }).ctx), false)
  const sand = world({ around: 'sand' })
  assert.equal(await siftFlint(sand.ctx), false)
  assert.deepEqual(sand.stats(), { digs: 0, placed: 0 })
})

test('received air with two gravel still in the bag is not a pickup of the third', async () => {
  const w = world(), mine = w.ctx.hands.mine, place = w.ctx.operations.interactions.placeBlock
  let delayed = false, waits = 0
  w.ctx.hands.mine = async p => {
    await mine(p)
    if (w.stats().digs === 1) { w.take('minecraft:gravel'); delayed = true }
    return true
  }
  w.ctx.sleep = async () => {
    if (delayed && ++waits === 4) { w.give('minecraft:gravel'); delayed = false }
  }
  w.ctx.operations.interactions.placeBlock = async opts => {
    assert.equal(delayed, false)
    await place(opts)
  }
  assert.equal(await siftFlint(w.ctx), true)
  assert.deepEqual(w.stats(), { digs: 2, placed: 2 })
  assert.equal(waits, 4)
  assert.equal(w.count('minecraft:flint'), 1)
})

test('without a drop receipt no more gravel is spent, even when mining says it succeeded', async () => {
  const w = world(), mine = w.ctx.hands.mine
  w.ctx.hands.mine = async p => { await mine(p); w.take('minecraft:gravel'); return true }
  await siftFlint(w.ctx)
  assert.deepEqual(w.stats(), { digs: 1, placed: 1 })
  assert.equal(w.count('minecraft:flint'), 0)
})

test('no dig on unconfirmed consumption or uncertain bag, no placement from an unknown inventory', async () => {
  for (const issue of ['unchanged', 'uncertain', 'unknown', 'abort']) {
    const w = world(), place = w.ctx.operations.interactions.placeBlock
    if (issue === 'unknown') w.ctx.runtime.inventory = () => ({ known: false, items: [{ name: 'minecraft:gravel', count: 1, slot: 1 }] })
    w.ctx.operations.interactions.placeBlock = async opts => {
      await place(opts)
      if (issue === 'unchanged') w.give('minecraft:gravel')
      if (issue === 'uncertain') w.ctx.shared = { inventoryUncertain: true }
      if (issue === 'abort') w.ctx.cancelled = () => true
    }
    await siftFlint(w.ctx)
    assert.deepEqual(w.stats(), { digs: 0, placed: issue === 'unknown' ? 0 : 1 })
  }
})

test('skip the house, wet and unreceived sides before a dry neighbouring cell', async () => {
  const w = world({ flintOn: 1 })
  w.blocks.set('-2,65,0', { known: false })
  w.blocks.set('0,65,2', { known: true, name: 'minecraft:water' })
  let used
  const place = w.ctx.operations.interactions.placeBlock
  w.ctx.operations.interactions.placeBlock = async opts => { used = opts.position; await place(opts) }
  await siftFlint(w.ctx, { inside: p => p.x > 0 })
  assert.deepEqual(used, { x: 0, y: 65, z: -1 })
})

test('a nearby walkable stand can use carried gravel before looking for another deposit', async () => {
  const w = world({ flintOn: 1, around: 'sand' })
  for (const x of [2, 3]) w.blocks.set(x + ',64,0', { known: true, name: 'minecraft:stone', boundingBox: 'block' })
  w.ctx.cells = () => new Map([['2,65,0', { x: 2, y: 65, z: 0 }]])
  w.ctx.walk = async at => { w.ctx.getFeet = () => at; return true }
  assert.equal(await siftFlint(w.ctx), true)
  assert.deepEqual(w.ctx.getFeet(), { x: 2.5, y: 65, z: 0.5 })
  assert.equal(w.count('minecraft:flint'), 1)
})
