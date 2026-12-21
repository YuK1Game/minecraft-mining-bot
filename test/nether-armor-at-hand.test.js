'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { next, pieces, covered, FAR_M, FAR_POINTS } = require('../src/modes/nether/armor-at-hand')

const item = (name, count = 1) => ({ name: 'minecraft:' + name, count })
// A large chest's 54 slots with these items first.
const chest = (...items) => Array.from({ length: 54 }, (_, slot) => items[slot] ? { slot, known: true, ...items[slot] } : { slot, known: true, name: null, count: 0 })
const origin = { x: 15330, y: 78, z: 11508 }
// Live 2026-12-10 05:45 JST (chest index): the home's large chests, each listed under both of its halves.
const home = () => new Map([
  ['15335,80,11513', chest(item('iron_chestplate'), item('leather', 3))], ['15336,80,11513', chest(item('iron_chestplate'), item('leather', 3))],
  ['15335,79,11513', chest(item('leather', 10), item('shield'), item('diamond', 1))], ['15336,79,11513', chest(item('leather', 10), item('shield'), item('diamond', 1))],
  ['15333,79,11513', chest(item('leather', 2), item('golden_boots'))], ['15334,79,11513', chest(item('leather', 2), item('golden_boots'))],
  ['15334,80,11513', chest(item('iron_ingot', 3))],
  // A mine's room, 60 m off and deep: not the home's.
  ['15337,-15,11468', chest(item('diamond', 7), item('diamond_chestplate'))]
])
const shared = (seen = home()) => ({ playerHouse: { origin }, playerChestMemory: { seen } })
const gate = { x: 15462.5, y: 72, z: 11654.5 }
const atHome = { x: 15340.5, y: 79, z: 11516.5 }
const helmet = [{ name: 'minecraft:iron_helmet', count: 1 }]

test('from the gate, the pieces the home gives are named one slot at a time, the most armour first', () => {
  const s = shared()
  assert.deepEqual(next(s, gate, helmet, []), { slot: 'chestplate', take: 'iron_chestplate', count: 1, make: null })
  assert.deepEqual(pieces(s, gate, helmet, []).map(piece => [piece.slot, piece.make ?? piece.take, piece.points]), [['chestplate', 'iron_chestplate', 6], ['leggings', 'leather_leggings', 2], ['boots', 'golden_boots', 1]])
  const bag = [item('iron_chestplate')]
  assert.deepEqual(next(s, atHome, helmet, bag), { slot: 'leggings', take: 'leather', count: 7, make: 'leather_leggings' })
  bag.push(item('leather', 7))
  assert.deepEqual(next(s, atHome, helmet, bag), { slot: 'leggings', take: 'leather', count: 7, make: 'leather_leggings' }, 'held, the leggings are still to be made')
  bag.pop(); bag.push(item('leather_leggings'))
  assert.deepEqual(next(s, atHome, helmet, bag), { slot: 'boots', take: 'golden_boots', count: 1, make: null })
  assert.equal(next(s, atHome, [...helmet, { name: 'minecraft:golden_boots', count: 1 }], bag), null)
  assert.deepEqual([...covered(helmet, bag)].sort(), ['chestplate', 'helmet', 'leggings'])
})

// Live 2026-12-10 06:23:15 JST: the gold boots broke in the nether, and from the gate the Bot set out for the house,
// six minutes each way, for a pair of leather boots.
test('from far off the walk is made for three armour points or more; by the house any piece is taken', () => {
  const s = shared()
  const worn = [...helmet, { name: 'minecraft:iron_chestplate', count: 1 }, { name: 'minecraft:leather_leggings', count: 1 }]
  assert.deepEqual(pieces(s, gate, worn, []).map(piece => piece.points), [1])
  assert.equal(next(s, gate, worn, []), null, 'one point: the boots wait for the next visit')
  assert.deepEqual(next(s, atHome, worn, []), { slot: 'boots', take: 'golden_boots', count: 1, make: null })
  // Leggings and boots together are worth it.
  const legless = [...helmet, { name: 'minecraft:iron_chestplate', count: 1 }]
  assert.equal(pieces(s, gate, legless, []).reduce((sum, piece) => sum + piece.points, 0), FAR_POINTS)
  assert.deepEqual(next(s, gate, legless, []), { slot: 'leggings', take: 'leather', count: 7, make: 'leather_leggings' })
  // One chest's ten leather are one piece, not two.
  const seen = new Map([['15335,79,11513', chest(item('leather', 10))]])
  assert.deepEqual(pieces(shared(seen), atHome, [], []).map(piece => piece.make), ['leather_chestplate'])
})

