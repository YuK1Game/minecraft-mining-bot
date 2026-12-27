'use strict'

// Arrows for the nether are made only from feathers and flint already at hand or banked in a mine
// (src/modes/dragon-supplies.js `arrowStock`). Live 2026-12-07 15:34-15:46 JST: feather 1, flint 0, gravel 0,
// 「arrow を準備しています（0/32）」; the Bot walked the surface for gravel among zombies, a skeleton and a creeper and
// died at (15315, 73, 11422).
const test = require('node:test')
const assert = require('node:assert/strict')
const { createDragonSupplies } = require('../src/modes/dragon-supplies')

const full = name => 'minecraft:' + name
function supplies (extra = [], { feather = 1, food = 32, shared: given = null, now = null, pick = true } = {}) {
  const items = [['golden_boots', 1], ...(pick ? [['iron_pickaxe', 1], ['iron_sword', 1]] : []), ['shield', 1], ['flint_and_steel', 1], ['bow', 1], ['cooked_beef', food], ['cobblestone', 128], ...(feather ? [['feather', feather]] : []), ...extra]
    .map(([name, count], slot) => ({ slot, name: full(name), count }))
  const lines = [], needs = [], shared = given ?? { playerChestMemory: { seen: new Map() } }
  const ctx = { operations: {}, runtime: { raw: () => ({ dimension: 'overworld' }), inventory: () => ({ known: true, items: items.map(i => ({ ...i })) }), armor: () => ({ known: true, worn: ['iron_helmet', 'iron_chestplate', 'iron_leggings'].map(n => ({ name: 'minecraft:' + n, count: 1 })) }) },
    getBlock: () => null, cancelled: () => false, getFeet: () => ({ x: 0, y: 64, z: 0 }), shared, ...(now ? { now } : {}), memory: { early: {} }, log: line => lines.push(line), judge: { need: (name, have, target) => { needs.push([name, target]) } } }
  return { ctx, items, s: createDragonSupplies(ctx), lines, needs }
}

test('a repeat fortress trip cooks the last meal at the actual departure threshold before hunting a larger batch', async () => {
  for (const food of [11, 15, 16]) {
    const { ctx, needs, s } = supplies([['arrow', 16], ['chicken', 2]], { food })
    ctx.memory.stage = 'nether'
    ctx.memory.nether = { roundTrip: true, firstReturned: true, blazeSpawner: { x: 2, y: 60, z: 3 } }
    const out = await s.prepare('nether').catch(() => null)
    if (food === 16) assert.equal(out?.done, true)
    else {
      assert.deepEqual(needs.find(([name]) => name === 'food'), ['food', 16])
      assert.notEqual(out?.done, true, 'raw chicken cannot complete the kit')
    }
  }
})

test('a prepared fortress kit orders iron for its shield and igniter without ordering the home bucket and tools again', async () => {
  const { ctx, needs, items, s } = supplies([['iron_boots', 1], ['oak_planks', 8]])
  for (const row of items) if (['minecraft:shield', 'minecraft:flint_and_steel'].includes(row.name)) row.count = 0
  ctx.shared.expeditionStarterOnly = true
  ctx.shared.botMode = 'player'
  ctx.memory.stage = 'nether'
  ctx.memory.nether = { roundTrip: true }
  ctx.runtime.host = () => ({ meta: { startGame: { gamerules: [] } } })
  await s.prepare('nether').catch(() => null)
  assert.deepEqual(needs.find(([name]) => name === 'iron_ingot'), ['iron_ingot', 2])
  ctx.memory.recovery = { rearm: true }
  needs.length = 0
  await s.acquire('shield', 1).catch(() => null)
  assert.ok(needs.find(([name]) => name === 'iron_ingot')?.[1] > 2)
})

