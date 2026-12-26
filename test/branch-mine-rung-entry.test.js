'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createMineWorld } = require('./helpers/branch-mine-world')
const { ensureShaft } = require('../src/modes/mining/mine-shaft')
const { reachLayer, walkLayer } = require('../src/modes/mining/mine-route')
const { requestMine } = require('../src/modes/mining/mine-controller')

test('a home reserve order goes down for recorded iron and accepts only the amount received from the actual chest', async t => {
  const w = createMineWorld(t)
  for (let i = 0; i < 30 && !w.branch.lobbyReady?.lower; i++) await requestMine(w.ctx, { resource: 'diamond', targetHeld: 3 })
  assert.ok(w.branch.lobbyReady.lower)
  const pair = w.plan.storage.find(room => room.layer === 'lower').pairs[0]
  const p = pair.positions[0]
  const slot = { slot: 0, known: true, name: 'minecraft:raw_iron', count: 16 }
  w.ctx.shared.playerChestMemory.seen.set([p.x, p.y, p.z].join(), [slot])
  w.boxes.get(pair.id)[0] = { ...slot, count: 12 }
  const digs = w.digs.length
  const out = await requestMine(w.ctx, { resource: 'raw_iron', targetHeld: 12, requester: 'home_reserve' })
  assert.equal(out.done, true, JSON.stringify(out))
  assert.equal(w.items.find(row => row.name === slot.name)?.count, 12)
  assert.equal(w.boxes.get(pair.id)[0].count, 0)
  assert.equal(w.digs.length, digs)
})

test('a room that repeatedly cannot be reached is skipped without marking its contents checked', t => {
  const w = createMineWorld(t)
  const { accessibleStock, noteStockRoute, stockIsChecked } = require('../src/modes/mining/mine-stock')
  w.branch.shaft = { landings: { lower: true } }
  w.branch.lobbyReady = { lower: true }
  const misses = []
  w.ctx.goal = { fail: task => misses.push(task), spent: task => misses.filter(m => m.target === task.target).length >= 3 }
  const available = () => accessibleStock(w.ctx, w.branch, 'lower')
  assert.ok(available())
  for (let n = 0; n < 3; n++) noteStockRoute(w.ctx, w.branch, 'lower', { code: 'MINE_CHEST_ACCESS_UNCONFIRMED' })
  assert.equal(available(), false)
  assert.equal(stockIsChecked(w.ctx, w.branch, 'lower'), false)
  w.branch.storage = { lastDeposit: { layer: 'lower', revision: 1 } }
  assert.ok(available())
})

test('a diamond refit picks up the iron for missing spares on the way up, never crediting a remembered chest', async t => {
  const w = createMineWorld(t)
  const { returnReserve } = require('../src/modes/mining/mine-return-fuel')
  for (let i = 0; i < 32 && !w.branch.lobbyReady?.upper; i++) await requestMine(w.ctx, { resource: 'raw_iron', targetHeld: 12 })
  const pair = w.plan.storage[0].pairs[0], p = pair.positions[0]
  const slot = { slot: 0, name: 'minecraft:raw_iron', count: 7, known: true }
  w.boxes.get(pair.id)[0] = { ...slot, count: 4 }
  w.ctx.shared.playerChestMemory.seen.set([p.x, p.y, p.z].join(), [slot])
  w.ctx.shared.expeditionStarterOnly = true
  w.ctx.memory.goal = { key: 'early.home_reserve' }
  w.ctx.memory.early.reserveAt = { x: 1, y: 71, z: 4 }
  w.branch.request = { layer: 'upper', requester: 'early', resource: 'diamond', targetHeld: 4 }
  w.ctx.runtime.armor = () => ({ known: true, worn: ['helmet','chestplate','leggings','boots'].map(piece => ({ name: 'minecraft:diamond_' + piece })),
    offhand: { name: 'minecraft:shield' } })
  const order = { ...w.branch.request }
  assert.equal(await returnReserve(w.ctx), null, 'no record of the reserve at home')
  w.ctx.shared.playerChestMemory.seen.set('1,71,4', Array.from({ length: 54 }, (_, slot) => ({ slot, known: true, count: 0 })))
  const out = await returnReserve(w.ctx)
  assert.match(out?.reason ?? '', /鉄の原石.*4個/)
  assert.equal(w.items.find(i => i.name === slot.name).count, 4)
  assert.equal(w.ctx.memory.early.reserveReady, undefined)
  assert.deepEqual(w.branch.request, order)

  // Enough iron now. The same trip can take the boot materials from
  // a known room, leaving any excess for the next visit.
  w.give('iron_ingot', 64)
  w.give('gold_ingot', 1)
  const gold = { slot: 0, name: 'minecraft:raw_gold', count: 5, known: true }
  w.boxes.get(pair.id)[0] = { ...gold }
  w.ctx.shared.playerChestMemory.seen.set([p.x, p.y, p.z].join(), [gold])
  const boots = await returnReserve(w.ctx)
  assert.match(boots?.reason ?? '', /金の原石.*3個/)
  assert.equal(w.boxes.get(pair.id)[0].count, 2)
  assert.equal(w.items.find(i => i.name === gold.name).count, 3)
  assert.equal(await returnReserve(w.ctx), null)
  assert.deepEqual(w.branch.request, order)
})

