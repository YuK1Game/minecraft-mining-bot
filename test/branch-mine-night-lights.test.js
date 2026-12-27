'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { inMain } = require('./helpers/branch-mine-table')
const { workAtNight } = require('../src/modes/mining/mine-night-work')
const { charge } = require('../src/modes/mining/mine-light-refill')
const night = require('../src/modes/mining/mine-night')

test('night charcoal keeps material for four logs and at least one more pick', () => {
  const logs = count => ({ name: 'minecraft:oak_log', count })
  assert.equal(charge([logs(5)], 5), null)
  assert.equal(charge([logs(12)], 2), null)
  assert.equal(charge([logs(8)], 10).amount, 3)
  assert.equal(charge([logs(8), { name: 'minecraft:oak_planks', count: 3 }], 10).amount, 4)
  assert.equal(charge([logs(8), { name: 'minecraft:warped_planks', count: 3 }], 10).fuel, undefined)
})

test('a ready stronghold recipe can use spare wood at night without taking a surface trip or bypassing an active vein', async t => {
  const { w, count, set, placed } = await inMain(t)
  const { ctx, branch } = w
  ctx.shared.expeditionStarterOnly = true
  ctx.memory.stage = 'stronghold'
  ctx.memory.stronghold = {}
  ctx.memory.goal = { key: 'stronghold' }
  branch.request = { layer: 'upper', requester: 'stronghold', resource: 'diamond', targetHeld: 2 }
  for (const [name, amount] of Object.entries({ crafting_table: 0, oak_log: 5, diamond_pickaxe: 1, stick: 1, diamond: 2 })) set(name, amount)
  const climbs = w.climbs.length
  night.hold(ctx)
  ctx.memory.stronghold.departed = true
  assert.equal(night.held(ctx)?.wait.code, 'DAWN')
  ctx.memory.stronghold.departed = false
  branch.vein = { closing: true }
  assert.equal(night.held(ctx)?.wait.code, 'DAWN')
  delete branch.vein
  assert.equal(night.held(ctx), null)
  for (let i = 0; i < 4 && !count('diamond_sword'); i++) await ctx.supplies.acquire('diamond_sword', 1)
  assert.equal(count('diamond_sword'), 1)
  assert.equal(count('diamond'), 0)
  assert.equal(placed.length, 1)
  assert.equal(w.climbs.length, climbs)
})

test('using the chest pair in a new diamond room does not interrupt mining, but the outpost still needs a replacement', async t => {
  const { w, set } = await inMain(t)
  const { ctx, branch } = w
  ctx.shared.expeditionStarterOnly = true
  ctx.memory.stage = 'stronghold'
  ctx.memory.stronghold = {}
  branch.request = { layer: 'upper', resource: 'diamond', requester: 'stronghold', targetHeld: 7 }
  set('ender_eye', 14)
  set('bed', 1)
  set('chest', 0)
  const calls = []
  let equipped = false
  ctx.supplies = {
    acquire: async (name, n) => { calls.push([name, n]); return { reason: 'replacing' } },
    prepare: async kind => { calls.push(kind); return { done: equipped, reason: 'mining' } }
  }
  const job = require('../src/modes/dragon-stronghold').createDragonStronghold(ctx)
  assert.equal((await job.step(ctx.memory)).reason, 'mining')
  assert.deepEqual(calls, ['end'])
  equipped = true
  assert.equal((await job.step(ctx.memory)).reason, 'replacing')
  assert.deepEqual(calls.at(-1), ['minecraft:chest', 2])
  assert.ok(!ctx.memory.stronghold.departed)
  set('chest', 2)
  await job.step(ctx.memory)
  assert.equal(ctx.memory.stronghold.departed, true)
})

test('the stronghold night shift crafts, smelts and recovers the furnace at the current level, then releases the same ore order', async t => {
  const { w, count, set } = await inMain(t)
  const { ctx, branch } = w
  ctx.memory.stage = 'stronghold'
  ctx.memory.stronghold = {}
  ctx.shared.expeditionStarterOnly = true
  ctx.runtime.hostiles = () => []
  branch.request = { resource: 'diamond', layer: 'lower', requester: 'stronghold', targetHeld: 3 }
  branch.refillTorches = true
  const request = structuredClone(branch.request), climbs = w.climbs.length
  for (const [name, amount] of Object.entries({ coal: 0, charcoal: 0, torch: 0, oak_log: 8, oak_planks: 0,
    furnace: 0, crafting_table: 1, cobblestone: 80, stone_sword: 1, stick: 10 })) set(name, amount)
  let receipt = false, fired = 0
  ctx.minePorts.house.smelt = async (at, input, qty, fuel, countFuel, output) => {
    fired++
    assert.equal(w.getBlock(at.x, at.y, at.z).name, 'minecraft:furnace')
    assert.deepEqual([input, qty, fuel, countFuel, output], ['minecraft:oak_log', 3, 'minecraft:oak_planks', 2, 'minecraft:charcoal'])
    if (receipt) {
      set('oak_log', count('oak_log') - qty)
      set('oak_planks', count('oak_planks') - countFuel)
      set('charcoal', qty)
    }
    return qty
  }
  const old = ctx.operations.playerWorkstations.recoverAt
  ctx.operations.playerWorkstations.recoverAt = async p => {
    if (w.getBlock(p.x, p.y, p.z).name !== 'minecraft:furnace') return old(p)
    assert.ok(receipt, 'no recovery before charcoal in the bag')
    w.put(p, 'air')
    w.give('furnace')
    return { phase: 'completed' }
  }
  night.hold(ctx)
  assert.equal(await workAtNight(ctx, { danger: true }), null)
  ctx.memory.stronghold.departed = true
  assert.equal(await workAtNight(ctx), null)
  ctx.memory.stronghold.departed = false
  w.inv.uncertain = true
  assert.equal(await workAtNight(ctx), null)
  w.inv.uncertain = false
  for (let i = 0; i < 6 && !fired; i++) await workAtNight(ctx)
  assert.equal(fired, 1, JSON.stringify(w.lines.slice(-5)))
  assert.equal(count('torch'), 0)
  assert.ok(branch.torchOven)
  receipt = true
  for (let i = 0; i < 4 && !count('torch'); i++) await workAtNight(ctx)
  assert.equal(count('torch'), 12)
  assert.equal(count('stick'), 7)
  assert.equal(count('oak_log'), 4)
  assert.equal(count('crafting_table'), 1)
  assert.equal(count('furnace'), 1)
  assert.equal(branch.torchOven, undefined)
  assert.equal(ctx.shared.mineNightHold, undefined)
  assert.deepEqual(branch.request, request)
  assert.equal(w.climbs.length, climbs)
})