test('collect nearby meals on the nether bow search without starting a second trip or declaring a bow', async () => {
  const { ctx, items, s, needs } = supplies([], { food: 7 })
  items.find(i => i.name === full('bow')).count = 0
  let hunts = 0
  ctx.signal = new AbortController().signal
  ctx.operations.perception = { entities: () => [] }
  ctx.operations.foraging = {
    preview: () => ({ ready: true, target: { runtimeId: 7, name: full('cow') }, distance: 2 }),
    execute: async () => { hunts++; return { target: { runtimeId: 7, name: full('cow') }, serverConfirmed: true, hits: 1, foodGained: 2 } },
    stop () {}
  }
  const out = await s.prepare('nether')
  assert.equal(hunts, 1)
  assert.equal(needs[0][0], 'food')
  assert.equal(out.done, false)
  assert.equal(ctx.shared.netherKitCommit, undefined)
  const { foodOnBowSearch } = require('../src/modes/nether/nether-food')
  const held = name => name === 'food' ? 7 : 0
  ctx.operations.perception.entities = () => [{ runtimeId: 8, entityType: full('spider'), position: { x: 1, y: 64, z: 2 } }]
  assert.equal(foodOnBowSearch(ctx, held, 16), false)
  ctx.operations.perception.entities = () => []
  assert.equal(foodOnBowSearch(ctx, name => name === 'string' ? 3 : held(name), 16), false)
  assert.equal(foodOnBowSearch(ctx, name => name === 'food' ? 16 : 0, 16), false)
  ctx.operations.foraging.preview = () => ({ ready: true, distance: 90 })
  assert.equal(foodOnBowSearch(ctx, held, 16), false)
  assert.equal(foodOnBowSearch(ctx, name => name === 'raw_food' ? 6 : held(name), 16), true)
  ctx.shared.activeSupply = { name: 'food', target: 16 }
  assert.equal(foodOnBowSearch(ctx, name => name === 'raw_food' ? 4 : held(name), 16), true, 'finish the other stacks at the furnace')
})

test('a stocked starter prepares the first gate instead of wandering for unavailable string', async () => {
  const pos = { x: 1, y: 64, z: 1 }
  const chest = Array.from({ length: 54 }, (_, slot) => ({ known: true, slot, name: slot ? null : full('bucket'), count: slot ? 0 : 2 }))
  const { items, ctx, needs } = supplies([['diamond_pickaxe', 1]])
  items.find(i => i.name === full('bow')).count = 0
  ctx.memory.stage = 'early'
  ctx.shared.playerHouse = { origin: { x: 0, y: 64, z: 0 } }
  Object.assign(ctx.memory.early, { reserveReady: true, reserveAt: pos })
  ctx.shared.playerChestMemory.seen.set('1,64,1', chest)
  ctx.operations.perception = { entities: () => [] }
  ctx.cancelled = () => needs.length > 0
  const pending = await createDragonSupplies(ctx).prepare('nether')
  assert.equal(pending.done, false)
  ctx.cancelled = () => false
  assert.equal(needs[0]?.[0], 'bucket')
  assert.equal(ctx.shared.netherKitCommit, undefined)
  const { gateSupply } = require('../src/modes/nether/gate-supply')
  const next = (bag = {}) => gateSupply(ctx, name => bag[name] ?? 0, name => bag[name] ?? 0)
  const gear = { food: 18, diamond_pickaxe: 1, flint_and_steel: 1 }
  assert.deepEqual(next(gear), ['bucket', 1])
  chest[0].count = 1
  assert.equal(next(gear), null, 'the only spare stays in the chest')
  assert.deepEqual(next({ ...gear, bucket: 1 }), ['water_bucket', 1])
  assert.deepEqual(next({ ...gear, water_bucket: 1 }), ['obsidian', 10])
  assert.equal(next({ ...gear, obsidian: 10 }), null)
  assert.equal(next({ ...gear, water_bucket: 1, string: 3 }), null)
  assert.equal(next({ ...gear, water_bucket: 1, food: 7 }), null)
  ctx.operations.perception.entities = () => [{ entityType: full('spider'), runtimeId: 7, position: pos }]
  assert.equal(next({ ...gear, water_bucket: 1 }), null)
  ctx.memory.early.mine = { pond: { attempt: { filled: 1, empty: 0 }, placed: true } }
  assert.deepEqual(next({ ...gear, food: 15, bucket: 1 }), ['obsidian', 10], 'recover the water before pursuing a spider')
})

test('with a feather but no flint or gravel anywhere, the nether kit does not wait for arrows', async () => {
  const { s, lines } = supplies()
  const out = await s.prepare('nether')
  assert.equal(out.done, true, out.reason)
  assert.ok(lines.some(line => /ネザー用の矢は材料/.test(line)), lines.join('\n'))
})

