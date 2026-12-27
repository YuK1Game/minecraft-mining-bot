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

for (const stage of ['early', 'stronghold']) test(`a progressive expedition diamond floor can start with one cargo pair and still expand on demand (${stage})`, t => {
  const w = fullSize(t)
  w.plan.schedule = { lower: 'progressive_v1' }
  w.branch.request.requester = stage
  const order = () => commissioningPlan(w.plan, 'lower', { branch: w.branch })
  assert.deepEqual(order().pairIds, ['lower:cargo-0'])
  assert.equal(needs(w).chest, 2)
  w.branch.storage = { targets: { lower: 2 } }
  assert.deepEqual(order().pairIds, ['lower:cargo-0', 'lower:cargo-1'])
  w.branch.storage = { pairs: { 'lower:cargo-1': {} }, supplyTargets: { lower: true } }
  assert.deepEqual(order().pairIds, ['lower:cargo-0', 'lower:cargo-1', 'lower:supply'])
})

test('an intermediate Nether iron refit starts with a cargo pair and keeps prior capacity requests', t => {
  const w = fullSize(t)
  const { extendMineGeometry } = require('../src/modes/mining/mine-geometry')
  const plan = extendMineGeometry(extendMineGeometry(w.plan, { lowerY: 6 }), { lowerY: 32, stacked: true, between: true })
  const layer = plan.layers.at(-1).id
  const request = { resource: 'raw_iron', requester: 'nether', layer, targetHeld: 20 }
  const branch = { plan, request, storage: {} }
  const commission = () => commissioningPlan(plan, layer, { branch })
  assert.equal(commission().limit, 1)
  assert.equal(supplyNeeds(plan, layer, { branch, inventory: w.inv, getBlock: () => ({ known: true, name: 'minecraft:stone' }) }).chest, 2)
  const wood = { name: 'minecraft:oak_log', count: 2 }, chest = { name: 'minecraft:chest', count: 0 }
  const table = require('../src/modes/mining/mine-table').createMineTable({
    shared: { expeditionStarterOnly: true }, memory: { early: { mine: { branch } } },
    runtime: { inventory: () => ({ known: true, items: [wood, chest,
      { name: 'minecraft:torch', count: 32 }, { name: 'minecraft:crafting_table', count: 1 }] }) }
  })
  assert.deepEqual(table.kit(), { name: 'log', amount: 6 })
  chest.count = 1
  assert.deepEqual(table.kit(), { name: 'log', amount: 4 })
  chest.count = 2
  assert.equal(table.kit(), null)
  request.requester = 'early'
  assert.equal(commission().limit, 2)
  request.requester = 'nether'
  branch.storage.targets = { [layer]: 3 }
  assert.equal(commission().limit, 3)
})

test('a few incidental surface items do not commission an extra supply box when there is already room underground', async t => {
  const w = fullSize(t)
  w.plan.schedule = { lower: 'progressive_v1' }
  w.branch.request.requester = 'early'
  w.give('slime_ball', 2)
  const deposit = freeSlots => w.ctx.minePorts.storage.deposit(w.plan, {
    layer: 'lower', freeSlots, drain: true, select: inv => inv.items.filter(i => i.name === 'minecraft:slime_ball')
  })
  const ready = await deposit(6)
  assert.equal(ready.code, 'MINE_CAPACITY_READY')
  assert.ok(!w.branch.storage?.supplyTargets?.lower)
  assert.equal((await deposit(32)).code, 'MINE_STORAGE_EXPANSION_REQUIRED')
  assert.equal(w.branch.storage.supplyTargets.lower, true)
})

test('the supply pair at the far end of a large room is built without five unused cargo pairs', async t => {
  const w = fullSize(t)
  for (let n = 0; n < 24 && !w.branch.lobbyReady?.lower; n++) await requestMine(w.ctx, { resource: 'diamond', targetHeld: 1 })
  const room = w.plan.storage.find(r => r.layer === 'lower')
  const order = () => commissioningPlan(w.plan, 'lower', { branch: w.branch })
  assert.equal(order().limit, 2)
  w.give('rotten_flesh', 3)
  const deposit = () => depositMine(w.ctx, w.branch, 'lower', constructionKeep(w.ctx, w.branch, 'lower', { waterguard: false }),
    { freeSlots: 2, drain: true, select: inv => inv.items.filter(i => i.name === 'minecraft:rotten_flesh' && i.count > 0) })
  const out = await deposit()
  assert.equal(out.code, 'MINE_STORAGE_EXPANSION_REQUIRED', JSON.stringify(out))
  assert.equal(out.remaining.pairs, 3)
  w.branch.storage = JSON.parse(JSON.stringify(w.branch.storage))
  assert.deepEqual(order().pairIds, ['lower:cargo-0', 'lower:cargo-1', 'lower:supply'])
  assert.equal(needs(w).chest, 2)
  // Older requests addressed the last pair by its 1-based position.
  delete w.branch.storage.supplyTargets
  w.branch.storage.targets = { lower: room.pairs.length }
  assert.equal(needs(w).chest, 2)
  w.give('chest', 2)
  assert.equal((await deposit()).code, 'MINE_CAPACITY_FREED')
  assert.equal(w.places.filter(p => p.name === 'minecraft:chest').length, 6)
  assert.equal(needs(w).chest, 0)
  assert.ok(w.boxes.get('lower:supply').some(s => s.name === 'minecraft:rotten_flesh' && s.count === 3))
  for (const pair of room.pairs.slice(0, 2)) for (const slot of w.boxes.get(pair.id)) Object.assign(slot, { known: true, name: 'minecraft:cobblestone', count: 64 })
  w.give('raw_iron', 3)
  const full = await depositMine(w.ctx, w.branch, 'lower', constructionKeep(w.ctx, w.branch, 'lower', { waterguard: false }))
  assert.equal(full.code, 'MINE_STORAGE_EXPANSION_REQUIRED')
  assert.deepEqual(order().pairIds, ['lower:cargo-0', 'lower:cargo-1', 'lower:cargo-2', 'lower:supply'])
  assert.equal(needs(w).chest, 2)
})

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
