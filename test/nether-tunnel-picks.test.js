'use strict'

// Stone pickaxes are made inside the tunnel from the bag before the last one is gone (src/modes/nether/tunnel-picks.js).
// Live 2026-12-09 23:29:51 JST, (1960, 68, 2072): 「岩に使えるツルハシがなくなったため、地上へ戻って用意します（要塞まで約
// 32m…）」 with a crafting table, 73 cobblestone, 2 sticks and 3 oak planks in the bag; the Bot walked 600 m back to the
// gate and stood by it for a quarter of an hour.
// Real here: the supplies (`acquire`: the sticks, the table put down, the craft), station-room.js, the scaffold's
// hands, the navigation. Stand-ins: the server (helpers/dig-world.js: plain stone for the nether's rock), the crafting
// window and the placement's answer (helpers/dig-bench.js), the table's recovery. Their success is not the game's.
const test = require('node:test')
const assert = require('node:assert/strict')
const { makePicks, rockUses, canMake, LOW_USES, MAKE_MAX, REST_MS } = require('../src/modes/nether/tunnel-picks')
const { createDragonSupplies } = require('../src/modes/dragon-supplies')
const { createGoalLedger } = require('../src/modes/goal/goal-ledger')
const { createDigWorld } = require('./helpers/dig-world')
const { attachBench } = require('./helpers/dig-bench')

const full = name => 'minecraft:' + name
const pick = (slot, kind, left) => ({ slot, name: full(kind + '_pickaxe'), count: 1, durabilityKnown: true, durabilityRemaining: left })
const pending = reason => ({ done: false, reason })
// A tunnel one wide and two high along z (x 3, z 1..7) in rock; the Bot at its end.
const TUNNEL = { x0: 0, z0: 0, feet: { x: 3.5, y: 20, z: 7.5 }, legend: { s: 'stone', '.': 'air' },
  rows: { 19: Array(10).fill('sssssss'), 20: ['sssssss', ...Array(7).fill('sss.sss'), 'sssssss', 'sssssss'], 21: ['sssssss', ...Array(7).fill('sss.sss'), 'sssssss', 'sssssss'], 22: Array(10).fill('sssssss') } }

function tunnel (bag) {
  const items = bag.map((item, i) => ({ slot: i, ...item }))
  const w = createDigWorld(TUNNEL, { items })
  attachBench(w, items)
  const shared = {}
  const ledger = createGoalLedger({ shared, now: () => w.at, world: () => 'w', restore: () => null })
  ledger.open('nether'); ledger.look({ scope: 's' })
  const raw = w.ctx.runtime.raw
  Object.assign(w.ctx, { shared, memory: { early: {}, nether: {} }, goal: { ...w.ctx.goal, fail: (failure, options) => ledger.fail(failure, options), spent: failure => ledger.spent(failure) } })
  w.ctx.runtime.raw = () => ({ ...raw(), dimension: 'nether' })
  // The table's recovery, as the server answers it: the block is gone and the table is in the bag again.
  w.recovered = 0
  w.ctx.operations.playerWorkstations = { recoverNearby: async () => {
    const out = []
    for (const at of w.tables.splice(0)) { w.put(at, 'air'); items.push({ slot: 30 + w.recovered, name: full('crafting_table'), count: 1 }); w.recovered++; out.push({ phase: 'completed' }) }
    return out
  } }
  w.ctx.supplies = createDragonSupplies(w.ctx)
  w.items = items
  return w
}
// The tunnel's plan: its opened cells (feet and head).
const dugPlan = () => ({ dug: Array.from({ length: 7 }, (_, i) => [`3,20,${i + 1}`, `3,21,${i + 1}`]).flat() })
const liveBag = stoneLeft => [pick(0, 'stone', stoneLeft), pick(1, 'diamond', 273), { name: full('crafting_table'), count: 1 }, { name: full('cobblestone'), count: 15 }, { name: full('cobblestone'), count: 58 },
  { name: full('oak_planks'), count: 3 }, { name: full('stick'), count: 2 }, { name: full('gold_nugget'), count: 64 }]