test('alternating kit omissions are reported once on repeated checks within a minute', async () => {
  let now = 1000
  const { s, items, ctx, lines } = supplies([], { now: () => now })
  const state = ctx.shared
  state.netherTopUp = { 'optional:bow': { skipUntil: 500000 }, 'optional:flint_and_steel': { skipUntil: 500000 } }
  for (const item of items) if (['bow', 'flint_and_steel'].includes(item.name.slice(10))) item.count = 0
  for (let i = 0; i < 4; i++) {
    delete state.netherKitCommit
    assert.equal((await s.prepare('nether')).done, true)
    now += 1000
  }
  assert.equal(lines.filter(line => /ネザー用の (bow|flint_and_steel) を/.test(line)).length, 2)
})

test('with a feather and gravel in the bag, arrows are still made', async () => {
  const { s } = supplies([['gravel', 4]])
  const out = await s.prepare('nether').catch(error => ({ error }))
  assert.notEqual(out.done, true, 'the kit is not done while arrows can be made')
})

test('at a scouted fortress base the kit uses feathers in a received home chest before leaving with one arrow', async () => {
  const { ctx, needs, items } = supplies([['arrow', 1], ['stick', 8], ['flint', 4]], { feather: 0 })
  Object.assign(ctx.memory, { stage: 'nether', nether: { homeGate: { x: 4, y: 64, z: 8 }, roundTrip: true, blazeSpawner: { x: 50, y: 62, z: 1 } } })
  ctx.shared.playerHouse = { origin: { x: 0, y: 63, z: 0 } }
  ctx.shared.dragonKitFilled = { nether: true }
  ctx.shared.playerChestMemory.seen.set('3,64,3', Array.from({ length: 54 }, (_, slot) => ({
    slot, known: true, name: slot ? null : 'minecraft:feather', count: slot ? 0 : 10
  })))
  const chest = ctx.shared.playerChestMemory.seen.get('3,64,3')
  const position = { x: 3, y: 64, z: 3 }
  ctx.getFeet = () => ({ x: 3.5, y: 64, z: 4.5 })
  ctx.operations.crafting = { closeContainer () {} }
  ctx.operations.chest = {
    snapshot: () => ({ window: { id: 5, epoch: 1, scope: 'T', position, slotCount: 54 }, slots: chest, contentsKnown: true }),
    open: async () => ({ windowId: 5 }),
    withdrawItem: async ({ chestSlot, count, expectedName }) => {
      chest[chestSlot].count -= count
      items.push({ slot: items.length, name: expectedName, count })
      return { serverConfirmed: true, inventoryConfirmed: true, containerConfirmed: true, count }
    }
  }
  const kit = await createDragonSupplies(ctx).prepare('nether')
  assert.equal(kit.done, false)
  assert.deepEqual(needs.find(([name]) => name === 'arrow'), ['arrow', 16])
  assert.deepEqual(needs.find(([name]) => name === 'feather'), ['feather', 4])
  assert.equal(chest[0].count, 6)
  assert.equal(items.find(i => i.name === full('feather')).count, 4)
})

test('a rearmed hunter can walk to one dry gravel patch near home by day, never through night or after departure', async () => {
  const { ctx, s } = supplies([], { food: 16, feather: 4 })
  Object.assign(ctx.memory, { stage: 'nether', nether: { roundTrip: true, homeGate: { x: 8, y: 65, z: 9 },
    blazeSpawner: { x: 9, y: 61, z: 3 } } })
  ctx.runtime.raw = () => ({ dimension: 'overworld', health: 20 })
  ctx.shared.playerHouse = { origin: { x: -8, y: 65, z: -8 } }
  ctx.shared.worldTime = { source: 'server_set_time', ticks: 3600 }
  ctx.getFeet = () => ({ x: 11.5, y: 64, z: 0.5 })
  ctx.getBlock = (x, y, z) => {
    const name = x === 28 && z === 0 && y === 63 ? 'gravel' : y < 64 ? 'stone' : 'air'
    return { known: true, name: full(name), boundingBox: y < 64 ? 'block' : 'empty', extra: [] }
  }
  const calls = []
  ctx.hands = { approach: async p => { calls.push(p); return false } }
  ctx.travelTo = () => assert.fail('no long trip for optional flint')
  const order = await s.prepare('nether')
  assert.match(order.reason, /砂利/)
  assert.equal(calls.length, 1)
  assert.equal(Math.floor(calls[0].x), 28)
  assert.equal(order.done, false)
  const { visitGravel } = require('../src/modes/nether/fortress-arrows')
  const held = n => ({ food: 16, bow: 1, flint_and_steel: 1, feather: 4 })[n] ?? 0
  ctx.shared.worldTime.ticks = 13100
  assert.equal(await visitGravel(ctx, held), null)
  ctx.shared.worldTime.ticks = 3800
  ctx.shared.netherKitCommit = { at: Date.now() }
  assert.equal(await visitGravel(ctx, held), null)
  assert.equal(calls.length, 1)
})

