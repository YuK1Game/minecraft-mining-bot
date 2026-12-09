'use strict'

// The nether kit's pickaxes are ones the hands take for rock (src/modes/dig-tool.js `noPickFor`,
// src/modes/nether/tunnel-pick-budget.js `tripFloor`).
// Live 2026-12-09 20:03-20:31 JST: the kit left with a diamond pickaxe at 345 uses and two stone ones (47 and 131),
// 「523 回分」 for a tunnel of 1,286 cells. The hands keep a diamond pickaxe's last 300 uses for obsidian and ore, so
// 223 cells later, 9 m into the level tunnel, nothing carried dug netherrack; the kit's own check still counted the
// diamond one as a working pickaxe.
const test = require('node:test')
const assert = require('node:assert/strict')
const { createDragonSupplies } = require('../src/modes/dragon-supplies')
const { ONE_STONE, TRIP_STONE } = require('../src/modes/nether/tunnel-pick-budget')

const tool = (name, left) => ({ name, count: 1, durabilityKnown: true, durabilityRemaining: left })
const nether = () => ({ gate: { x: 1932, y: 73, z: 1456 }, fortressGuess: { x: 1960, z: 2104 }, fortressTunnel: { goal: { x: 1960, z: 2104 }, dug: ['1960,114,1470'] } })
const HOUSE = { x: 15334, y: 79, z: 11505 }, GATE = { x: 15462, y: 72, z: 11654 }

function kit (picks, { feet = GATE, shared = { playerChestMemory: { seen: new Map() }, playerHouse: { origin: HOUSE } }, now = () => 1e9, memory = { early: {}, nether: nether() } } = {}) {
  const items = [{ name: 'golden_boots', count: 1 }, tool('iron_sword', 200), { name: 'shield', count: 1 }, { name: 'flint_and_steel', count: 1 }, { name: 'bow', count: 1 },
    { name: 'arrow', count: 32 }, { name: 'cooked_beef', count: 32 }, { name: 'cobblestone', count: 128 }, ...picks]
    .map((item, slot) => ({ ...item, slot, name: 'minecraft:' + item.name }))
  const lines = [], needs = []
  const ctx = { operations: {}, runtime: { raw: () => ({ dimension: 'overworld' }), inventory: () => ({ known: true, items: items.map(i => ({ ...i })) }), armor: () => ({ known: true, worn: ['iron_helmet', 'iron_chestplate', 'iron_leggings'].map(n => ({ name: 'minecraft:' + n, count: 1 })) }) },
    getBlock: () => null, cancelled: () => false, getFeet: () => feet, shared, now, memory, log: line => lines.push(line), judge: { need: (name, have, target) => { needs.push([name, target]) } } }
  return { s: createDragonSupplies(ctx), lines, needs, shared }
}
const asked = (needs, name) => needs.filter(([n]) => n === name).map(([, target]) => target)

test('a diamond pickaxe at the uses kept for obsidian is not the nether kit\'s working pickaxe', async () => {
  const k = kit([tool('diamond_pickaxe', 300)])
  const out = await k.s.prepare('nether').catch(error => ({ error }))
  assert.notEqual(out.done, true)
  assert.deepEqual(asked(k.needs, 'stone_pickaxe').slice(0, 1), [1], JSON.stringify(k.needs))
  // With the tunnel finished the rule is the same: the fortress is rock too.
  const ended = () => ({ ...nether(), fortress: { x: 1960, y: 60, z: 2100 }, fortressTunnel: { ...nether().fortressTunnel, done: true } })
  const done = kit([tool('diamond_pickaxe', 300)], { memory: { early: {}, nether: ended() } })
  assert.notEqual((await done.s.prepare('nether').catch(error => ({ error }))).done, true)
  const fine = kit([tool('diamond_pickaxe', 300), tool('stone_pickaxe', 131)], { memory: { early: {}, nether: ended() } })
  assert.equal((await fine.s.prepare('nether')).done, true)
})

