'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { provisionFood } = require('../src/modes/dragon-early-food')

function fixture (soil = 'minecraft:farmland') {
  let clock = 1000, cancelled = false, approachOk = false
  const calls = { approaches: 0, hunts: 0, equips: 0, uses: 0 }
  const origin = { x: 0, y: 64, z: 0 }, plot = { x: 12, y: 64, z: 0 }
  const items = [{ slot: 0, name: 'minecraft:wheat_seeds', count: 8 }, { slot: 1, name: 'minecraft:stone_hoe', count: 1 }]
  const target = { runtimeId: 'cow', name: 'minecraft:cow', position: { x: 3, y: 65, z: 0 } }
  const ctx = {
    shared: { playerHouse: { origin, done: true } }, memory: { early: { plots: [plot] } },
    runtime: { inventory: () => ({ known: true, items }), raw: () => ({ dimension: 'overworld', health: 8 }) },
    getFeet: () => ({ x: 1.5, y: 65, z: 0.5 }), cancelled: () => cancelled,
    signal: new AbortController().signal, now: () => clock,
    getBlock: (x, y, z) => ({ known: true, name: x === plot.x && y === plot.y && z === plot.z ? soil : 'minecraft:air' }),
    hands: { approach: async () => { calls.approaches++; return approachOk } },
    operations: {
      perception: { entities: () => [] },
      inventory: { equip: async slot => { calls.equips++; return { phase: 'completed', slot } } },
      interactions: { useDragonItem: async () => { calls.uses++ } },
      foraging: { preview: () => ({ ready: true, target }), execute: async () => { calls.hunts++; return { target, foodGained: 1 } }, stop () {} },
      quarry: { travelStatus: () => ({ busy: false }) }
    }
  }
  return { ctx, calls, plot, advance: ms => { clock += ms }, allowApproach: () => { approachOk = true }, cancel: () => { cancelled = true } }
}

for (const soil of ['minecraft:farmland', 'minecraft:grass_block']) {
  test(`food provisioning falls through to hunting after two unreachable farm approaches (${soil})`, async () => {
    const f = fixture(soil)
    await provisionFood(f.ctx, 6)
    assert.equal(f.calls.hunts, 0)
    await provisionFood(f.ctx, 6)
    await provisionFood(f.ctx, 6)
    assert.equal(f.calls.approaches, 2, 'the same failed farm does not monopolize food provisioning')
    assert.equal(f.calls.hunts, 2, 'another food source runs in the attempt that exhausts the farm route')
    assert.equal(f.calls.equips + f.calls.uses, 0)
    f.advance(5 * 60000 + 1)
    await provisionFood(f.ctx, 6)
    assert.equal(f.calls.approaches, 3, 'the existing five-minute farm retry window is retained')
  })
}

test('a successful farm approach clears its missed route without crediting a sent planting as food', async () => {
  const f = fixture()
  await provisionFood(f.ctx, 6)
  f.allowApproach()
  const result = await provisionFood(f.ctx, 6)
  assert.equal(f.calls.uses, 1)
  assert.equal(result.done, false)
  assert.equal(f.ctx.memory.early.harvestMiss?.[`${f.plot.x},${f.plot.y},${f.plot.z}`], undefined)
})

test('a restored food record retains the failed farm route and gives the next food source its turn', async () => {
  const f = fixture()
  await provisionFood(f.ctx, 6)
  f.ctx.memory = JSON.parse(JSON.stringify(f.ctx.memory))
  await provisionFood(f.ctx, 6)
  assert.equal(f.calls.approaches, 2)
  assert.equal(f.calls.hunts, 1)
})

test('cancelled farm approach neither records a failure nor starts another action', async () => {
  const f = fixture()
  f.ctx.hands.approach = async () => { f.cancel(); return false }
  await provisionFood(f.ctx, 6)
  assert.equal(f.ctx.memory.early.harvestMiss, undefined)
  assert.equal(f.calls.equips + f.calls.uses + f.calls.hunts, 0)
})
