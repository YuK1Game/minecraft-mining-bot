'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { makeSword, swings, parts, IDLE_LOOKS, REST_MS } = require('../src/modes/nether/hunt-sword')

const item = (name, count = 1, left = null) => ({ name: 'minecraft:' + name, count, ...(left == null ? {} : { durabilityKnown: true, durabilityRemaining: left }) })
const pending = reason => ({ done: false, reason })

function world (items, { makes = true } = {}) {
  const lines = [], asked = []
  const ctx = {
    log: line => lines.push(line),
    runtime: { inventory: () => ({ items }) },
    supplies: { acquire: async (name, want) => { asked.push([name, want]); if (makes) items.push(item('stone_sword', 1, 131)); return { reason: makes ? 'made' : '作業台を置ける場所がありません' } } },
    operations: { playerWorkstations: { recoverNearby: async () => [{ phase: 'completed' }] } }
  }
  return { ctx, lines, asked }
}

test('swings count every sword carried, and an unread sword decides nothing', () => {
  assert.equal(swings([item('stone_sword', 1, 12), item('iron_sword', 1, 5), item('stone_pickaxe', 1, 90)]), 17)
  assert.equal(swings([item('stone_sword', 1)]), Infinity)
  assert.equal(swings([]), 0)
})

test('the parts of one stone sword: two cobblestone over the kept ones, a stick, a table', () => {
  assert.equal(parts([item('cobblestone', 26), item('stick', 1), item('crafting_table', 1)]), true)
  assert.equal(parts([item('cobblestone', 25), item('stick', 1), item('crafting_table', 1)]), false, 'the cobblestone kept for a shelter is not a sword')
  assert.equal(parts([item('cobblestone', 64), item('oak_log', 1)]), false, 'a log is four planks: the table takes them all')
  assert.equal(parts([item('cobblestone', 64), item('oak_log', 2)]), true)
  assert.equal(parts([item('cobblestone', 64), item('oak_planks', 2)], { table: true }), true)
})

test('a sword about to break is made where the Bot stands, and the table is taken back', async () => {
  const items = [item('stone_sword', 1, 12), item('cobblestone', 60), item('stick', 2), item('crafting_table', 1)]
  const { ctx, lines, asked } = world(items), nether = {}
  const out = await makeSword(ctx, nether, { pending, now: 1000 })
  assert.equal(out.done, false)
  assert.deepEqual(asked, [['stone_sword', 2]])
  assert.match(lines[0], /剣の残りが 12 回のため、持っている丸石と棒で石の剣をここで作ります/)
  assert.match(lines[1], /石の剣を作りました（作業台は持ち物に戻しました）/)
  assert.equal(await makeSword(ctx, nether, { pending, now: 2000 }), null, 'with a fresh sword nothing is made')
})

test('a sword with swings left, or a bag without the parts, makes nothing', async () => {
  const fresh = world([item('stone_sword', 1, 80), item('cobblestone', 60), item('stick', 2), item('crafting_table', 1)])
  assert.equal(await makeSword(fresh.ctx, {}, { pending }), null)
  const bare = world([item('stone_sword', 1, 3), item('cobblestone', 60)])
  assert.equal(await makeSword(bare.ctx, {}, { pending }), null)
  assert.equal(bare.asked.length, 0)
})

test('a making that brings no sword ends after its looks and rests', async () => {
  const items = [item('stone_sword', 1, 3), item('cobblestone', 60), item('stick', 2), item('crafting_table', 1)]
  const { ctx, lines } = world(items, { makes: false }), nether = {}
  let out = null
  for (let i = 0; i < IDLE_LOOKS; i++) out = await makeSword(ctx, nether, { pending, now: 1000 + i })
  assert.equal(out, null)
  assert.match(lines.at(-1), /石の剣をここでは作れませんでした（作業台を置ける場所がありません）。10 分はここでは作りません/)
  assert.equal(await makeSword(ctx, nether, { pending, now: 5000 }), null)
  assert.notEqual(await makeSword(ctx, nether, { pending, now: 1000 + REST_MS + 10 }), null, 'asked again after the rest')
})

test('the sword\'s wear counts the blows that landed, whoever swung, and notes the contact', () => {
  const { wear } = require('../src/modes/nether/hunt-sword')
  const sword = left => [{ name: 'minecraft:stone_sword', count: 1, durabilityKnown: true, durabilityRemaining: left }]
  const hunt = {}
  wear(hunt, sword(98), 1000)
  assert.equal(hunt.worn ?? 0, 0)
  assert.equal(hunt.contactAt, undefined)
  // Eight blows of the fight (live 2026-12-10 11:19:00-11:19:03 JST).
  wear(hunt, sword(90), 5000)
  assert.equal(hunt.worn, 8)
  assert.equal(hunt.contactAt, 5000)
  // A new sword made: more swings left is no blow. Wear not received: nothing is read.
  wear(hunt, [...sword(90), ...sword(131)], 6000)
  wear(hunt, [{ name: 'minecraft:stone_sword', count: 1 }], 7000)
  assert.equal(hunt.worn, 8)
  assert.equal(hunt.contactAt, 5000)
  wear(hunt, [...sword(89), ...sword(131)], 8000)
  assert.equal(hunt.worn, 9)
})
