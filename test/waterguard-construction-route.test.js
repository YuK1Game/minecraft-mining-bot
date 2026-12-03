'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { createMineWorld } = require('./helpers/branch-mine-world')
const model = require('../src/modes/house/waterguard-blueprint')
const { accessLayout } = require('../src/modes/house/waterguard-access')
const { createWaterguardApproach } = require('../src/modes/house/waterguard-approach')

// Navigation uses the real collision/path planner. The simulated peer
// supplies position receipts only after validating actual ladder geometry.
function fixture (t) {
  const w = createMineWorld(t), origin = { x: -30, y: 69, z: -4, rotation: 0, blueprint: model.ID }, prepared = model.plan(origin)
  for (const cell of prepared.cells) if (cell.local.y <= 4 || cell.shape === 'ladder' || cell.local.x === 15 && cell.local.y === 5 && cell.local.z === 9) {
    w.put(cell.position, cell.nativeItem.replace(/^minecraft:/, ''), model.propertiesFor(cell))
  }
  const layout = accessLayout(origin)
  w.ctx.house = { useBlock: async () => { throw new Error('the roof hatch has not been built yet') } }
  w.setFeet(layout.bottom)
  const approach = createWaterguardApproach(w.ctx, origin)
  return { w, origin, layout, approach, at: ([x, y, z]) => ({ x: origin.x + x, y: origin.y + y, z: origin.z + z }) }
}

test('after roofing over the temporary stairs, real navigation reaches the lower roof and ring by the received collar and descends', async t => {
  const f = fixture(t), ring = f.at([12.5, 5, 0.5]), lower = f.at([11.5, 4.5, 7.5])
  assert.equal(await f.approach.go(ring), true, JSON.stringify({ feet: f.w.feet(), climbs: f.w.climbs, why: f.w.ctx.hands.why() }))
  assert.ok(f.w.climbs.some(move => move.to.y === f.origin.y + 5), 'the covered stairs require the actual permanent ladder')
  assert.equal(await f.approach.go(lower), true)
  assert.equal(await f.approach.finish(), true, 'a construction budget may finish while standing on a lower roof slab')
  assert.ok(Math.abs(f.w.feet().y - f.layout.bottom.y) < 0.04)
  assert.ok(f.w.climbs.some(move => move.to.y === f.layout.bottom.y))
})

test('construction cannot treat a missing ladder receipt as access to the roof', async t => {
  const f = fixture(t), gap = model.transform([14, 3, 9], f.origin), read = f.w.ctx.getBlock
  f.w.ctx.getBlock = (x, y, z) => x === gap.x && y === gap.y && z === gap.z ? { known: false } : read(x, y, z)
  const move = f.w.ctx.runtime.mineLadderMove
  f.w.ctx.runtime.mineLadderMove = async request => {
    const { ladderPlan } = require('../src/movement/ladder-geometry')
    const { createPhysics } = require('../src/movement/physics')
    try { ladderPlan(request, f.w.ctx.getBlock, createPhysics({ world: { getBlock: f.w.ctx.getBlock } })) } catch { return { status: 'blocked', serverConfirmed: false } }
    return move(request)
  }
  const approach = createWaterguardApproach(f.w.ctx, f.origin)
  assert.equal(await approach.go(f.at([12.5, 5, 0.5])), false)
  assert.equal(f.w.climbs.length, 0)
  assert.equal(f.w.feet().y, f.layout.bottom.y)
})

test('dirt over every collar top is mined from the foot of the open shaft, and the ladder lands on a collar again', async t => {
  const f = fixture(t), lower = f.at([11.5, 4.5, 7.5]), mined = []
  // Live 2026-12-03 22:39 JST: the Bot's own dirt stood on all three collars, two of them two high.
  for (const [x, z, high] of [[14, 8, true], [13, 9, true], [14, 10, false]]) {
    f.w.put(f.at([x, 5, z]), 'dirt')
    if (high) f.w.put(f.at([x, 6, z]), 'dirt')
  }
  f.w.ctx.house.mine = async at => { mined.push(at); f.w.put(at, 'air'); return true }
  const ok = await f.approach.go(lower)
  assert.equal(ok, true, JSON.stringify({ feet: f.w.feet(), climbs: f.w.climbs, mined, why: f.w.ctx.hands.why() }))
  assert.ok(mined.length >= 1 && mined.every(at => at.expectedName === 'minecraft:dirt'))
  assert.ok(f.w.climbs.some(move => move.to.y === f.origin.y + 5))
})

test('the Bot\'s own dirt right over the hatch is mined before leaving the shaft (live 2026-12-04 00:00-00:08 JST)', async t => {
  const f = fixture(t), mined = [], hatch = f.layout.hatch.position, over = { x: hatch.x, y: hatch.y + 1, z: hatch.z }
  f.w.put(over, 'dirt')
  f.w.ctx.house.mine = async at => { mined.push(at); f.w.put(at, 'air'); return true }
  f.w.setFeet({ x: f.layout.column.x + 0.5, y: hatch.y - 0.49, z: f.layout.column.z + 0.5 })
  await f.approach.go(f.at([11.5, 4.5, 7.5]))
  assert.ok(mined.some(at => at.x === over.x && at.y === over.y && at.z === over.z && at.expectedName === 'minecraft:dirt'), JSON.stringify(mined))
})
