'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { createMineWorld } = require('./helpers/branch-mine-world')
const { requestMine } = require('../src/modes/mining/mine-controller')
const { mineSteps, stepCells } = require('../src/modes/mining/mine-geometry')
const { depositMine } = require('../src/modes/mining/mine-stock')
const { createDragonSupplies } = require('../src/modes/dragon-supplies')

test('the production starter resumes its first cobblestone request through surface collection without commissioning a branch mine', async t => {
  const w = createMineWorld(t), { runWaterguard, progressOf } = require('../src/modes/house/waterguard-runtime')
  delete w.ctx.memory.early.mine
  Object.assign(w.ctx.shared, { waterguardAutoBuild: true, playerDiamondFirst: true })
  w.ctx.runtime.armor = () => ({ known: true, worn: [] })
  w.ctx.getInventory = () => w.inv
  w.ctx.walk = to => w.ctx.hands.walk(to)
  w.put({ x: 3, y: 70, z: 5 }, 'stone')
  w.put({ x: 3, y: 70, z: 6 }, 'stone')
  const state = progressOf(w.ctx)
  state.origin = { x: -30, y: 69, z: -4, rotation: 0, blueprint: state.blueprint }
  state.materialRequest = { name: 'cobblestone', target: 65, active: true }
  w.ctx.supplies = createDragonSupplies(w.ctx)
  for (let tick = 0; tick < 4 && state.materialRequest; tick++) assert.equal((await runWaterguard(w.ctx)).code, 'WATERGUARD_MATERIAL')
  assert.equal(state.materialRequest, undefined)
  assert.equal(w.ctx.waterguardGather, false)
  assert.equal(w.ctx.memory.early.mine, undefined)
  assert.equal(w.climbs.length, 0)
  assert.ok(w.digs.length)
  assert.ok(w.digs.every(dig => dig.target.y >= w.plan.shaft.topY - 1))
  assert.equal(w.items.filter(row => row.name === 'minecraft:cobblestone').reduce((sum, row) => sum + row.count, 0), 65)
})

test('construction stone uses actual surface receipts without adding an upper room to a diamond-only mine', async t => {
  const w = createMineWorld(t)
  w.branch.request = { resource: 'diamond', targetHeld: 3, layer: 'lower', delivered: true }
  w.ctx.waterguardGather = true
  w.ctx.walk = to => w.ctx.hands.walk(to)
  w.put({ x: 3, y: 70, z: 5 }, 'stone')
  w.put({ x: 3, y: 70, z: 6 }, 'stone')
  const before = JSON.stringify(w.branch)
  const supplier = createDragonSupplies(w.ctx)
  let out
  for (let i = 0; i < 4; i++) {
    out = await supplier.acquire('cobblestone', 65)
    if (out.done) break
  }
  assert.equal(out.done, true, JSON.stringify(out))
  assert.equal(JSON.stringify(w.branch), before, 'the lower request, plan and cursors remain exact')
  assert.ok(w.digs.length > 0)
  assert.ok(w.digs.every(dig => dig.target.y >= w.plan.shaft.topY - 1), 'only the exposed surface block, never the upper or lower mining layer')
  assert.equal(w.items.filter(row => row.name === 'minecraft:cobblestone').reduce((n, row) => n + row.count, 0), 65)
})

test('stored supply becomes delivered only after its actual chest withdrawal and received surface exit', async t => {
  const w = createMineWorld(t), section = mineSteps(w.plan, { layer: 'upper' }).filter(step => step.kind === 'main')[1]
  w.put(stepCells(w.plan, section).clear.findLast(p => p.y === 66), 'iron_ore')
  let out
  for (let i = 0; i < 40; i++) {
    out = await requestMine(w.ctx, { resource: 'raw_iron', targetHeld: 1 })
    if (out.done) break
    assert.ok(['partial', 'completed'].includes(out.result?.status), JSON.stringify(out))
  }
  assert.equal(out.done, true)
  assert.equal(w.branch.request.delivered, true)
  w.give('coal', 5)
  const deposit = await depositMine(w.ctx, w.branch, 'upper', { coal: 0 })
  assert.equal(deposit.code, 'MINE_CARGO_STORED')
  assert.equal(w.items.filter(row => row.name === 'minecraft:coal').reduce((n, row) => n + row.count, 0), 0)
  const digs = w.digs.length, opened = w.opened.length
  out = await requestMine(w.ctx, { resource: 'coal', targetHeld: 3 })
  assert.equal(out.done, true, JSON.stringify(out))
  assert.equal(w.digs.length, digs, 'the fulfilled chest stock causes no new excavation')
  assert.ok(w.opened.length > opened)
  assert.equal(w.feet().y, 70)
  assert.equal(w.saved.at(-1).branch.request.delivered, true)

  // An interrupted/corrected exit with enough held resource is still not a
  // delivered request. The same actual shaft resumes on the next receipt.
  w.setFeet(w.plan.shaft.landings.find(landing => landing.layer === 'upper').stand)
  w.proof(false)
  out = await requestMine(w.ctx, { resource: 'coal', targetHeld: 3 })
  assert.equal(out.done, false)
  assert.equal(w.branch.request.delivered, undefined)
  w.proof(true)
  out = await requestMine(w.ctx, { resource: 'coal', targetHeld: 3 })
  assert.equal(out.done, true, JSON.stringify(out))
  assert.equal(w.branch.request.delivered, true)
})
