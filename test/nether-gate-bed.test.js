'use strict'

// A bed by the overworld gate, under keepInventory (src/modes/nether/gate-bed.js).
// Live 2026-12-09 JST: after each death in the nether the Bot woke in the house, 185 m from the gate
// (15462,72,11654); the walk back took ten minutes and more (17:21-17:32, 18:29-18:41).
// Real: gate-bed.js, the walkable-cell fill (player-drops.js), the bed stands (house/house-spawn.js), the home-chest
// rule (dragon-stored-items.js), the keepInventory rule. Stand-in: a flat stone floor at y 71 with the gate at
// (100,72,100); the hands move the feet; placing writes the two bed cells; using the bed answers with the server's
// notice of the place to wake.
const test = require('node:test')
const assert = require('node:assert/strict')
const { carry, place, woolAtHand, TRIES, REST_MS, CARRY_MS } = require('../src/modes/nether/gate-bed')

const GATE = { x: 100, y: 72, z: 100 }
const HOUSE = { x: 0, y: 72, z: 0 }
const large = rows => { const slots = Array.from({ length: 54 }, (_, slot) => ({ slot, name: null, count: 0 })); rows.forEach(([name, count], i) => { slots[i] = { slot: i, name: 'minecraft:' + name, count } }); return slots }

function scene ({ keep = true, items = [], feet = { x: 104.5, y: 72, z: 100.5 }, floor = () => true, chests = [] } = {}) {
  const clock = { t: 1e9 }, lines = [], asked = [], walks = [], beds = new Set()
  const bag = { known: true, items: items.map(([name, count], slot) => ({ slot, name: 'minecraft:' + name, count })) }
  const state = { feet: { ...feet }, notice: true }
  const getBlock = (x, y, z) => {
    if (beds.has(`${x},${y},${z}`)) return { known: true, name: 'minecraft:bed', boundingBox: 'block' }
    if (x === GATE.x && z === GATE.z && y >= GATE.y && y <= GATE.y + 2) return { known: true, name: 'minecraft:portal', boundingBox: 'empty' }
    if (y <= 71 && floor(x, z)) return { known: true, name: 'minecraft:stone', boundingBox: 'block' }
    return { known: true, name: 'minecraft:air', boundingBox: 'empty' }
  }
  const shared = { playerHouse: { origin: HOUSE }, playerChestMemory: { seen: new Map(chests.map(([id, rows]) => [id, large(rows)])) } }
  const ctx = {
    shared, getBlock, getFeet: () => state.feet, now: () => clock.t, cancelled: () => false, log: line => lines.push(line),
    runtime: { raw: () => ({ dimension: 'overworld' }), inventory: () => bag, host: () => ({ meta: { startGame: { gamerules: [{ name: 'keepinventory', value: keep }] } } }) },
    hands: { walk: async to => { walks.push(to); state.feet = { x: to.x, y: to.y, z: to.z }; return true } },
    supplies: { acquire: async (name, count) => { asked.push([name, count]); return { done: false, reason: `${name} を用意しています。` } } },
    operations: { interactions: {
      previewUseBed: bed => ({ ready: Math.hypot(state.feet.x - bed.x - 0.5, state.feet.z - bed.z - 0.5) <= 3 }),
      useBed: async bed => { if (state.notice) shared.lastSpawnSet = { type: 0, dimension: 0, position: { ...bed }, at: Date.now() } },
      wakeBed: async () => {}
    } }
  }
  const ports = {
    preview: () => true,
    place: async (item, plan) => { beds.add(`${plan.position.x},${plan.position.y},${plan.position.z}`); beds.add(`${plan.head.x},${plan.head.y},${plan.head.z}`); bag.items = bag.items.filter(row => row.name !== item); return true }
  }
  const n = { homeGate: GATE }
  return { ctx, n, ports, clock, lines, asked, walks, beds, bag, state, shared, set: (to) => { state.feet = { ...to } }, place: () => place(ctx, n, GATE, { ports, sleep: async () => {} }) }
}

test('by the gate a carried bed is set down 5-12 m from it, used once, and the notice makes it the place to wake', async () => {
  const s = scene({ items: [['bed', 1], ['cobblestone', 64]] })
  const first = await s.place()
  assert.equal(first?.done, false)
  assert.ok(s.n.gateBed.bed, 'the bed stands: ' + s.lines.join('\n'))
  const d = Math.hypot(s.n.gateBed.bed.x - GATE.x, s.n.gateBed.bed.z - GATE.z)
  assert.ok(d >= 5 && d <= 12, `distance from the gate ${d}`)
  assert.equal(s.bag.items.some(row => row.name === 'minecraft:bed'), false, 'the bed left the bag')
  assert.equal(s.n.gateBed.spawnAt, undefined, 'not used yet')
  const second = await s.place()
  assert.equal(second?.done, false)
  assert.ok(s.n.gateBed.spawnAt > 0)
  assert.ok(s.lines.some(line => /起きる場所をゲートの横のベッド/.test(line)), s.lines.join('\n'))
  assert.equal(await s.place(), null, 'set: the gate is next')
  // The house's bed used again later: the gate's bed is used again on the next trip.
  s.shared.lastSpawnSet = { type: 0, dimension: 0, position: { x: 3, y: 72, z: 3 }, at: Date.now() + 1 }
  assert.equal((await s.place())?.done, false)
  assert.equal(await s.place(), null)
  // Received as gone, with none carried: the trip goes on without one.
  s.beds.clear()
  assert.equal(await s.place(), null)
  assert.equal(s.n.gateBed.bed, undefined)
})

