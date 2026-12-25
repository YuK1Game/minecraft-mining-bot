'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { createDigWorld } = require('./helpers/dig-world')
const { collect, unavailable } = require('../src/modes/dragon-supply-gather')
const { walkableCells } = require('../src/modes/player-drops')

// The woods around the initial plot: feet at 95, grass 94, dirt 93 and 92,
// and the first stone at 91. No exposed cliff or one-layer soil anywhere.
function woods (depth = 3) {
  const w = createDigWorld({ x0: 0, z0: 0, feet: { x: 0.5, y: 95, z: 0.5 }, rows: {}, legend: {} }, {
    outside: (x, y, z) => y > 95 ? 'air' : y === 95 ? (x % 3 ? 'leaf_litter' : 'air') : y === 94 ? 'grass_block' : y >= 95 - depth ? 'dirt' : 'stone',
    items: [{ slot: 0, name: 'minecraft:wooden_pickaxe', count: 1, durabilityKnown: true, durabilityRemaining: 59 }]
  })
  w.ctx.memory.early.waterguard = { origin: { x: -24, y: 95, z: -8, rotation: 0, blueprint: 'waterguard-storage-rooftop' }, starter: { ready: false } }
  return w
}

test('the starter collects local stone through three layers of soil and keeps a walk back', async () => {
  const w = woods(), skip = unavailable(w.ctx)
  const mine = w.ctx.hands.mine
  w.ctx.hands.mine = cell => {
    const feet = w.cell()
    assert.equal(skip(w.getBlock(cell.x, cell.y, cell.z), cell), false)
    assert.ok(cell.y >= 90)
    assert.ok(cell.x !== feet.x || cell.z !== feet.z)
    return mine(cell)
  }
  for (let i = 0; i < 40 && w.count('cobblestone') < 16; i++) {
    await collect(w.ctx, 'cobblestone')
    assert.ok(Math.hypot(w.cell().x, w.cell().z) < 16)
    assert.deepEqual(w.trips, [])
  }
  assert.ok(w.count('cobblestone') >= 16)
  const feet = w.ctx.getFeet()
  const cells = walkableCells({ ...feet, y: feet.y + 1.62 }, w.getBlock)
  assert.ok([...cells.values()].some(p => p.y === 95))
  assert.ok(await w.ctx.hands.walk({ x: 0.5, y: 95, z: 0.5 }))
})

test('stone access rejects unknown, wet, protected and isolated stone, and respects the surface depth limit', () => {
  const { findSteps } = require('../src/modes/stone-steps')
  const w = woods()
  const feet = w.ctx.getFeet(), reach = [w.cell()]
  const plan = (get = w.getBlock, skip = () => false, floor = 90) => findSteps(get, skip, reach, floor, feet)
  assert.ok(plan())
  assert.equal(plan(w.getBlock, () => true), null)
  assert.equal(plan(w.getBlock, () => false, 92), null)
  for (const obstacle of [{ known: false }, { known: true, name: 'minecraft:water' }, { ...w.getBlock(0, 92, 0), protected: true }]) {
    assert.equal(plan((x, y, z) => y === 92 ? obstacle : w.getBlock(x, y, z)), null)
  }
  assert.equal(plan((x, y, z) => y === 90 && Math.hypot(x, z) !== 5 ? w.getBlock(x, 93, z) : w.getBlock(x, y, z)), null)
})

test('a changed cell after approaching a stair prevents the cut', async () => {
  const { stoneSteps } = require('../src/modes/stone-steps')
  const w = woods(), { ctx } = w
  const entry = { x: 0, y: 95, z: 1 }
  const reach = new Map([[require('../src/movement/plan-cache').cellKey(0, 95, 1), entry]])
  const walk = ctx.hands.walk
  ctx.hands.walk = async to => {
    const reached = await walk(to)
    w.put(ctx.shared.stoneSteps.steps[0], 'water')
    return reached
  }
  assert.equal(await stoneSteps(ctx, { skip: () => false, reach, floor: 90 }), false)
  assert.deepEqual(w.minedNames, [])
  assert.equal(w.getBlock(1, 94, 1).name, 'minecraft:water')
})

test('an exhausted face releases a usable half-batch before the gathering walks away', async () => {
  const w = woods(8)
  w.ctx.shared.expeditionStarterOnly = true
  const batch = w.ctx.memory.early.waterguard.materialRequest = { name: 'cobblestone', target: 64, active: true, held: 34 }
  const inventory = w.ctx.runtime.inventory
  w.ctx.runtime.inventory = () => ({ known: true, items: [...inventory().items, { name: 'minecraft:cobblestone', count: 34, slot: 1 }] })
  await collect(w.ctx, 'cobblestone')
  assert.equal(batch.localExhaustedAtCount, 34)
  assert.deepEqual(w.trips, [])
  assert.deepEqual(w.cell(), { x: 0, y: 95, z: 0 })
})

test('preparing the first shaft can reuse the shallow quarry but cannot cut its planned ladder or supports', async () => {
  const w = woods(), { ctx } = w
  ctx.shared.expeditionStarterOnly = true
  ctx.memory.early.waterguard.starter.ready = true
  const shaft = { columns: [{ x: 3, z: 0 }], ladder: { x: 3, z: 0, support: { x: 3, z: 1 } }, topY: 95, bottomY: 48 }
  ctx.memory.early.mine = { branch: { request: { resource: 'raw_iron' }, plan: { shaft } } }
  ctx.mineSupplyWork = true
  await collect(ctx, 'cobblestone')
  assert.ok(ctx.shared.stoneSteps)
  for (const p of ctx.shared.stoneSteps.steps) assert.ok(!unavailable(ctx)(w.getBlock(p.x, p.y, p.z), p))
})
