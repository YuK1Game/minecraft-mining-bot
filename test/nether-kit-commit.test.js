'use strict'

// The nether kit, once accepted, stays accepted until the Bot is through the gate (src/modes/nether/kit-commit.js).
// Live 2026-12-09 JST: accepted 16:08:37 with food 16, left for the gate 178 m away; back to the house at 16:13 for a
// pickaxe top-up, to an old mine at 16:19 for arrow gravel, and at 16:22 the kit asked for food again at 15 of 32.
const test = require('node:test')
const assert = require('node:assert/strict')
const { createDragonSupplies } = require('../src/modes/dragon-supplies')
const { commit, committed, release, COMMIT_MS } = require('../src/modes/nether/kit-commit')
const { NETHER_FOOD_MIN } = require('../src/modes/nether/nether-food')

const full = name => 'minecraft:' + name
function kit (shared, clock, { food = 16, arrows = 0, sword = true, leggings = true } = {}) {
  const items = [['golden_boots', 1], ['iron_pickaxe', 1], ...(sword ? [['iron_sword', 1]] : []), ['shield', 1], ['flint_and_steel', 1], ['bow', 1], ['cooked_cod', food], ['cobblestone', 128], ...(arrows ? [['arrow', arrows]] : [])]
    .map(([name, count], slot) => ({ slot, name: full(name), count }))
  const lines = [], asked = []
  const worn = ['iron_helmet', 'iron_chestplate', ...(leggings ? ['iron_leggings'] : [])].map(n => ({ name: full(n), count: 1 }))
  const ctx = { operations: {}, runtime: { raw: () => ({ dimension: 'overworld' }), inventory: () => ({ known: true, items: items.map(i => ({ ...i })) }), armor: () => ({ known: true, worn }) },
    getBlock: () => null, cancelled: () => false, getFeet: () => ({ x: 0, y: 64, z: 0 }), shared, now: () => clock.t, memory: { early: {} }, log: line => lines.push(line), judge: { need: (name, have, target) => { asked.push(name) } } }
  return { prepare: () => createDragonSupplies(ctx).prepare('nether').catch(error => ({ error })), lines, asked }
}

test('commit holds for COMMIT_MS, is not renewed while it holds, and release ends it', () => {
  const shared = {}
  assert.equal(committed(shared, 1000), false)
  assert.equal(commit(shared, 1000), true)
  assert.equal(commit(shared, 2000), false, 'the walk does not push its own end out')
  assert.equal(committed(shared, 1000 + COMMIT_MS - 1), true)
  assert.equal(committed(shared, 1000 + COMMIT_MS), false)
  assert.equal(shared.netherKitCommit, undefined)
  commit(shared, 5000); release(shared)
  assert.equal(committed(shared, 5001), false)
})

test('an accepted kit says so once and is not asked for the food the walk ate, down to the nether\'s own line', async () => {
  const shared = { playerChestMemory: { seen: new Map() } }, clock = { t: 1e9 }
  const first = kit(shared, clock, { food: 16 })
  assert.equal((await first.prepare()).done, true)
  assert.ok(first.lines.some(line => /ネザー用の装備がそろったため出発します/.test(line)), first.lines.join('\n'))
  clock.t += 4 * 60000
  const walking = kit(shared, clock, { food: 15 })
  const out = await walking.prepare()
  assert.equal(out.done, true, 'one eaten on the way')
  assert.match(out.reason, /出発を決めた装備のまま/)
  assert.ok(!walking.lines.some(line => /出発します/.test(line)), 'said once')
  assert.equal((await kit(shared, clock, { food: NETHER_FOOD_MIN }).prepare()).done, true)
  const low = kit(shared, clock, { food: NETHER_FOOD_MIN - 1 })
  assert.notEqual((await low.prepare()).done, true, 'below the hunt\'s turn-back line the kit is made again')
  assert.ok(low.lines.some(line => /ゲートへ向かう途中で食料が 7 個/.test(line)), low.lines.join('\n'))
  assert.equal(committed(shared, clock.t), false)
})

test('never accepted, the same counts are still asked for', async () => {
  const shared = { playerChestMemory: { seen: new Map() } }, clock = { t: 1e9 }
  assert.notEqual((await kit(shared, clock, { food: 15 }).prepare()).done, true)
})