async function run (w, plan, toOpen) {
  let looks = 0, out = null
  for (; looks < 40; looks++) { out = await makePicks(w.ctx, plan, { toOpen, pending, now: w.at }); w.at += 2000; if (out === null) break }
  return { looks, out }
}

test('what the bag makes and what the hands have left for rock', () => {
  const bag = liveBag(5)
  assert.equal(rockUses(bag), 5, 'the diamond pickaxe at 273 keeps its uses')
  assert.equal(rockUses([pick(0, 'stone', 5), pick(1, 'diamond', 345)]), 50)
  assert.equal(rockUses([{ slot: 0, name: full('stone_pickaxe'), count: 1 }]), Infinity, 'wear not received')
  // 2 sticks and 3 planks are 6 sticks: three pickaxes; 73 cobblestone leave 24.
  assert.equal(canMake(bag), 3)
  assert.equal(canMake(bag.filter(item => item.name !== full('crafting_table'))), 0, 'three planks are no table')
  assert.equal(canMake([{ name: full('cobblestone'), count: 73 }, { name: full('oak_planks'), count: 8 }]), 4, 'four planks for the table, four for eight sticks')
  assert.equal(canMake([{ name: full('cobblestone'), count: 26 }, { name: full('crafting_table'), count: 1 }, { name: full('stick'), count: 8 }]), 0, 'the cobblestone kept')
  assert.equal(canMake([{ name: full('cobblestone'), count: 640 }, { name: full('crafting_table'), count: 1 }, { name: full('stick'), count: 64 }]), MAKE_MAX)
  // Logs are sticks to be: one log is four planks, eight sticks, four pickaxes.
  assert.equal(canMake([{ name: full('cobblestone'), count: 100 }, { name: full('crafting_table'), count: 1 }, { name: full('oak_log'), count: 1 }]), 4)
  assert.equal(canMake([{ name: full('cobblestone'), count: 100 }, { name: full('oak_log'), count: 1 }]), 0, 'the one log is the table')
  assert.equal(canMake([{ name: full('cobblestone'), count: 100 }, { name: full('oak_log'), count: 7 }]), MAKE_MAX)
})

test('at its last uses the tunnel makes the pickaxes its cells need from the bag, and takes the table back', async () => {
  const w = tunnel(liveBag(LOW_USES))
  const plan = dugPlan()
  let table = null
  const place = w.ctx.operations.interactions.placeBlock
  w.ctx.operations.interactions.placeBlock = async data => { table = { ...data.position }; return place(data) }
  const { looks } = await run(w, plan, 72)
  const log = w.lines.join('\n')
  assert.ok(looks < 40, log)
  assert.deepEqual(w.crafted, [full('stone_pickaxe')], log)
  // The table stood in a niche opened in the side wall, never in the tunnel's own cells.
  assert.ok(table && table.x !== 3 && table.y === 20, JSON.stringify(table) + '\n' + log)
  assert.match(log, /作業台を置く場所がないため、横の壁を1マス掘ります/)
  assert.equal(w.ctx.stationKeepOut, undefined)
  assert.equal(w.count('stone_pickaxe'), 2)
  assert.equal(w.recovered, 1, 'the table is taken back')
  assert.equal(w.count('crafting_table'), 1)
  assert.match(log, /岩に使えるツルハシの残りが 12 回のため、持っている丸石と棒で石のツルハシをここで作ります（3 本まで・地下通路の残り約 72 マス）/)
  assert.match(log, /地下通路の中で石のツルハシを 1 本作りました（作業台は持ち物に戻しました）/)
  assert.equal(plan.pickMake.making, undefined)
  assert.equal(w.trips.length, 0, 'nothing is fetched')
  // With the new pickaxe carried nothing more is made.
  assert.equal(await makePicks(w.ctx, plan, { toOpen: 72, pending, now: w.at }), null)
})

