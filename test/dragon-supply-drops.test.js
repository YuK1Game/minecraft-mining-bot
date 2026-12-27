'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { collect } = require('../src/modes/dragon-supply-gather')
const { pickUpStone } = require('../src/modes/dragon-stone-cover')
const { pickUpSupply, seekFlintDrops } = require('../src/modes/supply-drops')

function fixture (name = 'gravel') {
  const bag = { known: true, items: [] }, steps = []
  const drop = { kind: 'item', name: 'minecraft:' + name, dimension: 'overworld', alive: true, positionKnown: true, position: { x: 4.2, y: 80.1, z: 0.4 }, count: 1 }
  const ctx = {
    runtime: { raw: () => ({ dimension: 'overworld' }), inventory: () => bag },
    shared: {}, memory: {}, cancelled: () => false, now: () => 100000, sleep: async () => {},
    operations: { perception: { entities: () => [drop] } }, getFeet: () => ({ x: 0.5, y: 80, z: 0.5 }),
    getBlock: (x, y, z) => Math.abs(x) > 6 || Math.abs(z) > 3 ? { known: false }
      : { known: true, name: y < 80 ? 'minecraft:stone' : 'minecraft:air', boundingBox: y < 80 ? 'block' : 'empty' },
    hands: { walk: async p => { steps.push(p); bag.items.push({ slot: 0, name: drop.name, count: 1 }); return true } }
  }
  return { ctx, steps, bag, drop }
}

test('a flint request recovers loose flint or gravel on known ground before searching other deposits', async () => {
  for (const material of ['flint', 'gravel']) {
    const { ctx, steps, bag } = fixture(material)
    await collect(ctx, 'flint')
    assert.deepEqual(steps, [{ x: 4.5, y: 80, z: 0.5 }])
    assert.equal(bag.items[0].name, 'minecraft:' + material)
  }
})

test('walk and disappearance alone are insufficient, a repeated miss rests the drop location', async () => {
  const { ctx, steps } = fixture('flint')
  ctx.hands.walk = async p => { steps.push(p); return true }
  assert.equal(await pickUpSupply(ctx, 'flint'), false)
  assert.equal(await pickUpSupply(ctx, 'flint'), false)
  assert.equal(steps.length, 1)
})

test('a loose arrow is only collected from a known reachable cell without cancellation or recent disposal', async () => {
  for (const issue of ['ok', 'unknown', 'wet', 'cancelled', 'otherDimension', 'notAlive', 'discarded', 'combat', 'uncertain', 'bagChanged']) {
    const { ctx, steps, drop, bag } = fixture('arrow')
    if (issue === 'unknown') drop.positionKnown = false
    if (issue === 'wet') {
      const read = ctx.getBlock
      ctx.getBlock = (x, y, z) => x === 2 && y === 80 ? { known: true, name: 'minecraft:water', boundingBox: 'empty' } : read(x, y, z)
    }
    if (issue === 'otherDimension') drop.dimension = 'nether'
    if (issue === 'notAlive') drop.alive = false
    if (issue === 'cancelled') ctx.cancelled = () => true
    if (issue === 'combat') ctx.runtime.combatOwns = () => true
    if (issue === 'uncertain') ctx.shared.inventoryUncertain = true
    if (issue === 'discarded') ctx.shared.playerDiscards = [{ ...drop.position, names: [drop.name], until: 130000 }]
    if (issue === 'bagChanged') ctx.hands.walk = async p => { steps.push(p); bag.uncertain = true; bag.items.push({ name: drop.name, count: 2 }); return true }
    assert.equal(await pickUpSupply(ctx, 'arrow'), issue === 'ok', issue)
    assert.equal(steps.length, issue === 'ok' || issue === 'bagChanged' ? 1 : 0, issue)
  }
})

test('loose stone still uses a received cobblestone gain and leaves unrelated drops alone', async () => {
  assert.equal(await pickUpStone(fixture('cobblestone').ctx), true)
  assert.equal(await pickUpStone(fixture('gravel').ctx), false)
})

test('a fresh group of loose supplies can replace a blind trip once, without treating travel as a gain', async () => {
  const { ctx, drop, bag } = fixture('flint')
  let trips = 0
  const terrain = ctx.getBlock
  ctx.getBlock = (x, y, z) => terrain(x - 37, y, z)
  drop.position.x = 37.8
  drop.runtimeId = '17'
  ctx.travelTo = async ({ destination }, { until }) => {
    trips++
    assert.deepEqual(destination, { x: 37, z: 0 })
    assert.equal(until(), false)
    drop.alive = false
    assert.equal(until(), true)
    drop.alive = true
  }
  drop.updatedAt = -300000
  assert.equal(await seekFlintDrops(ctx), false)
  drop.updatedAt = new Date(ctx.now()).toISOString()
  assert.equal(await seekFlintDrops(ctx), true)
  assert.equal(await seekFlintDrops(ctx), false)
  assert.equal(trips, 1)
  assert.equal(bag.items.length, 0)
})

