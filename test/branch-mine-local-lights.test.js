'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { inMain, NIGHT } = require('./helpers/branch-mine-table')

test('a refit with a full chest pair uses a small local charcoal batch and still has a pick handle', async t => {
  const { w, count, set } = await inMain(t)
  const { ctx, branch, plan } = w
  ctx.shared.expeditionStarterOnly = true
  ctx.shared.worldClocks = { overworld: { ...NIGHT.overworld, time: 3 * 24000 + 1600 } }
  ctx.memory.stage = 'stronghold'
  ctx.memory.stronghold = {}
  ctx.runtime.hostiles = () => []
  const request = branch.request = { requester: 'stronghold', layer: 'upper', resource: 'diamond', targetHeld: 3 }
  for (const [name, amount] of Object.entries({ torch: 7, chest: 2, oak_log: 2, oak_planks: 2, stick: 0,
    cobblestone: 44, cobblestone_slab: 30, crafting_table: 1, furnace: 0, coal: 0, charcoal: 0 })) set(name, amount)
  const ensure = () => ctx.minePorts.ensureSupplies(plan, { layer: 'upper', request })
  const climbs = w.climbs.length
  let fired = 0
  ctx.minePorts.house.smelt = async (p, input, amount, fuel, cost, result) => {
    fired++
    assert.equal(w.getBlock(p.x, p.y, p.z).name, 'minecraft:furnace')
    assert.deepEqual([input, amount, fuel, cost, result], ['minecraft:oak_log', 1, 'minecraft:oak_planks', 1, 'minecraft:charcoal'])
    set('oak_log', count('oak_log') - amount)
    set('oak_planks', count('oak_planks') - cost)
    set('charcoal', amount)
    return amount
  }
  const recover = ctx.operations.playerWorkstations.recoverAt
  ctx.operations.playerWorkstations.recoverAt = async p => {
    if (w.getBlock(p.x, p.y, p.z).name !== 'minecraft:furnace') return recover(p)
    w.put(p, 'air')
    w.give('furnace')
    return { phase: 'completed' }
  }
  const results = []
  for (let i = 0; i < 9 && count('torch') < 8 && w.climbs.length === climbs; i++) {
    const out = await ensure()
    results.push([out.code, out.detail])
  }
  assert.equal(fired, 1, JSON.stringify(results))
  assert.equal(count('torch'), 11)
  assert.ok(count('stick') >= 2)
  assert.equal(count('chest'), 2)
  assert.equal(count('furnace'), 1)
  assert.equal(w.climbs.length, climbs)
  assert.equal(branch.torchOven, undefined)
  assert.equal((await ensure()).code, 'MINE_SUPPLIES_READY')
})
