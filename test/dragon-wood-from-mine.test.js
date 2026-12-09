'use strict'

// Logs banked in a mine's room are asked for when the place the Bot stands in was left as spent for logs, though logs
// are in view there (src/modes/dragon-supplies.js `acquire`, src/modes/gather-spent-place.js `knownSpent`).
// Live 2026-12-09 19:34-20:03 JST: round the house (15340, 11515) the trees in view gave no log (crowns out of reach,
// trunks beside water), the place was left as spent at 19:45, and the tunnel's pickaxes stood on 「stone_pickaxe 2/3
// ← stick 0/2 ← planks 0/2 ← log 0/1」 while the mine's upper room held five oak logs (chest record of 18:16,
// (15355, 16, 11503)). The rooms were asked only with no log in view.
const test = require('node:test')
const assert = require('node:assert/strict')
const { createDragonSupplies } = require('../src/modes/dragon-supplies')
const mining = require('../src/modes/mining/mine-controller')
const { RESERVE } = require('../src/modes/wood-reserve')

const air = { known: true, name: 'minecraft:air', boundingBox: 'empty', extra: [] }
const solid = name => ({ known: true, name: 'minecraft:' + name, boundingBox: 'block', extra: [] })
// Grass at y 64, one oak trunk of four logs at (5, 65..68, 0), the feet at (0, 65, 0).
const getBlock = (x, y, z) => y <= 64 ? solid('grass_block') : x === 5 && z === 0 && y <= 68 ? solid('oak_log') : air

function supplies (t, shared) {
  const asked = []
  t.mock.method(mining, 'enabled', () => true)
  t.mock.method(mining, 'fetchMine', async (ctx, request) => { asked.push(request); return { done: false, phase: 'working', reason: 'log を取りに下ります。' } })
  t.mock.method(mining, 'beforeSurfaceSupply', async () => ({ done: false, phase: 'working', reason: '木へ向かいます。' }))
  const items = [{ slot: 0, name: 'minecraft:stone_sword', count: 1 }, { slot: 1, name: 'minecraft:cobblestone', count: 64 }]
  const ctx = { operations: {}, runtime: { raw: () => ({ dimension: 'overworld' }), inventory: () => ({ known: true, items: items.map(i => ({ ...i })) }), armor: () => ({ known: true, worn: [] }) },
    getBlock, cancelled: () => false, getFeet: () => ({ x: 0.5, y: 65, z: 0.5 }), shared, now: () => 1e9, memory: { early: {} }, log () {}, judge: { need () {} } }
  return { s: createDragonSupplies(ctx), asked }
}

test('with a log in view the trees are the source; at a place left as spent the mine\'s room is asked first, for the reserve', async t => {
  const fresh = supplies(t, { playerChestMemory: { seen: new Map() } })
  const first = await fresh.s.acquire('log', 1)
  assert.equal(fresh.asked.length, 0, 'a tree stands in view: no trip down a mine')
  assert.match(first.reason, /木へ向かいます/)

  const spent = supplies(t, { playerChestMemory: { seen: new Map() }, gatherSpent: { log: { have: 0, since: 1e9, seen: 1e9, at: { x: 128, z: 0 }, turn: 1, left: [{ x: 3, z: -4, at: 1e9 - 20 * 60000 }] } } })
  const out = await spent.s.acquire('log', 1)
  assert.deepEqual(spent.asked, [{ name: 'log', target: RESERVE }])
  assert.match(out.reason, /取りに下ります/)
})