test('for a long way left every pickaxe the parts allow is made: sticks from the planks first', async () => {
  const w = tunnel(liveBag(0))
  const plan = dugPlan()
  await run(w, plan, 600)
  const log = w.lines.join('\n')
  assert.deepEqual(w.crafted.filter(name => name === full('stone_pickaxe')).length, 3, log)
  assert.equal(w.crafted.filter(name => name === full('stick')).length, 1, log)
  // Nine for the three pickaxes; the niche's own stone came into the bag.
  assert.equal(w.count('cobblestone'), 73 - 9 + 1)
  assert.equal(w.count('stick'), 0)
  assert.equal(w.recovered, 1)
  assert.match(log, /地下通路の中で石のツルハシを 3 本作りました/)
})

test('with pickaxes left, a part missing or no supplies nothing is begun; a craft that never comes rests ten minutes', async () => {
  const plenty = tunnel(liveBag(LOW_USES + 1))
  assert.equal(await makePicks(plenty.ctx, {}, { toOpen: 72, pending, now: 0 }), null)
  const noSticks = tunnel(liveBag(0).filter(item => !/stick|planks/.test(item.name)))
  assert.equal(await makePicks(noSticks.ctx, {}, { toOpen: 72, pending, now: 0 }), null)
  assert.deepEqual(noSticks.crafted, [])
  const bare = tunnel(liveBag(0)); delete bare.ctx.supplies
  assert.equal(await makePicks(bare.ctx, {}, { toOpen: 72, pending, now: 0 }), null)

  const w = tunnel(liveBag(0))
  w.ctx.supplies = { acquire: async () => pending('stone_pickaxe を準備しています（0/1）。（作業台: 作成できません）') }
  const plan = {}
  const { looks } = await run(w, plan, 72)
  assert.equal(looks, 7, 'eight looks, the last answers null')
  assert.match(w.lines.join('\n'), /地下通路の中で石のツルハシを作れませんでした（stone_pickaxe を準備しています（0\/1）。（作業台: 作成できません））。10 分はここでは作りません/)
  assert.equal(await makePicks(w.ctx, plan, { toOpen: 72, pending, now: w.at + REST_MS - 60000 }), null)
  assert.notEqual(await makePicks(w.ctx, plan, { toOpen: 72, pending, now: w.at + REST_MS + 1 }), null)
})

test('with no cobblestone to spare wooden pickaxes are made from the wood carried', async () => {
  const { canMakeWood } = require('../src/modes/nether/tunnel-picks')
  // Live 2026-12-11 15:40:54 JST: the last stone pickaxe gone on the way home, cobblestone 0.
  const bag = [pick(0, 'stone', 2), { name: full('stick'), count: 1 }, { name: full('oak_log'), count: 1 }, { name: full('oak_planks'), count: 3 },
    { name: full('crafting_table'), count: 2 }, { name: full('netherrack'), count: 64 }]
  assert.equal(canMake(bag), 0)
  assert.equal(canMakeWood(bag), 1, 'seven planks and a stick: one pickaxe and the planks of the sticks')
  assert.equal(canMakeWood([{ name: full('crafting_table'), count: 1 }, { name: full('acacia_log'), count: 6 }]), MAKE_MAX)
  const w = tunnel(bag)
  const plan = dugPlan()
  const { looks } = await run(w, plan, 72)
  const log = w.lines.join('\n')
  assert.ok(looks < 40, log)
  assert.deepEqual(w.crafted.filter(name => /pickaxe/.test(name)), [full('wooden_pickaxe')], log)
  assert.match(log, /丸石が足りないため、持っている木で木のツルハシをここで作ります（1 本まで/)
  assert.match(log, /地下通路の中で木のツルハシを 1 本作りました/)
})
