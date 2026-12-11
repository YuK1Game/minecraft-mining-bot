'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const bank = require('../src/modes/valuables-bank')
const { pearlsHeld } = require('../src/modes/nether/warped-forest')

const pending = reason => ({ done: false, phase: 'working', reason })
const origin = { x: 100, y: 64, z: 100 }
const chest = { x: 103, y: 64, z: 103 }

function scene (rows, chestSlots = []) {
  const items = rows.map(([name, count], slot) => ({ name: 'minecraft:' + name, count, slot }))
  const seen = new Map([[`${chest.x},${chest.y},${chest.z}`, [...chestSlots.map(([name, count]) => ({ name: 'minecraft:' + name, count })), ...Array(54 - chestSlots.length).fill(null)]]])
  const stored = [], said = []
  const ctx = {
    shared: { playerHouse: { origin }, playerChestMemory: { seen } },
    log: line => said.push(line),
    runtime: { inventory: () => ({ known: true, items }) },
    supplies: {
      store: async (pos, name, amount) => {
        stored.push([name, amount])
        const row = items.find(r => r.name === 'minecraft:' + name)
        const slots = seen.get(`${pos.x},${pos.y},${pos.z}`)
        slots[slots.indexOf(null)] = { name: 'minecraft:' + name, count: row.count }
        row.count = 0
        return { done: true, reason: name + ' stored' }
      }
    }
  }
  return { ctx, items, stored, said, seen }
}

test('before a nether trip each valuable carried goes into the home chest, and the goals count it there', async () => {
  const s = scene([['ender_pearl', 6], ['blaze_powder', 14], ['cobblestone', 30]], [['ender_pearl', 2]])
  const n = {}
  let walked = 0
  const approach = async () => { walked++; return true }
  assert.equal(pearlsHeld(s.ctx), 8)
  let out = await bank.stash(s.ctx, n, chest, { pending, now: 1000, approach })
  assert.match(out.reason, /stored/)
  assert.deepEqual(s.stored[0], ['ender_pearl', 8])
  out = await bank.stash(s.ctx, n, chest, { pending, now: 2000, approach })
  assert.deepEqual(s.stored[1], ['blaze_powder', 14])
  assert.equal(await bank.stash(s.ctx, n, chest, { pending, now: 3000, approach }), null)
  assert.equal(n.stash, undefined)
  assert.equal(walked, 2)
  // Counted from the chest: nothing carried, 8 pearls and 14 powder at home.
  assert.equal(pearlsHeld(s.ctx), 8)
  assert.equal(bank.stashed(s.ctx, 'blaze_powder'), 14)
  assert.match(s.said.join('\n'), /ender_pearl 6 個を本拠点のチェスト/)
})

test('a stash that does not come in time is let go for a while', async () => {
  const s = scene([['ender_pearl', 3]])
  const n = {}
  let there = false
  const approach = async () => there
  assert.match((await bank.stash(s.ctx, n, chest, { pending, now: 1000, approach })).reason, /預けに戻ります/)
  // The walk is no part of the stash's time.
  assert.match((await bank.stash(s.ctx, n, chest, { pending, now: 1000 + bank.STASH_MS + 1, approach })).reason, /預けに戻ります/)
  there = true
  s.ctx.supplies.store = async () => ({ done: false, reason: 'the chest does not answer' })
  const at = 1000 + bank.STASH_MS + 2
  assert.match((await bank.stash(s.ctx, n, chest, { pending, now: at, approach })).reason, /does not answer/)
  assert.match((await bank.stash(s.ctx, n, chest, { pending, now: at + bank.STASH_MS, approach })).reason, /does not answer/)
  assert.equal(await bank.stash(s.ctx, n, chest, { pending, now: at + bank.STASH_MS + 1, approach }), null)
  assert.equal(await bank.stash(s.ctx, n, chest, { pending, now: at + bank.STASH_MS + 60000, approach }), null)
  assert.match(s.said.join('\n'), /4 分預けられなかったため、持ったまま進みます/)
  // A walk that never gets there is let go too.
  const m = {}
  there = false
  await bank.stash(s.ctx, m, chest, { pending, now: 1000, approach })
  assert.equal(await bank.stash(s.ctx, m, chest, { pending, now: 1000 + bank.WALK_MS + 1, approach }), null)
  assert.match(s.said.at(-1), /15 分歩いても預けられなかった/)
})

test('before the eyes are made what waits at home is taken back', async () => {
  const s = scene([], [['ender_pearl', 6], ['blaze_powder', 14]])
  const asked = []
  const acquire = async (name, count) => {
    asked.push([name, count])
    const slots = s.seen.get(`${chest.x},${chest.y},${chest.z}`)
    const i = slots.findIndex(slot => slot?.name === name)
    s.items.push({ name, count: slots[i].count, slot: s.items.length })
    slots[i] = null
    return { done: true, reason: 'taken' }
  }
  const state = {}
  assert.match((await bank.fetch(s.ctx, state, { acquire, now: 1000 })).reason, /取り出しました/)
  assert.match((await bank.fetch(s.ctx, state, { acquire, now: 2000 })).reason, /取り出しました/)
  assert.equal(await bank.fetch(s.ctx, state, { acquire, now: 3000 }), null)
  assert.deepEqual(asked, [['minecraft:ender_pearl', 6], ['minecraft:blaze_powder', 14]])
  assert.equal(pearlsHeld(s.ctx), 6)
})

