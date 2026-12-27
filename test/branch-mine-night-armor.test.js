'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { inMain } = require('./helpers/branch-mine-table')
const { nightArmor } = require('../src/modes/mining/mine-night-armor')

for (const refit of [false, true]) test(`a pending iron order can replenish a spent slab stack between two sections at night (rearm ${refit})`, async t => {
  const { w, set, count } = await inMain(t)
  const { ctx, branch } = w
  const night = require('../src/modes/mining/mine-night')
  ctx.memory.stage = 'nether'
  if (refit) {
    ctx.memory.recovery = { rearm: true, lootChecked: true, dimension: 'nether', gather: { name: 'iron_helmet', count: 1 } }
    ctx.memory.nether = { homeGate: { x: 2, y: 64, z: 2 }, roundTrip: true }
    ctx.memory.lastLife = { deathId: 1 }
    ctx.memory.lastDeath = { dimension: 'nether' }
    ctx.memory.lootRecovery = { dimension: 'overworld' }
  }
  branch.request = { resource: 'raw_iron', layer: 'upper', requester: 'nether', targetHeld: 17 }
  set('raw_iron', 9)
  set('cobblestone_slab', 0)
  set('crafting_table', 1)
  set('stone_sword', 1)
  set('cobblestone', 128)
  branch.storage.pairs = {}
  const climbs = w.climbs.length
  assert.equal(branch.segmentTask, undefined)
  assert.equal(night.hold(ctx).code, 'MINE_NIGHT_HOLD')
  if (refit) {
    assert.equal(night.held(ctx).wait.code, 'DAWN', 'do not take over a pending overworld pickup')
    ctx.memory.lootRecovery.dimension = 'nether'
  }
  assert.equal(night.held(ctx), null)
  night.hold(ctx)
  assert.equal(night.held(ctx).wait.code, 'DAWN')
  await ctx.minePorts.ensureSupplies(w.plan, { layer: 'upper', request: branch.request })
  assert.ok(count('cobblestone_slab') > 0)
  assert.equal(count('raw_iron'), 9)
  assert.equal(w.climbs.length, climbs)
})

test('a refit smelts one chestplate in a safe wall at night, checks the bag, recovers the empty furnace and equips it', async t => {
  const { w, count, set, placed } = await inMain(t)
  const { ctx, branch } = w, note = {}
  ctx.memory.stage = 'nether'
  ctx.memory.recovery = { rearm: true, lootChecked: true }
  ctx.shared.expeditionStarterOnly = true
  branch.request = { resource: 'raw_iron', layer: 'upper', requester: 'nether', targetHeld: 24 }
  const before = structuredClone(branch.request), climbs = w.climbs.length
  const worn = []
  ctx.runtime.armor = () => ({ known: true, worn })
  set('raw_iron', 12)
  set('coal', 3)
  set('cobblestone', 64)
  set('stone_sword', 1)
  let receipt = false
  ctx.minePorts.house.smelt = async (at, name, qty, fuel, n, output) => {
    assert.equal(w.getBlock(at.x, at.y, at.z).name, 'minecraft:furnace')
    assert.deepEqual([name, qty, fuel, n, output], ['minecraft:raw_iron', 8, 'minecraft:coal', 1, 'minecraft:iron_ingot'])
    if (receipt) { set('raw_iron', 4); set('coal', 2); set('iron_ingot', 8) }
    return 8
  }
  ctx.operations.armor = { equipBest: async () => {
    assert.equal(count('iron_chestplate'), 1)
    set('iron_chestplate', 0)
    worn.push({ name: 'minecraft:iron_chestplate', count: 1 })
  } }
  const old = ctx.operations.playerWorkstations.recoverAt
  ctx.operations.playerWorkstations.recoverAt = async p => {
    if (w.getBlock(p.x, p.y, p.z).name !== 'minecraft:furnace') return old(p)
    assert.ok(receipt)
    w.put(p, 'air')
    w.give('furnace')
    return { phase: 'completed' }
  }
  const run = (dayTime = 15500) => nightArmor(ctx, branch, 'upper', note, dayTime)
  assert.equal(await run(23000), null)
  w.inv.uncertain = true
  assert.equal(await run(), null)
  w.inv.uncertain = false
  for (let i = 0; i < 3; i++) await run()
  assert.equal(worn.length, 0)
  assert.equal(count('raw_iron'), 12)
  receipt = true
  for (let i = 0; i < 6 && !worn.length; i++) await run()
  assert.equal(worn[0]?.name, 'minecraft:iron_chestplate', JSON.stringify(w.lines.slice(-6)))
  assert.equal(count('raw_iron'), 4)
  assert.equal(count('furnace'), 1)
  assert.equal(count('crafting_table'), 1)
  assert.equal(placed.filter(p => p.name === 'minecraft:furnace').length, 1)
  assert.deepEqual(branch.request, before)
  assert.equal(w.climbs.length, climbs)
  assert.equal(await run(), null)
})