test('a safe gravel stop with ignition already made and a stored bow can supply arrows before the food hunt', () => {
  const { gravelForArrows } = require('../src/modes/nether/fortress-arrows')
  const { ctx } = supplies()
  Object.assign(ctx.memory, { stage: 'nether', nether: { roundTrip: true, homeGate: { x: 3, y: 65, z: 4 },
    blazeSpawner: { x: 11, y: 60, z: 4 } } })
  ctx.runtime.raw = () => ({ dimension: 'overworld', health: 20 })
  ctx.shared.playerHouse = { origin: { x: -8, y: 65, z: -8 } }
  ctx.shared.playerChestMemory.seen.set('2,66,2', Array.from({ length: 54 }, (_, i) => ({
    slot: i, known: true, name: i === 0 ? full('bow') : i === 1 ? full('feather') : null, count: i === 0 ? 1 : i === 1 ? 8 : 0
  })))
  ctx.getFeet = () => ({ x: 20.5, y: 64, z: 1.5 })
  ctx.getBlock = () => ({ known: true, name: 'minecraft:air', boundingBox: 'empty' })
  const bag = { flint_and_steel: 1, gravel: 3, food: 4 }
  const ask = () => gravelForArrows(ctx, name => bag[name] ?? 0)
  assert.equal(ask(), 4)
  ctx.runtime.hostiles = () => [{ positionKnown: true, position: { x: 21, y: 30, z: 1 } }]
  assert.equal(ask(), 4, 'raw actor snapshots carry positions, not precomputed distances')
  ctx.runtime.hostiles = () => [{ positionKnown: true, position: { x: 22, y: 64, z: 1 } }]
  assert.equal(ask(), 0)
  ctx.runtime.hostiles = () => [{ positionKnown: false }]
  assert.equal(ask(), 0)
  ctx.runtime.hostiles = () => []
  bag.food = 3
  assert.equal(ask(), 4)
  bag.flint = 3
  assert.equal(ask(), 1)
  bag.gravel = 0
  assert.equal(ask(), 0)
  bag.gravel = 3
  bag.flint_and_steel = 0
  assert.equal(ask(), 0)
  bag.flint_and_steel = 1
  bag.food = 1
  assert.equal(ask(), 0)
  bag.food = 4
  ctx.runtime.combatOwns = () => true
  assert.equal(ask(), 0)
})

test('fortress ammunition uses local stock or nearby exposed gravel only with a bow, and respects an accepted departure', () => {
  const { ammoOrder } = require('../src/modes/nether/fortress-arrows')
  const { ctx } = supplies()
  Object.assign(ctx.memory, { stage: 'nether', nether: { homeGate: { x: 4, y: 64, z: 8 }, roundTrip: true, blazeSpawner: { x: 50, y: 62, z: 1 } } })
  ctx.shared.playerHouse = { origin: { x: 0, y: 63, z: 0 } }
  const bag = { food: 18, feather: 4, bow: 1, arrow: 1 }, order = () => ammoOrder(ctx, name => bag[name] ?? 0)
  assert.equal(order(), null)
  ctx.getBlock = (x, y, z) => x === -11 && y === 64 && z === 3 ? { known: true, name: 'minecraft:gravel', boundingBox: 'block' } : { known: true, name: 'minecraft:air', boundingBox: 'empty' }
  assert.deepEqual(order(), ['flint', 4])
  bag.flint = 2
  assert.deepEqual(order(), ['arrow', 9])
  bag.bow = 0
  assert.equal(order(), null)
  bag.bow = 1
  ctx.shared.netherKitCommit = { at: Date.now() }
  assert.equal(order(), null)
  delete ctx.shared.netherKitCommit
  ctx.getFeet = () => ({ x: 140, y: 64, z: 0 })
  assert.equal(order(), null)
})