test('on the way to the gate armour that wore out is not remade, a sword that broke is', async () => {
  const shared = { playerChestMemory: { seen: new Map() } }, clock = { t: 1e9 }
  assert.equal((await kit(shared, clock).prepare()).done, true)
  assert.equal((await kit(shared, clock, { leggings: false }).prepare()).done, true, 'leggings broke on the walk')
  const bare = kit(shared, clock, { sword: false })
  assert.notEqual((await bare.prepare()).done, true)
  assert.equal(committed(shared, clock.t), false, 'the sword releases the commit')
  clock.t += 1000
  assert.notEqual((await kit(shared, clock, { leggings: false }).prepare()).done, true, 'judged in full again: leggings are asked for')
})

test('after COMMIT_MS without reaching the gate the kit is judged in full again', async () => {
  const shared = { playerChestMemory: { seen: new Map() } }, clock = { t: 1e9 }
  assert.equal((await kit(shared, clock, { food: 16 }).prepare()).done, true)
  clock.t += COMMIT_MS
  assert.notEqual((await kit(shared, clock, { food: 11 }).prepare()).done, true, 'below the line the kit sends the Bot in at')
})

// Live 2026-12-09 16:32 JST: skeletons by the house door broke the helmet with food 15 of the 16 the gate asks for,
// and the kit stood on 「iron_helmet 0/1 ← iron_ingot 0/6」 with no iron in the bag or the chests.
function wornKit (shared, clock, { keep = true, pieces = ['iron_chestplate'], iron = 0 } = {}) {
  const items = [['golden_boots', 1], ['iron_pickaxe', 1], ['iron_sword', 1], ['shield', 1], ['flint_and_steel', 1], ['bow', 1], ['cooked_cod', 20], ['cobblestone', 128], ...(iron ? [['raw_iron', iron]] : [])]
    .map(([name, count], slot) => ({ slot, name: full(name), count }))
  const lines = [], asked = []
  const ctx = { operations: {}, runtime: { raw: () => ({ dimension: 'overworld', gameRules: { keepInventory: keep } }), inventory: () => ({ known: true, items: items.map(i => ({ ...i })) }), armor: () => ({ known: true, worn: pieces.map(n => ({ name: full(n), count: 1 })) }) },
    getBlock: () => null, cancelled: () => false, getFeet: () => ({ x: 0, y: 64, z: 0 }), shared, now: () => clock.t, memory: { early: {} }, log: line => lines.push(line), judge: { need: name => { asked.push(name) } } }
  return { prepare: () => createDragonSupplies(ctx).prepare('nether').catch(error => ({ error })), lines, asked }
}

test('under keepInventory a broken iron piece is asked for ten minutes, then the kit goes on without it for thirty', async () => {
  const shared = { playerChestMemory: { seen: new Map() } }, clock = { t: 1e9 }
  const first = wornKit(shared, clock)
  assert.notEqual((await first.prepare()).done, true, 'helmet and leggings are missing: asked for')
  assert.ok(first.asked.includes('iron_helmet'), first.asked.join())
  clock.t += 5 * 60000
  assert.notEqual((await wornKit(shared, clock, { iron: 3 }).prepare()).done, true, 'iron came in: still made')
  clock.t += 9 * 60000
  assert.notEqual((await wornKit(shared, clock, { iron: 3 }).prepare()).done, true, 'nine minutes since the iron rose')
  clock.t += 60000
  const late = wornKit(shared, clock, { iron: 3 })
  const helmetPassed = await late.prepare()
  assert.ok(late.lines.some(line => /ネザー用の iron_helmet を 10 分用意できないため、今ある防具で進みます/.test(line)), late.lines.join('\n'))
  assert.notEqual(helmetPassed.done, true, 'the leggings are asked for in their turn')
  assert.ok(late.asked.includes('iron_leggings') && !late.asked.includes('iron_helmet'), late.asked.join())
  clock.t += 10 * 60000
  const go = wornKit(shared, clock, { iron: 3 })
  assert.equal((await go.prepare()).done, true, 'both passed: the kit is accepted with the chestplate alone')
  assert.ok(!go.lines.some(line => /iron_helmet を 10 分/.test(line)), 'each piece is said once')
  release(shared)
  clock.t += 31 * 60000
  const again = wornKit(shared, clock, { iron: 3 })
  assert.notEqual((await again.prepare()).done, true, 'after the skip the pieces are asked for again')
  assert.ok(again.asked.includes('iron_helmet'))
})

test('without keepInventory a broken piece is waited for as before', async () => {
  const shared = { playerChestMemory: { seen: new Map() } }, clock = { t: 1e9 }
  assert.notEqual((await wornKit(shared, clock, { keep: false }).prepare()).done, true)
  clock.t += 60 * 60000
  const late = wornKit(shared, clock, { keep: false })
  assert.notEqual((await late.prepare()).done, true)
  assert.ok(late.asked.includes('iron_helmet'))
})
