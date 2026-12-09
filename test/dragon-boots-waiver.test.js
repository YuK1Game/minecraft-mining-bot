'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { bootsWaived, noteNether, noteOverworld, goldAtHand, WAIT_MS, TRIPS, REST_MS } = require('../src/modes/nether/boots-waiver')

function bot ({ keep = true, items = [], chests = [], worn = [] } = {}) {
  const logs = []
  const ctx = {
    shared: { playerChestMemory: { seen: new Map(chests.map((slots, i) => [`c${i}`, slots])) } },
    log: line => logs.push(line),
    runtime: {
      host: () => ({ meta: { startGame: { gamerules: [{ name: 'keepInventory', value: keep }] } } }),
      raw: () => ({}),
      inventory: () => ({ items }),
      armor: () => ({ worn })
    }
  }
  return { ctx, logs }
}
const item = (name, count) => ({ name: 'minecraft:' + name, count })

test('gold at hand counts ingots, raw gold and nuggets, carried and banked', () => {
  const { ctx } = bot({ items: [item('gold_ingot', 1), item('gold_nugget', 10)], chests: [[item('raw_gold', 1), item('gold_nugget', 8)]] })
  assert.equal(goldAtHand(ctx), 4)
})

test('with no gold at hand the boots are waited for five minutes, then the kit goes on without them', () => {
  const { ctx, logs } = bot()
  let now = 1e9
  assert.equal(bootsWaived(ctx, now), false)
  assert.equal(bootsWaived(ctx, now + WAIT_MS - 1), false)
  assert.equal(bootsWaived(ctx, now + WAIT_MS), true)
  assert.equal(bootsWaived(ctx, now + WAIT_MS + 1000), true)
  assert.equal(logs.length, 1)
  assert.match(logs[0], /金のブーツなしでネザーへ入ります/)
})

test('the boots are never waived when a death loses the bag, or when gold for a pair is at hand', () => {
  const lossy = bot({ keep: false })
  assert.equal(bootsWaived(lossy.ctx, 1e9), false)
  assert.equal(bootsWaived(lossy.ctx, 1e9 + WAIT_MS * 3), false)
  const rich = bot({ chests: [[item('gold_nugget', 36)]] })
  assert.equal(bootsWaived(rich.ctx, 1e9), false)
  assert.equal(bootsWaived(rich.ctx, 1e9 + WAIT_MS * 3), false)
  assert.equal(rich.ctx.shared.netherBootsWait, undefined)
})

test('three arrivals without boots inside an hour ask for the boots again for two hours, then the waiver returns', () => {
  const { ctx, logs } = bot()
  let now = 1e9
  bootsWaived(ctx, now)
  now += WAIT_MS
  for (let trip = 0; trip < TRIPS; trip++) {
    assert.equal(bootsWaived(ctx, now), true, `trip ${trip}`)
    noteNether(ctx, now); noteNether(ctx, now + 1000)
    now += 5 * 60000
    noteOverworld(ctx)
  }
  assert.equal(ctx.shared.netherBootsWait.trips.length, TRIPS)
  assert.equal(bootsWaived(ctx, now), false)
  assert.match(logs.at(-1), /金を掘って金のブーツを用意します/)
  assert.equal(bootsWaived(ctx, now + REST_MS - 1), false)
  assert.equal(bootsWaived(ctx, now + REST_MS), true)
})

test('an arrival with gold boots on is not counted, and long trips never use the waiver up', () => {
  const shod = bot({ worn: [item('golden_boots', 1)] })
  shod.ctx.shared.netherBootsWait = { since: 0, trips: [] }
  noteNether(shod.ctx, 1e9)
  assert.equal(shod.ctx.shared.netherBootsWait.trips.length, 0)

  const { ctx } = bot()
  let now = 1e9
  bootsWaived(ctx, now)
  now += WAIT_MS
  for (let trip = 0; trip < 6; trip++) {
    assert.equal(bootsWaived(ctx, now), true, `trip ${trip}`)
    noteNether(ctx, now)
    now += 40 * 60000
    noteOverworld(ctx)
  }
})

// The kit itself (src/modes/dragon-supplies.js `prepare`): live 2026-12-09 05:22-13:27 JST the nether kit stood on
// 「golden_boots 0/1 ← gold_ingot 0/4 ← raw_gold 0/4」 with no gold carried or banked.
const { createDragonSupplies } = require('../src/modes/dragon-supplies')

function kitBot ({ keep, clock, shared, extra = [] }) {
  const items = [['iron_pickaxe', 1], ['iron_sword', 1], ['shield', 1], ['flint_and_steel', 1], ['bow', 1], ['cooked_beef', 32], ['cobblestone', 128], ['arrow', 32], ...extra]
    .map(([name, count], slot) => ({ slot, name: 'minecraft:' + name, count }))
  const lines = [], needs = []
  const ctx = { operations: {},
    runtime: { raw: () => ({ dimension: 'overworld' }), host: () => ({ meta: { startGame: { gamerules: [{ name: 'keepinventory', value: keep }] } } }), inventory: () => ({ known: true, items: items.map(i => ({ ...i })) }), armor: () => ({ known: true, worn: ['iron_helmet', 'iron_chestplate', 'iron_leggings'].map(n => ({ name: 'minecraft:' + n, count: 1 })) }) },
    getBlock: () => null, cancelled: () => false, getFeet: () => ({ x: 0, y: 64, z: 0 }), shared, now: () => clock(), memory: { early: {} }, log: line => lines.push(line), judge: { need: (name, have, target) => { needs.push(name) } } }
  return { s: createDragonSupplies(ctx), lines, needs }
}

test('the nether kit is complete without gold boots once no gold has been at hand for five minutes under keepInventory', async () => {
  let now = 1e9
  const shared = { playerChestMemory: { seen: new Map() } }
  const first = kitBot({ keep: true, clock: () => now, shared })
  assert.notEqual((await first.s.prepare('nether').catch(error => ({ error }))).done, true, 'first the boots are asked for')
  assert.ok(first.needs.includes('golden_boots'), first.needs.join(','))
  now += WAIT_MS + 1000
  const late = kitBot({ keep: true, clock: () => now, shared })
  const out = await late.s.prepare('nether')
  assert.equal(out.done, true, out.reason)
  assert.ok(late.lines.some(line => /金のブーツなしでネザーへ入ります/.test(line)), late.lines.join('\n'))
  assert.ok(!late.needs.includes('golden_boots'))
})

test('without keepInventory, or with gold for a pair in the bag, the kit keeps asking for the boots', async () => {
  let now = 1e9
  const lossy = { playerChestMemory: { seen: new Map() } }
  await kitBot({ keep: false, clock: () => now, shared: lossy }).s.prepare('nether').catch(() => null)
  now += WAIT_MS * 4
  const again = kitBot({ keep: false, clock: () => now, shared: lossy })
  assert.notEqual((await again.s.prepare('nether').catch(error => ({ error }))).done, true)
  assert.ok(again.needs.includes('golden_boots'))

  const rich = { playerChestMemory: { seen: new Map() } }
  await kitBot({ keep: true, clock: () => now, shared: rich, extra: [['gold_nugget', 40]] }).s.prepare('nether').catch(() => null)
  now += WAIT_MS * 4
  const made = kitBot({ keep: true, clock: () => now, shared: rich, extra: [['gold_nugget', 40]] })
  assert.notEqual((await made.s.prepare('nether').catch(error => ({ error }))).done, true)
  assert.ok(made.needs.includes('golden_boots'))
})