test('the parts for all arrows still wanted are asked for at once', async () => {
  const { s, needs } = supplies([['flint', 8], ['stick', 8]], { feather: 0 })
  await s.acquire('arrow', 32).catch(() => null)
  assert.deepEqual(needs.find(([name]) => name === 'feather'), ['feather', 8], JSON.stringify(needs))
})

test('half the arrows and food is enough for the nether kit', async () => {
  const { s } = supplies([['arrow', 16], ['gravel', 4]], { food: 18 })
  const out = await s.prepare('nether')
  assert.equal(out.done, true, out.reason)
})

// Live 2026-12-08 03:42 JST: accepted with 17 arrows, 11 after zombies on the way, turned back 191 m from 9 m of the gate.
// Live 2026-12-08 08:41 JST: 5 arrows left at the gate after a night walk; turned back for feathers again.
test('a nether kit accepted once still goes in while any arrow is left, and is topped up when none is', async () => {
  const shared = { playerChestMemory: { seen: new Map() } }
  let clock = 1e9
  const at = arrows => supplies([['arrow', arrows], ['gravel', 4]], { food: 18, shared, now: () => clock }).s.prepare('nether').catch(error => ({ error }))
  assert.notEqual((await supplies([['arrow', 11], ['gravel', 4]], { food: 18 }).s.prepare('nether').catch(error => ({ error }))).done, true, 'never accepted: half is wanted')
  assert.equal((await at(17)).done, true)
  assert.equal((await at(11)).done, true, 'accepted: 11 of 32 still goes in')
  assert.equal((await at(5)).done, true, 'accepted: 5 still goes in')
  // The walk to the gate is not turned back at all for arrows (nether/kit-commit.js); a kit judged afresh is.
  assert.equal((await at(0)).done, true, 'on the way to the gate: none left still goes in')
  clock += require('../src/modes/nether/kit-commit').COMMIT_MS
  assert.notEqual((await at(0)).done, true, 'none left: topped up')
})

// Live 2026-12-08 10:38-11:02 JST: chickens out of reach and skeletons on the way, arrow 8 → 1 of 32 ← feather 0/7,
// the goal 25 minutes without progress.
test('arrows that have not risen for ten minutes are not waited for; after the skip they are tried again', async () => {
  const shared = { playerChestMemory: { seen: new Map() } }
  let clock = 1e9
  const at = arrows => {
    const k = supplies([['arrow', arrows], ['gravel', 4]], { food: 18, shared, now: () => clock })
    return k.s.prepare('nether').catch(error => ({ error })).then(out => ({ out, lines: k.lines }))
  }
  // The kit's own time, a look every half minute (supply-stall-watch.js).
  const over = async (minutes, arrows) => { let last = null; for (let i = 0; i < minutes * 2; i++) { clock += 30000; last = await at(arrows) } return last }
  assert.notEqual((await at(8)).out.done, true)
  assert.notEqual((await over(5, 4)).out.done, true, 'five minutes: still made')
  const late = await over(5, 1)
  assert.equal(late.out.done, true, 'ten minutes without a rise: goes in')
  assert.ok(late.lines.some(line => /10 分増えないため、今ある 1 個で進みます/.test(line)), late.lines.join('\n'))
  assert.equal((await at(1)).out.done, true, 'accepted: kept while any arrow is left')
  clock += 31 * 60 * 1000
  assert.notEqual((await at(0)).out.done, true, 'after the skip, with none left: tried again')
})

// Live 2026-12-08 12:56-13:06 JST: the nether kit had no pickaxe; the iron one broke and the tunnel stood by the gate.
test('the nether kit asks for a pickaxe when none that works is carried', async () => {
  const { s, needs } = supplies([['arrow', 32]], { pick: false })
  const out = await s.prepare('nether').catch(error => ({ error }))
  assert.notEqual(out.done, true)
  assert.ok(needs.some(([name]) => name === 'iron_pickaxe') || /pickaxe|ツルハシ/.test(String(out.reason ?? out.error?.message ?? '')), JSON.stringify({ needs, out: String(out.reason ?? out.error) }))
  const ok = await supplies([['arrow', 32]]).s.prepare('nether')
  assert.equal(ok.done, true, ok.reason)
})