test('below three stone pickaxes\' worth the tunnel\'s pickaxes are made where the Bot is, and not given up after ten minutes', async () => {
  // One stone pickaxe by the gate, 185 m from the house: before, the top-up was left for the house and the kit went in.
  const shared = { playerChestMemory: { seen: new Map() }, playerHouse: { origin: HOUSE } }
  let clock = 1e9
  const one = () => kit([tool('diamond_pickaxe', 300), tool('stone_pickaxe', 131)], { shared, now: () => clock })
  let k = one()
  assert.notEqual((await k.s.prepare('nether').catch(error => ({ error }))).done, true)
  assert.deepEqual(asked(k.needs, 'stone_pickaxe').slice(0, 1), [2], JSON.stringify(k.needs))
  // Twelve minutes of looks without one more: still asked for.
  for (let i = 0; i < 24; i++) { clock += 30000; k = one(); assert.notEqual((await k.s.prepare('nether').catch(error => ({ error }))).done, true) }
  assert.ok(!k.lines.some(line => /今ある/.test(line) && /ツルハシ|pickaxe/.test(line)), k.lines.join('\n'))
  // With three by the gate the rest is the house's: the kit goes in.
  const three = kit([tool('diamond_pickaxe', 300), ...Array.from({ length: TRIP_STONE }, () => tool('stone_pickaxe', ONE_STONE))])
  assert.equal((await three.s.prepare('nether')).done, true)
  // At the house the same three are topped up to the tunnel's whole length.
  const home = kit([tool('diamond_pickaxe', 300), ...Array.from({ length: TRIP_STONE }, () => tool('stone_pickaxe', ONE_STONE))], { feet: { x: HOUSE.x + 5, y: 79, z: HOUSE.z + 5 } })
  assert.notEqual((await home.s.prepare('nether').catch(error => ({ error }))).done, true)
  assert.deepEqual(asked(home.needs, 'stone_pickaxe').slice(0, 1), [TRIP_STONE + 1], JSON.stringify(home.needs))
})

// Live 2026-12-09 20:46 JST: a tree felled by the gate gave five logs, 185 m from the house.
test('with the wood and the cobblestone in the bag the stone pickaxes are made where the Bot stands, past three', async () => {
  const three = Array.from({ length: TRIP_STONE }, () => tool('stone_pickaxe', ONE_STONE))
  const k = kit([tool('diamond_pickaxe', 300), ...three, { name: 'oak_log', count: 5 }])
  assert.notEqual((await k.s.prepare('nether').catch(error => ({ error }))).done, true)
  assert.deepEqual(asked(k.needs, 'stone_pickaxe').slice(0, 1), [TRIP_STONE + 1], JSON.stringify(k.needs))
  // Ten carried: the kit goes in.
  const ten = kit([tool('diamond_pickaxe', 300), ...Array.from({ length: 10 }, () => tool('stone_pickaxe', ONE_STONE)), { name: 'oak_log', count: 2 }])
  assert.equal((await ten.s.prepare('nether')).done, true)
})

// Live 2026-12-09 23:29-23:38 JST: 32 m short of the fortress the stone pickaxes were gone and the Bot came out through
// the gate. In the bag: the diamond pickaxe at 273, a stone sword, 8 cooked cod, no arrow, 73 cobblestone, 2 sticks, 3
// planks, a crafting table, 65 gold nuggets. The kit accepted at 23:05 (`dragonKitFilled.nether`) was judged again from
// its first line.
const { backForPicks, BEGUN } = require('../src/modes/nether/pick-return')
const kitCommit = require('../src/modes/nether/kit-commit')
const dugTunnel = () => ({ ...nether(), fortressTunnel: { goal: { x: 1960, z: 2104 }, dug: Array.from({ length: 600 }, (_, i) => `1960,114,${1470 + i}`) } })

test('back for pickaxes: a tunnel begun, a kit accepted before, items kept on a death, and no pickaxe for rock', () => {
  const bag = [{ ...tool('minecraft:diamond_pickaxe', 273), slot: 1 }, { ...tool('minecraft:stone_sword', 72), slot: 33 }]
  const yes = { nether: dugTunnel(), accepted: true, keepInventory: true, items: bag }
  assert.equal(backForPicks(yes), true)
  assert.equal(backForPicks({ ...yes, keepInventory: false }), false, 'a death would cost the kit')
  assert.equal(backForPicks({ ...yes, accepted: false }), false, 'no kit was accepted yet')
  assert.equal(backForPicks({ ...yes, items: [...bag, { ...tool('minecraft:stone_pickaxe', 40), slot: 2 }] }), false, 'a pickaxe for rock is carried')
  assert.equal(backForPicks({ ...yes, items: [{ slot: 1, name: 'minecraft:diamond_pickaxe', count: 1, durabilityKnown: false }] }), false, 'wear not received')
  assert.equal(backForPicks({ ...yes, nether: nether() }), false, 'the tunnel has not left the gate (' + BEGUN + ' cells)')
  // Live 2026-12-10 01:47 JST: the bricks had been seen at 00:38, and the kit was judged in full for an iron helmet.
  assert.equal(backForPicks({ ...yes, nether: { ...dugTunnel(), fortress: { x: 1976, y: 69, z: 2105 } } }), true, 'the fortress seen changes nothing')
  assert.equal(backForPicks({ ...yes, nether: { ...dugTunnel(), fortressTunnel: { ...dugTunnel().fortressTunnel, done: true } } }), true, 'nor does the tunnel at its end')
  assert.equal(backForPicks({ ...yes, items: null }), false)
})