test('a slot with any piece worn is covered, and the mine\'s rooms are not the home', () => {
  const s = shared()
  const worn = [...helmet, { name: 'minecraft:iron_chestplate', count: 1, durabilityKnown: true, durabilityRemaining: 3, maxDurability: 240 }, { name: 'minecraft:leather_leggings', count: 1 }, { name: 'minecraft:golden_boots', count: 1 }]
  assert.equal(next(s, gate, worn, []), null)
  // No chestplate at home: the mine's diamond chestplate and its seven diamonds are not asked for; leather makes one.
  const seen = home()
  seen.set('15335,80,11513', chest(item('leather', 3))); seen.set('15336,80,11513', chest(item('leather', 3)))
  assert.deepEqual(next(shared(seen), gate, helmet, []), { slot: 'chestplate', take: 'leather', count: 8, make: 'leather_chestplate' })
})

test('material counts over the bag and all the home chests, each large chest once; nothing is named without a home, or from afar', () => {
  const seen = new Map([['15335,79,11513', chest(item('leather', 4))], ['15333,79,11513', chest(item('leather', 4))], ['15334,80,11513', chest(item('iron_ingot', 3))]])
  const s = shared(seen)
  const worn = [...helmet, { name: 'minecraft:iron_chestplate', count: 1 }]
  assert.deepEqual(next(s, atHome, worn, []), { slot: 'leggings', take: 'leather', count: 7, make: 'leather_leggings' }, 'leggings from 4 + 4 in two chests')
  assert.deepEqual(pieces(s, atHome, worn, []).map(piece => piece.make), ['leather_leggings'], 'the one left over makes no boots')
  assert.deepEqual(next(s, atHome, worn, [item('leather', 3)]), { slot: 'leggings', take: 'leather', count: 7, make: 'leather_leggings' }, '3 carried + 8 in the chests')
  // Live 2026-12-10 13:13 JST: leather 2, 3, 2 in three large chests, each listed under both halves, and no armour worn.
  const live = new Map([['15333,79,11513', chest(item('leather', 2))], ['15334,79,11513', chest(item('leather', 2))],
    ['15335,79,11513', chest(item('leather', 3))], ['15336,79,11513', chest(item('leather', 3))],
    ['15335,80,11513', chest(item('leather', 2))], ['15336,80,11513', chest(item('leather', 2))]])
  assert.deepEqual(pieces(shared(live), atHome, [], []).map(piece => piece.make), ['leather_leggings'], 'seven leather counted once each: leggings (7), not a chestplate (8)')
  assert.deepEqual(next(s, gate, worn, [item('iron_ingot', 4)]), { slot: 'leggings', take: 'iron_ingot', count: 7, make: 'iron_leggings' }, '4 carried + 3 in the chest: iron before leather')
  assert.equal(next({ playerChestMemory: { seen } }, gate, worn, []), null)
  assert.equal(next(s, null, worn, []), null)
  assert.equal(next(s, { x: gate.x + FAR_M + 200, y: 72, z: gate.z }, worn, []), null)
})

// The kit itself (src/modes/dragon-supplies.js `prepare`): the piece is asked for before the kit's own armour lines,
// also for a kit committed for a way back in, and not for ever.
const { createDragonSupplies } = require('../src/modes/dragon-supplies')
const { STALL_MS } = require('../src/modes/supply-stall-watch')

function kitBot ({ clock, sharedState, worn = ['iron_helmet'], extra = [] }) {
  const items = [['iron_pickaxe', 1], ['iron_sword', 1], ['flint_and_steel', 1], ['bow', 1], ['cooked_beef', 32], ['cobblestone', 128], ['arrow', 32], ...extra]
    .map(([name, count], slot) => ({ slot, name: 'minecraft:' + name, count }))
  const lines = []
  const ctx = { operations: {},
    runtime: { raw: () => ({ dimension: 'overworld' }), host: () => ({ meta: { startGame: { gamerules: [{ name: 'keepinventory', value: true }] } } }), inventory: () => ({ known: true, items: items.map(i => ({ ...i })) }), armor: () => ({ known: true, worn: worn.map(n => ({ name: 'minecraft:' + n, count: 1 })) }) },
    getBlock: () => null, cancelled: () => false, getFeet: () => ({ ...gate }), shared: sharedState, now: () => clock(), memory: { early: {} }, log: line => lines.push(line), judge: { need: () => {} } }
  return { s: createDragonSupplies(ctx), lines, ctx }
}

