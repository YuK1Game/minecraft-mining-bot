'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { inMain } = require('./helpers/branch-mine-table')
const { takeSupplies } = require('../src/modes/mining/mine-stock')
const { createMineTable } = require('../src/modes/mining/mine-table')

test('receiving slabs at home does not send the player down again for the same missing torches', async t => {
  const { w, set, count } = await inMain(t)
  const { ctx, branch } = w
  const read = needs => takeSupplies(ctx, branch, 'upper', needs, ctx.minePorts.storage)
  set('torch', 1)
  set('cobblestone_slab', 0)
  const first = await read({ torch: 32, cobblestone_slab: 128 })
  assert.equal(first.code, 'MINE_SUPPLY_CHESTS_READ')
  assert.equal(count('torch'), 1)
  const prior = w.opened.length
  assert.ok(prior > 0)
  w.setFeet(w.plan.shaft.approach)
  set('cobblestone_slab', 25)
  const climbs = w.climbs.length
  const next = { torch: 32, cobblestone_slab: 12 }
  assert.equal((await read(next)).code, 'MINE_SUPPLIES_PREVIOUSLY_CHECKED')
  assert.equal(w.opened.length, prior)
  assert.equal(w.climbs.length, climbs)
  assert.equal(count('torch'), 1)
  Object.assign(w.boxes.get('upper:supply')[0], { name: 'minecraft:torch', count: 31 })
  branch.storage.lastDeposit = { revision: 1, layer: 'upper' }
  assert.equal((await read(next)).code, 'MINE_SUPPLY_CHESTS_READ')
  assert.equal(count('torch'), 32)
  assert.ok(w.climbs.length > climbs)
})

test('a diamond order counts each already made chest separately from its pick handles', () => {
  const branch = { request: { resource: 'diamond', layer: 'lower', requester: 'stronghold' } }
  const chest = { name: 'minecraft:chest', count: 2 }
  const logs = { name: 'minecraft:oak_log', count: 2 }
  const items = [chest, logs, { name: 'minecraft:crafting_table', count: 1 }]
  const table = createMineTable({ shared: { expeditionStarterOnly: true }, memory: { early: { mine: { branch } } },
    runtime: { inventory: () => ({ known: true, items }) } })
  assert.equal(table.kit(), null)
  logs.count = 0
  assert.deepEqual(table.kit(), { name: 'log', amount: 2 })
  chest.count = 1
  assert.deepEqual(table.kit(), { name: 'log', amount: 4 })
  chest.count = 0
  assert.deepEqual(table.kit(), { name: 'log', amount: 6 })
})