test('back for pickaxes the kit is not judged again: a pickaxe is asked, then the Bot goes in with 8 food and no arrows', async () => {
  const keep = { host: () => ({ meta: { startGame: { gamerules: [{ name: 'keepInventory', value: true }] } } }) }
  const make = (picks, shared) => {
    const items = [{ name: 'golden_boots', count: 1 }, tool('stone_sword', 72), { name: 'bow', count: 1 }, { name: 'flint_and_steel', count: 1 },
      { name: 'cooked_cod', count: 8 }, { name: 'cobblestone', count: 73 }, { name: 'crafting_table', count: 1 }, ...picks].map((item, slot) => ({ ...item, slot, name: 'minecraft:' + item.name }))
    const lines = [], needs = []
    const ctx = { operations: {}, runtime: { raw: () => ({ dimension: 'overworld' }), ...keep, inventory: () => ({ known: true, items: items.map(i => ({ ...i })) }), armor: () => ({ known: true, worn: ['iron_helmet', 'iron_chestplate', 'iron_leggings'].map(n => ({ name: 'minecraft:' + n, count: 1 })) }) },
      getBlock: () => null, cancelled: () => false, getFeet: () => GATE, shared, now: () => 1e9, memory: { early: {}, nether: dugTunnel() }, log: line => lines.push(line), judge: { need: (name, have, target) => { needs.push([name, target]) } } }
    return { s: createDragonSupplies(ctx), lines, needs }
  }
  const shared = { playerChestMemory: { seen: new Map() }, playerHouse: { origin: HOUSE }, dragonKitFilled: { nether: true } }
  // First look: only the diamond pickaxe at its kept uses. The kit is committed and a stone pickaxe asked.
  const first = make([tool('diamond_pickaxe', 273)], shared)
  assert.notEqual((await first.s.prepare('nether').catch(error => ({ error }))).done, true)
  assert.equal(first.lines.filter(line => /ツルハシを用意しに戻っただけのため、ネザー用の装備はそろえ直しません/.test(line)).length, 1, first.lines.join('\n'))
  assert.deepEqual(first.needs.map(([name]) => name).filter(name => name !== 'stone_pickaxe' && name !== 'cobblestone' && name !== 'stick' && name !== 'planks' && name !== 'log' && name !== 'crafting_table'), [], JSON.stringify(first.needs))
  assert.equal(asked(first.needs, 'stone_pickaxe')[0], 1)
  assert.equal(kitCommit.committed(shared, 1e9), true, 'the commitment stays while the pickaxe is made')
  assert.equal(shared.dragonKitFilled.nether, true)
  // With pickaxes for the 600 cells left made, the Bot goes: food 8 of 32 and no arrow are not asked.
  const then = make([tool('diamond_pickaxe', 273), ...Array.from({ length: 10 }, () => tool('stone_pickaxe', ONE_STONE))], shared)
  const out = await then.s.prepare('nether')
  assert.equal(out.done, true, JSON.stringify(then.needs) + then.lines.join('\n'))
  assert.match(out.reason, /出発を決めた装備のまま/)
  assert.deepEqual(then.needs, [])

  // Without keepInventory the kit is judged in full as before.
  const plain = { playerChestMemory: { seen: new Map() }, playerHouse: { origin: HOUSE }, dragonKitFilled: { nether: true } }
  const items = [{ name: 'golden_boots', count: 1 }, tool('stone_sword', 72), { name: 'cooked_cod', count: 8 }, { name: 'cobblestone', count: 73 }, tool('diamond_pickaxe', 273)].map((item, slot) => ({ ...item, slot, name: 'minecraft:' + item.name }))
  const said = []
  const ctx = { operations: {}, runtime: { raw: () => ({ dimension: 'overworld' }), inventory: () => ({ known: true, items: items.map(i => ({ ...i })) }), armor: () => ({ known: true, worn: [] }) },
    getBlock: () => null, cancelled: () => false, getFeet: () => GATE, shared: plain, now: () => 1e9, memory: { early: {}, nether: dugTunnel() }, log: line => said.push(line), judge: { need: () => {} } }
  await createDragonSupplies(ctx).prepare('nether').catch(error => ({ error }))
  assert.equal(kitCommit.committed(plain, 1e9), false)
  assert.equal(said.some(line => /そろえ直しません/.test(line)), false)
})