test('a stronghold refit at home checks stored protection before mining, without recalling a distant traveller', async () => {
  for (const position of [atHome, gate]) {
    const bot = kitBot({ clock: () => 1e9, sharedState: shared() })
    bot.ctx.getFeet = () => position
    Object.assign(bot.ctx.memory, { stage: 'stronghold', lastDeath: { at: 17 }, stronghold: { refitting: 17 } })
    const out = await bot.s.prepare('end').catch(error => ({ error }))
    assert.notEqual(out.done, true)
    assert.equal(bot.lines.some(line => line.includes('chestplate の防具がないため')), position === atHome)
  }
})

test('the kit walks for the chestplate in the home\'s chest even while committed for a way back in, and lets it go after ten minutes of its own time', async () => {
  let now = 1e9
  const sharedState = { ...shared(), netherKitCommit: { at: now, reentry: true } }
  const first = kitBot({ clock: () => now, sharedState })
  const out = await first.s.prepare('nether').catch(error => ({ error }))
  assert.notEqual(out.done, true)
  assert.ok(first.lines.some(line => /chestplate の防具がないため、家のチェストにある iron_chestplate を取りに戻って着けます/.test(line)), first.lines.join('\n'))
  assert.ok(first.lines.some(line => /iron_chestplate は記録済みのチェスト \(1533[56], 80, 11513\)/.test(line)), first.lines.join('\n'))
  // Looked at once a minute for ten minutes with no new piece: passed, and the kit's own lines go on.
  let last = null
  for (let minute = 0; minute <= STALL_MS / 60000 + 1; minute++) {
    now += 60000
    last = kitBot({ clock: () => now, sharedState })
    await last.s.prepare('nether').catch(error => ({ error }))
  }
  assert.ok(last.lines.some(line => /家のチェストの防具（iron_chestplate）を 10 分用意できなかったため、今ある防具で進みます/.test(line)) ||
    sharedState.netherArmorAtHand?.passed === 'chestplate', JSON.stringify(sharedState.netherArmorAtHand))
  assert.ok(sharedState.netherTopUp['armor:athand'].skipUntil > now)
})

test('with every slot covered the kit says nothing of the home\'s armour', async () => {
  const now = 1e9
  const sharedState = shared()
  const bot = kitBot({ clock: () => now, sharedState, worn: ['iron_helmet', 'iron_chestplate', 'leather_leggings', 'golden_boots'] })
  await bot.s.prepare('nether').catch(error => ({ error }))
  assert.ok(!bot.lines.some(line => /防具がないため/.test(line)), bot.lines.join('\n'))
  assert.equal(sharedState.netherTopUp?.['armor:athand'], undefined)
})

test('material in the mines\' rooms counts too, and a piece made with it is marked to be fetched from there', () => {
  // Live 2026-12-11 11:17 JST: the home held no armour and no leather; the mines held leather 51 and diamonds 10.
  const seen = new Map([['15335,79,11513', chest(item('diamond', 1))], ['15336,79,11513', chest(item('diamond', 1))]])
  const inMines = { diamond: 9, leather: 51 }
  const boots = [{ name: 'minecraft:golden_boots', count: 1 }]
  const out = pieces(shared(seen), atHome, boots, [], { mined: m => inMines[m] ?? 0 })
  // The leather helmet (one point) is no trip down a mine.
  assert.deepEqual(out.map(p => [p.slot, p.make, !!p.fromMine]), [['chestplate', 'diamond_chestplate', true], ['leggings', 'leather_leggings', true]])
  assert.deepEqual(next(shared(seen), atHome, boots, [], { mined: m => inMines[m] ?? 0 }), { slot: 'chestplate', take: 'diamond', count: 8, make: 'diamond_chestplate', fromMine: true })
  // Without the mines' count nothing is named.
  assert.equal(next(shared(seen), atHome, boots, []), null)
})

test('from afar a piece whose material is all in the bag is still named', () => {
  const s = shared(new Map())
  const worn = [{ name: 'minecraft:diamond_chestplate', count: 1 }, { name: 'minecraft:leather_leggings', count: 1 }, { name: 'minecraft:golden_boots', count: 1 }]
  assert.deepEqual(next(s, gate, worn, [item('leather', 7)]), { slot: 'helmet', take: 'leather', count: 5, make: 'leather_helmet' })
  assert.equal(next(s, gate, worn, [item('leather', 4)]), null)
})
