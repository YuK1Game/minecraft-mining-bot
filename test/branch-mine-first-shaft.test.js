'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { createMineSupplies } = require('../src/modes/mining/mine-supplies')

function firstShaft () {
  const plan = {
    id: 'first', schedule: { upper: 'progressive_v1' }, layers: [{ id: 'upper', y: 48 }],
    shaft: { topY: 90, bottomY: 48, columns: [{ x: 20, z: -32 }], ladder: { x: 20, z: -32, support: { x: 20, z: -33 } },
      landings: [{ layer: 'upper', y: 48, floor: [{ position: { x: 20, y: 47, z: -31 } }] }] },
    storage: [{ layer: 'upper', pairs: [] }]
  }
  const branch = { plan, request: { resource: 'raw_iron', targetHeld: 3, layer: 'upper' } }
  const bag = { ladder: 45, torch: 31, cobblestone: 22, cobblestone_slab: 2, crafting_table: 1, oak_log: 5 }
  const inventory = () => ({ known: true, items: Object.entries(bag).map(([name, count], slot) => ({ slot, name: 'minecraft:' + name, count })) })
  const cells = new Map(), requests = []
  const ctx = { shared: { expeditionStarterOnly: true }, memory: { stage: 'early', early: { mine: { branch } } },
    cancelled: () => false, getFeet: () => ({ x: 22.5, y: 96, z: -10.5 }),
    supplies: { acquire: async (...args) => { requests.push(args); return { done: false } } }, runtime: { inventory } }
  const actions = { inventory, block: p => cells.get([p.x, p.y, p.z].join()) ??
    (p.y >= 90 ? { known: true, name: 'minecraft:air', boundingBox: 'empty' } : { known: true, name: 'minecraft:stone', boundingBox: 'block' }),
  done: (code, evidence) => ({ code, evidence, serverConfirmed: true, status: 'completed' }) }
  const supplies = createMineSupplies(ctx, actions, {})
  return { run: (shaftOnly = true) => supplies.ensure(plan, { layer: 'upper', shaftOnly }), branch, cells, requests, ctx, bag }
}

test('the dry first shaft takes its landing slabs and filling reserve before building corridor stock', async () => {
  const f = firstShaft()
  const ready = await f.run()
  assert.equal(ready.code, 'MINE_SUPPLIES_READY')
  assert.equal(ready.evidence.needs.ladder, 44)
  assert.equal(ready.evidence.needs.cobblestone_slab, 2)
  assert.equal(ready.evidence.needs.cobblestone, 16)
  assert.deepEqual(f.requests, [])
  assert.notEqual((await f.run(false)).serverConfirmed, true)
  assert.equal(f.requests.at(-1)[0], 'cobblestone')
})

test('unknown, open or wet shaft walls, actual refills and missing reserves retain their supply checks', async () => {
  for (const cell of [{ known: false }, { known: true, name: 'minecraft:air' }, { known: true, name: 'minecraft:stone', boundingBox: 'block', extra: [{ name: 'minecraft:water' }] }]) {
    const f = firstShaft()
    f.cells.set('21,72,-32', cell)
    assert.notEqual((await f.run()).serverConfirmed, true)
    assert.deepEqual(f.requests, [['cobblestone', 88]])
  }
  for (const change of [f => { f.branch.refillCobblestone = true }, f => { f.bag.cobblestone = 15 }, f => { f.ctx.shared.expeditionStarterOnly = false }]) {
    const f = firstShaft()
    change(f)
    assert.notEqual((await f.run()).serverConfirmed, true)
    assert.equal(f.requests[0][0], 'cobblestone')
  }
})
