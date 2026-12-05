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
    runtime: { raw: () => ({ dimension: 'overworld' }), inventory: () => ({ items: items.map(i => ({ ...i })) }) },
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
  return { ctx, count, stats: () => ({ digs, placed }) }
}

test('the gravel carried is set down beside the feet and dug again until a flint drops', async () => {
  const w = world({ gravel: 3, flintOn: 2 })
  assert.equal(await siftFlint(w.ctx), true)
  assert.equal(w.count('minecraft:flint'), 1)
  assert.deepEqual(w.stats(), { digs: 2, placed: 2 })
  assert.equal(w.count('minecraft:gravel'), 2)
})

test('no gravel, or no solid ground beside the feet: nothing is done here', async () => {
  assert.equal(await siftFlint(world({ gravel: 0 }).ctx), false)
  const sand = world({ around: 'sand' })
  assert.equal(await siftFlint(sand.ctx), false)
  assert.deepEqual(sand.stats(), { digs: 0, placed: 0 })
})