// Live 2026-12-08 20:17-20:27 JST: food 4 accepted after ten minutes without a rise, and the nether hunt turned back
// below 8 at once; the Bot went in and out of the gate about once a minute.
test('food below the nether turn-back line is never accepted, even when it has not risen for ten minutes', async () => {
  const { NETHER_FOOD_MIN } = require('../src/modes/nether/nether-food')
  const shared = { playerChestMemory: { seen: new Map() } }
  let clock = 1e9
  const at = food => {
    const k = supplies([['arrow', 32]], { food, shared, now: () => clock })
    return k.s.prepare('nether').catch(error => ({ error })).then(out => ({ out, lines: k.lines }))
  }
  assert.notEqual((await at(4)).out.done, true)
  clock += 11 * 60 * 1000
  const late = await at(4)
  assert.notEqual(late.out.done, true, 'four is below the line: still gathered')
  assert.ok(!late.lines.some(line => /food が 10 分増えないため/.test(line)), late.lines.join('\n'))
  // Live 2026-12-09 01:49 JST: sent in with exactly the turn-back line (8) and one meal on the way turns the trip back.
  const { NETHER_FOOD_ENTER } = require('../src/modes/nether/nether-food')
  assert.ok(NETHER_FOOD_ENTER > NETHER_FOOD_MIN)
  assert.notEqual((await at(NETHER_FOOD_MIN)).out.done, true, 'at the turn-back line: still gathered')
  clock += 11 * 60 * 1000
  assert.notEqual((await at(NETHER_FOOD_MIN)).out.done, true, 'at the turn-back line, ten minutes without a rise: still gathered')
  assert.notEqual((await at(NETHER_FOOD_ENTER)).out.done, true, 'at the entry line the ten-minute watch starts')
  // Looked at again an hour later, the watch has one more minute on it, not sixty (live 2026-12-09 17:21:56 JST).
  clock += 60 * 60 * 1000
  assert.notEqual((await at(NETHER_FOOD_ENTER)).out.done, true, 'an hour on the wall is not ten minutes of the kit')
  let last = null
  for (let i = 0; i < 18; i++) { clock += 30000; last = await at(NETHER_FOOD_ENTER) }
  assert.equal(last.out.done, true, 'at the entry line, ten minutes of looks without a rise: goes in')
})

// Live 2026-12-08 23:09-23:11 JST: the only sword carried was about to break; the kit asked for iron_sword 1, the
// acquire answered 「iron_sword を持ち物で確認しました。」 for that same sword, and the Bot stood 19 m from the gate.
test('a sword about to break asks for one more than is carried, not for the one already held', async () => {
  const items = [['golden_boots', 1], ['iron_pickaxe', 1], ['iron_sword', 1], ['shield', 1], ['flint_and_steel', 1], ['bow', 1], ['arrow', 32], ['cooked_beef', 32], ['cobblestone', 128]]
    .map(([name, count], slot) => ({ slot, name: full(name), count, ...(name === 'iron_sword' ? { durabilityRemaining: 5 } : {}) }))
  const needs = []
  const ctx = { operations: {}, runtime: { raw: () => ({ dimension: 'overworld' }), inventory: () => ({ known: true, items: items.map(i => ({ ...i })) }), armor: () => ({ known: true, worn: ['iron_helmet', 'iron_chestplate', 'iron_leggings'].map(n => ({ name: 'minecraft:' + n, count: 1 })) }) },
    getBlock: () => null, cancelled: () => false, getFeet: () => ({ x: 0, y: 64, z: 0 }), shared: { playerChestMemory: { seen: new Map() } }, memory: { early: {} }, log () {}, judge: { need: (name, have, target) => { needs.push([name, target]) } } }
  const out = await createDragonSupplies(ctx).prepare('nether').catch(error => ({ error }))
  assert.notEqual(out.done, true)
  assert.doesNotMatch(String(out.reason ?? ''), /iron_sword を持ち物で確認しました/)
  const sword = needs.find(([name]) => name === 'iron_sword')
  assert.ok(!sword || sword[1] === 2, JSON.stringify(needs))
})