test('the stash goes into a home chest with room, not the full base chest', () => {
  const s = scene([])
  const base = { x: 105, y: 64, z: 105 }, far = { x: 400, y: 64, z: 400 }, roomy = { x: 101, y: 64, z: 101 }
  s.seen.clear()
  s.seen.set(`${base.x},${base.y},${base.z}`, Array(54).fill({ name: 'minecraft:dirt', count: 64 }))
  s.seen.set(`${far.x},${far.y},${far.z}`, Array(54).fill(null))
  s.seen.set(`${roomy.x},${roomy.y},${roomy.z}`, [...Array(50).fill({ name: 'minecraft:dirt', count: 64 }), ...Array(4).fill(null)])
  assert.deepEqual(bank.chestFor(s.ctx.shared, base), roomy)
  // One that already holds pearls, with a slot free, comes first.
  s.seen.set(`${chest.x},${chest.y},${chest.z}`, [{ name: 'minecraft:ender_pearl', count: 6 }, ...Array(52).fill({ name: 'minecraft:dirt', count: 64 }), null])
  assert.deepEqual(bank.chestFor(s.ctx.shared, base), chest)
})

test('in the skip one more stash is tried when the Bot is at home anyway', async () => {
  const s = scene([['blaze_powder', 14]])
  let feet = { x: 300, y: 64, z: 300 }
  s.ctx.getFeet = () => feet
  const n = { stashSkipUntil: 10 * 60000 }
  const approach = async () => true
  assert.equal(await bank.stash(s.ctx, n, chest, { pending, now: 1000, approach }), null, 'far from home: the skip holds')
  feet = { x: 103.5, y: 64, z: 103.5 }
  assert.match((await bank.stash(s.ctx, n, chest, { pending, now: 2000, approach })).reason, /stored/)
  assert.equal(await bank.stash(s.ctx, n, chest, { pending, now: 3000, approach }), null)
  assert.equal(n.stashHomeTried, undefined)
})

test('in the nether the count read last on the overworld is given', () => {
  const s = scene([['ender_pearl', 1]], [['ender_pearl', 6]])
  let dimension = 'overworld'
  s.ctx.runtime.raw = () => ({ dimension })
  s.ctx.memory = { nether: {} }
  assert.equal(pearlsHeld(s.ctx), 7)
  assert.deepEqual(s.ctx.memory.nether.stashSeen, { ender_pearl: 6, ender_eye: 0 })
  // A restart in the nether: the overworld's chests are not read there.
  dimension = 'nether'
  s.seen.clear()
  assert.equal(pearlsHeld(s.ctx), 7)
  assert.equal(bank.stashed(s.ctx, 'ender_pearl'), 6)
})

test('in the nether the overworld home chests are read from the chest index file', () => {
  const fs = require('fs'), path = require('path')
  const realm = 'test-stash-' + process.pid
  const file = require('../src/modes/player-chest-index').indexFile(path.join(__dirname, '..'), realm)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify({ version: 1, realmId: realm, chests: {
    'overworld:103,64,103': { dimension: 'overworld', position: chest, items: { 'minecraft:ender_pearl': 6, 'minecraft:blaze_powder': 14 } },
    'overworld:900,64,900': { dimension: 'overworld', position: { x: 900, y: 64, z: 900 }, items: { 'minecraft:ender_pearl': 9 } },
    'nether:103,64,103': { dimension: 'nether', position: chest, items: { 'minecraft:ender_pearl': 5 } }
  } }))
  try {
    const s = scene([['ender_pearl', 8]])
    s.seen.clear()
    s.ctx.runtime.raw = () => ({ dimension: 'nether', realm: { id: realm } })
    s.ctx.memory = { nether: {} }
    assert.equal(pearlsHeld(s.ctx), 14)
    assert.equal(bank.stashed(s.ctx, 'blaze_powder'), 14)
  } finally { fs.rmSync(file, { force: true }) }
})

test('no count is kept before the home chests are in the memory', () => {
  const s = scene([])
  s.seen.clear()
  s.ctx.runtime.raw = () => ({ dimension: 'overworld' })
  s.ctx.memory = { nether: {} }
  assert.equal(bank.stashed(s.ctx, 'ender_pearl'), 0)
  assert.equal(s.ctx.memory.nether.stashSeen, undefined)
})

// Live 2026-12-11 23:44-23:50 JST: the fetch's six minutes went on a walk home that turned back and forth 43-57 m off;
// the skip that followed let the stronghold step go on without the eyes for half an hour.
test('the fetch box counts from home, the walk has its own; a required fetch is never given up', async () => {
  const s = scene([], [['ender_eye', 14]])
  let feet = { x: 160, y: 64, z: 103 }
  s.ctx.getFeet = () => feet
  const acquire = async () => ({ done: false, phase: 'working', reason: 'walking' })
  const state = {}
  const minute = 60000
  assert.equal((await bank.fetch(s.ctx, state, { acquire, now: 0 })).reason, 'walking')
  assert.equal((await bank.fetch(s.ctx, state, { acquire, now: 10 * minute })).reason, 'walking', 'away from home the six minutes do not run')
  feet = { x: 104, y: 64, z: 104 }
  assert.equal((await bank.fetch(s.ctx, state, { acquire, now: 11 * minute })).reason, 'walking')
  assert.equal(await bank.fetch(s.ctx, state, { acquire, now: 18 * minute }), null, 'six minutes at home: given up')
  assert.ok(state.fetchSkipUntil > 18 * minute)
  assert.equal((await bank.fetch(s.ctx, state, { acquire, now: 19 * minute, required: true })).reason, 'walking', 'required: the skip does not hold it')
  assert.equal(state.fetchSkipUntil, undefined)
  assert.equal((await bank.fetch(s.ctx, state, { acquire, now: 40 * minute, required: true })).reason, 'walking', 'required: never given up')
  assert.match(s.said.at(-1), /これがないと進めないため、続けて取りに行きます/)
})
