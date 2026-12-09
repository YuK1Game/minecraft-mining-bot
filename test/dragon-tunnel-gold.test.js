'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { goldBeside, mineGoldBeside, ORE, ENOUGH } = require('../src/modes/nether/tunnel-gold')
const { tunnelStep, cellIssue, TUNNEL_Y } = require('../src/modes/nether/fortress-tunnel')
const { ingotsFromNuggets, REST_MS } = require('../src/modes/gold-nuggets')

const rock = { known: true, name: 'minecraft:netherrack', boundingBox: 'block', extra: [] }
const air = { known: true, name: 'minecraft:air', boundingBox: 'empty', extra: [] }
const lava = { known: true, name: 'minecraft:lava', boundingBox: 'empty', extra: [] }
const gold = { known: true, name: ORE, boundingBox: 'block', extra: [] }

function world (special = {}) {
  const set = new Map(Object.entries(special))
  return { set, getBlock: (x, y, z) => set.get(`${x},${y},${z}`) ?? rock }
}
const at = { x: 0, y: 40, z: 0 }
const body = { '0,40,0': air, '0,41,0': air }

test('gold ore beside the feet, beside the head and over the head is found; the floor and ore a step away are not', () => {
  for (const cell of ['1,40,0', '0,40,-1', '-1,41,0', '0,42,0']) {
    const w = world({ ...body, [cell]: gold })
    const found = goldBeside(w.getBlock, at, new Set(), cellIssue)
    assert.equal(found && `${found.x},${found.y},${found.z}`, cell)
  }
  for (const cell of ['0,39,0', '2,40,0', '1,42,0', '1,39,0']) {
    const w = world({ ...body, [cell]: gold })
    assert.equal(goldBeside(w.getBlock, at, new Set(), cellIssue), null, cell)
  }
})

test('ore with lava, unreceived rock or a cave behind it is left and not asked about again', () => {
  for (const behind of [lava, { known: false }, air]) {
    const w = world({ ...body, '1,40,0': gold, '2,40,0': behind })
    const skipped = new Set()
    assert.equal(goldBeside(w.getBlock, at, skipped, cellIssue), null)
    assert.deepEqual([...skipped], ['1,40,0'])
  }
})

function bot (w, { nuggets = 0, mineOk = true } = {}) {
  const mined = [], logs = []
  const ctx = {
    getBlock: w.getBlock,
    log: line => logs.push(line),
    // A pickaxe is carried: with none the hands take for rock the tunnel goes back for one (dig-tool.js `noPickFor`).
    runtime: { inventory: () => ({ items: [{ slot: 0, name: 'minecraft:stone_pickaxe', count: 1, durabilityKnown: true, durabilityRemaining: 100 }, ...(nuggets ? [{ slot: 1, name: 'minecraft:gold_nugget', count: nuggets }] : [])] }) },
    hands: { canMine: () => true, pick: async () => true, mine: async p => { if (!mineOk) return false; mined.push(p); w.set.set(`${p.x},${p.y},${p.z}`, air); return true } }
  }
  return { ctx, mined, logs }
}
const pending = reason => ({ done: false, reason })

test('the ore beside the Bot is mined once and counted on the plan', async () => {
  const w = world({ ...body, '1,40,0': gold })
  const { ctx, mined, logs } = bot(w)
  const plan = {}
  const out = await mineGoldBeside(ctx, plan, at, { cellIssue, pending })
  assert.equal(out.done, false)
  assert.deepEqual(mined, [{ x: 1, y: 40, z: 0 }])
  assert.equal(plan.goldTaken, 1)
  assert.equal(logs.length, 1)
  assert.equal(await mineGoldBeside(ctx, plan, at, { cellIssue, pending }), null)
})

test('a refused dig is not tried again from the same cell, and a bag with enough nuggets takes no more', async () => {
  const w = world({ ...body, '1,40,0': gold })
  const refusedBot = bot(w, { mineOk: false })
  const plan = {}
  assert.equal(await mineGoldBeside(refusedBot.ctx, plan, at, { cellIssue, pending }), null)
  assert.deepEqual(plan.goldSkipped, ['1,40,0'])
  refusedBot.ctx.hands.mine = async () => { throw new Error('asked again') }
  assert.equal(await mineGoldBeside(refusedBot.ctx, plan, at, { cellIssue, pending }), null)

  const full = bot(world({ ...body, '1,40,0': gold }), { nuggets: ENOUGH })
  assert.equal(await mineGoldBeside(full.ctx, {}, at, { cellIssue, pending }), null)
  assert.equal(full.mined.length, 0)
})