test('two soil layers above gravel need a supported way down and back after the cap is cleared', async () => {
  const { createDigWorld } = require('./helpers/dig-world')
  const w = createDigWorld({ x0: 0, z0: 0, feet: { x: 0.5, y: 64, z: 0.5 }, rows: {}, legend: {} }, {
    outside: (x, y, z) => x === 3 && y === 61 && z === 0 ? 'gravel' : y === 63 ? 'grass_block' : y < 63 ? 'dirt' : 'air'
  })
  for (let i = 0; i < 9 && !w.minedNames.includes('gravel'); i++) await collect(w.ctx, 'flint', { localOnly: true })
  assert.ok(w.minedNames.includes('gravel'), JSON.stringify(w.minedNames))
  assert.ok(w.minedNames.length <= 6)
  assert.ok(w.minedNames.every(n => ['dirt', 'grass_block', 'gravel'].includes(n)))
  assert.equal(w.count('flint'), 0)
  assert.equal(w.count('gravel'), 0, 'no grant by the peer')
  assert.equal(w.getBlock(0, 63, 0).name, 'minecraft:grass_block')
  assert.equal(await w.ctx.hands.walk({ x: 0.5, y: 64, z: 0.5 }), true)
  assert.deepEqual(w.trips, [])
})

test('the dry steps never dig beside water, into a reserved column or through a missing return floor', async () => {
  const { uncoverStone } = require('../src/modes/dragon-stone-cover')
  const { findCells } = require('../src/modes/dragon-supply-gather')
  const rested = { resting: () => false, miss: () => {}, reconsider: () => {} }
  for (const problem of ['water', 'unsupported', 'protected', 'unknown', 'shaft']) {
    const digs = []
    const ctx = { getFeet: () => ({ x: 0.5, y: 64, z: 0.5 }), cancelled: () => false,
      hands: { canMine: () => true, mine: async p => { digs.push(p); return false } },
      getBlock: (x, y, z) => {
        if (x === 2 && y === 62 && z === 0 && problem === 'unknown') return { known: false }
        let name = y < 64 ? 'dirt' : 'air'
        if (x === 3 && z === 0) name = y === 61 ? 'gravel' : y > 61 ? 'air' : name
        if (y === 63 && (x >= 4 || z !== 0)) name = 'stone'
        if (x === 2 && z === 1 && y === 62 && problem === 'water') name = 'water'
        if (x === 1 && z === 0 && y === 62 && problem === 'unsupported') name = 'air'
        return { known: true, name: 'minecraft:' + name, extra: [], boundingBox: ['air', 'water'].includes(name) ? 'empty' : 'block',
          protected: problem === 'protected' && x === 1 && z === 0 }
      } }
    if (problem === 'shaft') ctx.memory = { early: { mine: { branch: { plan: { shaft: { columns: [{ x: 1, z: 0 }] } } } } } }
    await uncoverStone(ctx, { findCells, rested, skip: () => false, gravel: true })
    assert.deepEqual(digs, [], problem)
  }
})

test('a shallow deposit becomes accessible by clearing only its known soil cover', async () => {
  const { createDigWorld } = require('./helpers/dig-world')
  const items = [{ slot: 0, name: 'minecraft:iron_pickaxe', count: 1, durabilityKnown: true, durabilityRemaining: 200 }]
  const w = createDigWorld({ x0: 0, z0: 0, feet: { x: 0.5, y: 64, z: 0.5 }, rows: {}, legend: {} }, {
    items,
    outside: (x, y, z) => x === 2 && y === 62 && z === 0 ? 'gravel' : y === 63 ? 'grass_block' : y < 63 ? 'dirt' : 'air'
  })
  // This fixture does not grant gravel on break. Simulate its pickup in the dug cell.
  const walk = w.ctx.walk
  w.ctx.walk = async p => {
    const result = await walk(p)
    if (w.cell().x === 2 && w.cell().y === 62 && w.cell().z === 0 && w.minedNames.includes('gravel')) {
      items.push({ slot: 8, name: 'minecraft:gravel', count: 1 })
    }
    return result
  }
  await collect(w.ctx, 'flint')
  assert.equal(w.getBlock(2, 63, 0).name, 'minecraft:air')
  assert.equal(w.getBlock(0, 63, 0).name, 'minecraft:grass_block')
  assert.equal(w.count('gravel'), 0)
  await collect(w.ctx, 'flint')
  assert.equal(w.getBlock(1, 63, 0).name, 'minecraft:air')
  assert.equal(w.count('gravel'), 0)
  await collect(w.ctx, 'flint')
  assert.equal(w.count('gravel'), 1)
  assert.equal(w.count('flint'), 0)
  assert.deepEqual(w.minedNames, ['grass_block', 'grass_block', 'gravel'])
  assert.deepEqual(w.trips, [])
})