test('a reserve iron trip brings recorded fuel wood up the existing ladder after collecting all the ore', async t => {
  const w = createMineWorld(t)
  const { returnFuel } = require('../src/modes/mining/mine-return-fuel')
  for (let i = 0; i < 32 && !w.branch.lobbyReady?.upper; i++) await requestMine(w.ctx, { resource: 'raw_iron', targetHeld: 12 })
  assert.ok(w.branch.lobbyReady.upper)
  const pair = w.plan.storage[0].pairs[0], p = pair.positions[0]
  const slot = { slot: 0, name: 'minecraft:oak_log', count: 6, known: true }
  w.boxes.get(pair.id)[0] = { ...slot }
  w.ctx.shared.playerChestMemory.seen.set([p.x, p.y, p.z].join(), [slot])
  w.branch.request.requester = 'home_reserve'
  w.ctx.memory.early.reserveIron = { target: 12, rawTarget: 12 }
  assert.equal(await returnFuel(w.ctx), null)
  w.give('raw_iron', 12)
  const out = await returnFuel(w.ctx)
  assert.match(out?.reason ?? '', /原木.*6個/)
  assert.equal(w.boxes.get(pair.id)[0].count, 0)
  assert.equal(w.items.find(row => row.name === 'minecraft:oak_log')?.count, 6)
  assert.equal(await returnFuel(w.ctx), null)
})

for (const layer of ['upper', 'lower', 'direct']) test(`a rejoined player hanging beside a slab takes the ladder to ${layer} before walking`, async t => {
  const w = createMineWorld(t)
  for (const name of ['upper', 'lower']) assert.equal((await ensureShaft(w.ctx, w.branch, name)).code, 'MINE_SHAFT_READY')
  const shaft = w.plan.shaft, target = shaft.landings.find(l => l.layer === (layer === 'direct' ? 'upper' : layer))
  const hanging = { x: shaft.ladder.x + 0.6824817657, y: 65.371127, z: shaft.ladder.z + 0.4875 }
  const initial = w.climbs.length
  w.ctx.getFeet = () => w.climbs.length === initial ? { ...hanging } : w.feet()
  const out = layer === 'direct' ? await walkLayer(w.ctx, w.branch, 'upper', target.stand) : await reachLayer(w.ctx, w.branch, layer)
  assert.equal(out.serverConfirmed, true, JSON.stringify({ out, lines: w.lines.slice(-2) }))
  assert.ok(w.climbs.length > initial, 'a rung at the same Y is not a corridor cell')
  assert.deepEqual(w.climbs.at(-1).to, target.stand)
})