// Live 2026-12-09 19:17-19:25 JST: after a death the only sword was a worn stone one from the house's chest; the kit
// asked 「iron_sword 0/1 ← iron_ingot 1/6 ← coal 0/1」 with no fuel, no log and three skeletons at the door.
test('with no working sword the kit asks for a stone one, and for an iron one only when the ingots lie in the bag', async () => {
  const kit = async extra => {
    const items = [['golden_boots', 1], ['iron_pickaxe', 1], ['stone_sword', 1], ['shield', 1], ['flint_and_steel', 1], ['bow', 1], ['arrow', 32], ['cooked_beef', 32], ['cobblestone', 128], ...extra]
      .map(([name, count], slot) => ({ slot, name: full(name), count, ...(name === 'stone_sword' ? { durabilityRemaining: 7 } : {}) }))
    const needs = []
    const ctx = { operations: {}, runtime: { raw: () => ({ dimension: 'overworld' }), inventory: () => ({ known: true, items: items.map(i => ({ ...i })) }), armor: () => ({ known: true, worn: ['iron_helmet', 'iron_chestplate', 'iron_leggings'].map(n => ({ name: 'minecraft:' + n, count: 1 })) }) },
      getBlock: () => null, cancelled: () => false, getFeet: () => ({ x: 0, y: 64, z: 0 }), shared: { playerChestMemory: { seen: new Map() } }, memory: { early: {} }, log () {}, judge: { need: (name, have, target) => { needs.push([name, target]) } } }
    const out = await createDragonSupplies(ctx).prepare('nether').catch(error => ({ error }))
    assert.notEqual(out.done, true)
    return needs
  }
  const none = await kit([])
  assert.deepEqual(none.find(([name]) => /_sword$/.test(name)), ['stone_sword', 2], JSON.stringify(none))
  assert.equal(none.some(([name]) => name === 'iron_ingot' || name === 'iron_sword'), false, JSON.stringify(none))
  const one = await kit([['iron_ingot', 1]])
  assert.deepEqual(one.find(([name]) => /_sword$/.test(name)), ['stone_sword', 2])
  const two = await kit([['iron_ingot', 2], ['stick', 1]])
  assert.deepEqual(two.find(([name]) => /_sword$/.test(name)), ['iron_sword', 1])
  const { toolWanted } = require('../src/modes/nether/kit-tools')
  assert.equal(toolWanted('pickaxe', 2), 'stone_pickaxe')
  assert.equal(toolWanted('pickaxe', 3), 'iron_pickaxe')
})

// A kit item the trip can do without is not waited on for ever: a bow is three strings from spiders.
test('a bow that cannot be made within ten minutes is left out of the nether kit, and tried again after the skip', async () => {
  let clock = 1000
  const shared = { playerChestMemory: { seen: new Map() } }
  const kit = () => {
    const items = [['golden_boots', 1], ['iron_pickaxe', 1], ['iron_sword', 1], ['shield', 1], ['flint_and_steel', 1], ['cooked_beef', 32], ['cobblestone', 128], ['arrow', 32]]
      .map(([name, count], slot) => ({ slot, name: full(name), count }))
    const lines = []
    const ctx = { operations: {}, runtime: { raw: () => ({ dimension: 'overworld' }), inventory: () => ({ known: true, items: items.map(i => ({ ...i })) }), armor: () => ({ known: true, worn: ['iron_helmet', 'iron_chestplate', 'iron_leggings'].map(n => ({ name: 'minecraft:' + n, count: 1 })) }) },
      getBlock: () => null, cancelled: () => false, getFeet: () => ({ x: 0, y: 64, z: 0 }), shared, now: () => clock, memory: { early: {} }, log: line => lines.push(line), judge: { need: () => {} } }
    return { s: createDragonSupplies(ctx), lines }
  }
  assert.notEqual((await kit().s.prepare('nether').catch(error => ({ error }))).done, true, 'first the bow is tried')
  // Ten minutes of the kit's own looks (supply-stall-watch.js counts a look at a time).
  let late = null, out = null
  for (let i = 0; i < 22; i++) { clock += 30000; late = kit(); out = await late.s.prepare('nether').catch(error => ({ error })); if (out.done) break }
  assert.equal(out.done, true, out.reason)
  assert.ok(late.lines.some(line => /bow を 10 分用意できない/.test(line)), late.lines.join('\n'))
  clock += 31 * 60000
  assert.notEqual((await kit().s.prepare('nether').catch(error => ({ error }))).done, true, 'after the skip it is tried again')
})