test('the tunnel takes the gold in its wall and then goes on toward its goal', async () => {
  const special = { [`0,${TUNNEL_Y},0`]: air, [`0,${TUNNEL_Y + 1},0`]: air, [`0,${TUNNEL_Y},1`]: gold }
  const w = world(special)
  const { ctx, mined } = bot(w)
  let feet = { x: 0, y: TUNNEL_Y, z: 0 }
  const nether = {}
  const ports = { pending, walk: async p => { feet = { ...p }; return true }, recordStep: () => {} }
  const first = await tunnelStep(ctx, nether, feet, { x: 200, z: 0 }, ports)
  assert.match(first.reason, /金鉱石/)
  assert.deepEqual(mined[0], { x: 0, y: TUNNEL_Y, z: 1 })
  assert.deepEqual(feet, { x: 0, y: TUNNEL_Y, z: 0 })
  for (let i = 0; i < 6; i++) await tunnelStep(ctx, nether, feet, { x: 200, z: 0 }, ports)
  assert.ok(feet.x > 0, JSON.stringify(feet))
  assert.equal(nether.fortressTunnel.goldTaken, 1)
})

function smith ({ nuggets = 0, ingots = 0, stored = 0, craftOk = true, table = { x: 1, y: 64, z: 1 }, fetchOk = true } = {}) {
  const bag = { gold_nugget: nuggets, gold_ingot: ingots }
  const calls = { fetch: [], craft: 0 }, logs = []
  let clock = 1000000
  const ctx = { shared: {}, now: () => clock, log: line => logs.push(line) }
  const ports = {
    held: name => bag[name] ?? 0,
    banked: () => stored,
    takeStored: async (item, count) => { calls.fetch.push([item, count]); if (!fetchOk) return null; const got = Math.min(stored, count - bag.gold_nugget); bag.gold_nugget += got; stored -= got; return { done: false, reason: 'fetched' } },
    station: async () => table,
    bench: { craftAtTable: async (_, output) => { calls.craft++; if (!craftOk) return false; bag.gold_nugget -= 9; bag.gold_ingot += 1; return output === 'minecraft:gold_ingot' }, refusal: () => 'レシピがありません' },
    pending
  }
  return { ctx, ports, bag, calls, logs, tick: ms => { clock += ms } }
}

test('nine carried nuggets become an ingot at a table, one craft a step, until the ingots wanted are held', async () => {
  const s = smith({ nuggets: 40 })
  let steps = 0
  while (await ingotsFromNuggets(s.ctx, 4, s.ports)) steps++
  assert.equal(s.bag.gold_ingot, 4)
  assert.equal(s.bag.gold_nugget, 4)
  assert.equal(steps, 4)
  assert.equal(s.calls.fetch.length, 0)
})

test('fewer than nine nuggets carried and banked leaves the ingots to the mine', async () => {
  const s = smith({ nuggets: 5, stored: 3 })
  assert.equal(await ingotsFromNuggets(s.ctx, 4, s.ports), null)
  assert.equal(s.calls.craft + s.calls.fetch.length, 0)
})

test('banked nuggets are fetched first when the bag does not hold enough', async () => {
  const s = smith({ nuggets: 4, stored: 50 })
  const out = await ingotsFromNuggets(s.ctx, 4, s.ports)
  assert.equal(out.reason, 'fetched')
  assert.deepEqual(s.calls.fetch, [['gold_nugget', 36]])
  assert.equal(s.calls.craft, 0)
  await ingotsFromNuggets(s.ctx, 4, s.ports)
  assert.equal(s.calls.craft, 1)
})

test('a chest that cannot be reached still lets the carried nuggets be used', async () => {
  const s = smith({ nuggets: 10, stored: 50, fetchOk: false })
  const out = await ingotsFromNuggets(s.ctx, 4, s.ports)
  assert.match(out.reason, /金インゴット/)
  assert.equal(s.bag.gold_ingot, 1)
})

test('a craft that gives nothing rests the nuggets for thirty minutes', async () => {
  const s = smith({ nuggets: 36, craftOk: false })
  assert.equal(await ingotsFromNuggets(s.ctx, 4, s.ports), null)
  assert.equal(s.logs.length, 1)
  assert.equal(await ingotsFromNuggets(s.ctx, 4, s.ports), null)
  assert.equal(s.calls.craft, 1)
  s.tick(REST_MS + 1)
  await ingotsFromNuggets(s.ctx, 4, s.ports)
  assert.equal(s.calls.craft, 2)
})

test('no table yet is a pending step, and enough ingots held asks for nothing', async () => {
  const s = smith({ nuggets: 36, table: null })
  assert.match((await ingotsFromNuggets(s.ctx, 4, s.ports)).reason, /作業台/)
  const have = smith({ nuggets: 36, ingots: 4 })
  assert.equal(await ingotsFromNuggets(have.ctx, 4, have.ports), null)
})