test('not under keepInventory, far from the gate, or with no bed carried: nothing is done', async () => {
  assert.equal(await scene({ keep: false, items: [['bed', 1]] }).place(), null)
  const far = scene({ items: [['bed', 1]], feet: { x: 140.5, y: 72, z: 100.5 } })
  assert.equal(await far.place(), null)
  assert.equal(far.walks.length, 0)
  assert.equal(await scene({ items: [['cobblestone', 64]] }).place(), null)
})

test('no flat pair of cells, or no notice: six passes, then the trip goes on without the bed for two hours', async () => {
  // A pillar of five cells east of the gate with nothing round it: no cell 5 m from the gate to set a bed on.
  const ledge = scene({ items: [['bed', 1]], floor: (x, z) => z === 100 && x >= 100 && x <= 104 })
  let out = null
  for (let i = 0; i < TRIES; i++) out = await ledge.place()
  assert.equal(out, null, ledge.lines.join('\n'))
  assert.ok(ledge.n.gateBed.restUntil >= ledge.clock.t + REST_MS)
  assert.ok(ledge.lines.some(line => /ベッドなしでゲートをくぐります/.test(line)))
  assert.equal(await ledge.place(), null)
  assert.equal(ledge.bag.items.some(row => row.name === 'minecraft:bed'), true, 'the bed is still carried')
  // The bed stands but the server never names it.
  const mute = scene({ items: [['bed', 1]] })
  mute.state.notice = false
  await mute.place()
  for (let i = 0; i < TRIES - 1; i++) assert.equal((await mute.place())?.done, false, `pass ${i}`)
  assert.equal(await mute.place(), null)
  assert.ok(mute.lines.some(line => /起きる場所の通知が届きません/.test(line)), mute.lines.join('\n'))
})

test('at home the bed is made only from wool at hand, for five minutes of its own steps at most', async () => {
  const home = { x: 8.5, y: 72, z: 8.5 }
  const none = scene({ feet: home })
  assert.equal(await carry(none.ctx, none.n), null, 'no wool: no bed is asked for')
  const mixed = scene({ feet: home, items: [['white_wool', 2], ['gray_wool', 2]] })
  assert.equal(woolAtHand(mixed.ctx) < 3, true)
  assert.equal(await carry(mixed.ctx, mixed.n), null, 'two and two of different colours are not three')
  const s = scene({ feet: home, items: [['white_wool', 1]], chests: [['3,72,3', [['white_wool', 2]]], ['300,72,300', [['white_wool', 9]]]] })
  assert.equal(woolAtHand(s.ctx), 3, 'the bag and the home\'s chest; the far chest is not counted')
  assert.equal((await carry(s.ctx, s.n))?.done, false)
  assert.deepEqual(s.asked, [['white_wool', 3]], 'the wool is asked for by its own name: the chest is read for exact names')
  // With the three carried, the bed itself.
  s.bag.items = [{ slot: 0, name: 'minecraft:white_wool', count: 3 }]
  assert.equal((await carry(s.ctx, s.n))?.done, false)
  assert.deepEqual(s.asked.at(-1), ['bed', 1])
  assert.equal(s.lines.filter(line => /家の羊毛でベッドを 1 つ用意します/.test(line)).length, 1)
  // Away from home nothing is asked: no walk back for a bed.
  s.set({ x: 104.5, y: 72, z: 100.5 })
  assert.equal(await carry(s.ctx, s.n), null)
  s.set(home)
  // Other steps' hour between two looks is not charged; its own five minutes are.
  s.clock.t += 60 * 60000
  assert.equal((await carry(s.ctx, s.n))?.done, false)
  for (let ms = 0; ms <= CARRY_MS; ms += 30000) { s.clock.t += 30000; await carry(s.ctx, s.n) }
  assert.equal(await carry(s.ctx, s.n), null)
  assert.ok(s.n.gateBed.restUntil > s.clock.t)
  assert.ok(s.lines.some(line => /ベッドなしで出発します/.test(line)))
  // With one carried, or one standing, nothing more is made.
  const carried = scene({ feet: home, items: [['bed', 1], ['white_wool', 3]] })
  assert.equal(await carry(carried.ctx, carried.n), null)
  assert.equal(await carry(scene({ keep: false, feet: home, items: [['white_wool', 3]] }).ctx, { homeGate: GATE }), null)
})
