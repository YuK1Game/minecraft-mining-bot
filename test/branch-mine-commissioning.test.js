'use strict'

const test = require('node:test'), assert = require('node:assert/strict')
const { createMineWorld } = require('./helpers/branch-mine-world')
const { createMineGeometry } = require('../src/modes/mining/mine-geometry')
const { createMineState } = require('../src/modes/mining/mine-state')
const { requestMine } = require('../src/modes/mining/mine-controller')
const { constructionKeep } = require('../src/modes/mining/mine-carry')
const { supplyNeeds, builtWork } = require('../src/modes/mining/mine-needs')
const { commissioningPlan } = require('../src/modes/mining/mine-commissioning')
const { depositMine } = require('../src/modes/mining/mine-stock')

function fullSize (t) {
  const w = createMineWorld(t)
  const plan = createMineGeometry({ scope: w.plan.scope, anchor: { x: 0, z: 0 }, width: 128, length: 128, surfaceY: 70, upperY: 66, lowerY: 60 })
  for (const name of Object.keys(w.plan)) delete w.plan[name]
  Object.assign(w.plan, plan)
  w.branch.progress = Object.fromEntries(plan.layers.map(layer => [layer.id, createMineState(plan, { layer: layer.id })]))
  w.branch.request = { resource: 'diamond', targetHeld: 1, layer: 'lower' }
  w.items.find(item => item.name === 'minecraft:chest').count = 4
  w.setFeet(w.plan.shaft.approach)
  return w
}

const needs = w => supplyNeeds(w.plan, 'lower', { inventory: w.inv, getBlock: p => w.getBlock(p.x, p.y, p.z), built: builtWork(w.branch), branch: w.branch })

test('a 128x128 diamond request prepares and reserves four chests, builds only its two received pairs, then expands full cargo by one pair', async t => {
  const w = fullSize(t), gathers = []
  w.ctx.supplies.acquire = async (...args) => { gathers.push(args); return { done: false } }
  assert.equal(w.plan.storage[0].pairs.length, 8); assert.equal(w.plan.storage[1].pairs.length, 8)
  assert.equal(needs(w).chest, 4)
  assert.equal(constructionKeep(w.ctx, w.branch, 'lower', { waterguard: false }).chest, 4)
  const legacy = supplyNeeds(w.plan, 'lower', { inventory: w.inv, getBlock: () => ({ known: false }) })
  assert.equal(legacy.chest, 32, 'the old complete two-room budget is kept only for legacy non-diamond requests')
  let out
  for (let n = 0; n < 24 && !w.branch.lobbyReady?.lower; n++) {
    out = await requestMine(w.ctx, { resource: 'diamond', targetHeld: 1 })
    assert.ok(['partial', 'completed'].includes(out.result?.status), JSON.stringify({ n, out }))
  }
  assert.ok(w.branch.lobbyReady?.lower, JSON.stringify(out))
  assert.deepEqual(gathers, [], 'no wood gathering for unrelated upper or future lower pairs')
  assert.equal(w.branch.progress.upper.cursor, 0)
  assert.equal(Object.keys(w.branch.storage.pairs).length, 2)
  assert.equal(w.places.filter(row => row.name === 'minecraft:chest').length, 4)
  assert.equal(needs(w).chest, 0)
  assert.equal(constructionKeep(w.ctx, w.branch, 'lower', { waterguard: false }).chest ?? 0, 0)
  const room = w.plan.storage.find(room => room.layer === 'lower')
  for (const pair of room.pairs.slice(0, 2)) {
    const slots = w.boxes.get(pair.id)
    for (const slot of slots) Object.assign(slot, { known: true, name: 'minecraft:cobblestone', count: 64 })
  }
  w.give('raw_iron', 3)
  const full = await depositMine(w.ctx, w.branch, 'lower', constructionKeep(w.ctx, w.branch, 'lower', { waterguard: false }))
  assert.equal(full.code, 'MINE_STORAGE_EXPANSION_REQUIRED', JSON.stringify(full))
  assert.equal(w.branch.storage.targets.lower, 3)
  assert.equal(commissioningPlan(w.plan, 'lower', { branch: w.branch }).limit, 3)
  assert.equal(needs(w).chest, 2)
  assert.equal(constructionKeep(w.ctx, w.branch, 'lower', { waterguard: false }).chest, 2)
  const saved = JSON.parse(JSON.stringify(w.branch.storage))
  w.branch.storage = saved // durable targets survive a reload
  w.give('chest', 2)
  const stored = await depositMine(w.ctx, w.branch, 'lower', constructionKeep(w.ctx, w.branch, 'lower', { waterguard: false }))
  assert.equal(stored.code, 'MINE_CARGO_STORED', JSON.stringify(stored))
  assert.equal(stored.serverConfirmed, true)
  assert.equal(Object.keys(w.branch.storage.pairs).length, 3)
  assert.equal(w.places.filter(row => row.name === 'minecraft:chest').length, 6)
  assert.equal(needs(w).chest, 0)
  assert.equal(w.items.filter(item => item.name === 'minecraft:raw_iron').reduce((n, item) => n + item.count, 0), 0)
  assert.equal(w.boxes.get(room.pairs[2].id).filter(item => item.name === 'minecraft:raw_iron').reduce((n, item) => n + item.count, 0), 3)
  assert.equal(w.plan.site.width, 128); assert.equal(w.plan.site.length, 128)
})
