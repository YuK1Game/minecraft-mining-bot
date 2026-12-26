'use strict'

// Room in the bag for the nether trip (src/modes/nether/trip-room.js).
// Live 2026-12-09 21:22 JST, by the pond 60 m from the house: 36/36 slots, the bag below. Six more stone pickaxes
// were wanted (「stone_pickaxe を準備しています（4/5）」), none of the stacks was rubble, the stash's chest was at home.
// Real: trip-room.js, the stash's choice of stacks (dragon-pack-stash.js), the throw with its walk off and back
// (player-discard.js). Stand-in: the bag, the feet, a walk that arrives, a drop the server answers.
const test = require('node:test')
const assert = require('node:assert/strict')
const { makeRoom, spare, FREE } = require('../src/modes/nether/trip-room')

const LIVE = 'stone_pickaxe 1 130,iron_ingot 1,cooked_salmon 2,stone_pickaxe 1 131,cooked_cod 12,fishing_rod 1,stone_sword 1 83,magma_cream 1,diamond_pickaxe 1 287,bow 1,gunpowder 2,cobblestone 34,obsidian 2,stone_pickaxe 1 130,glass_bottle 2,brown_mushroom 3,cobblestone 58,light_gray_wool 1,mutton 2,beef 1,stone_pickaxe 1 130,stick 2,pufferfish 1,water_bucket 1,leather 1,oak_log 3,flint_and_steel 1,torch 9,dirt 64,cod 2,leather_boots 1,apple 1,crafting_table 1,rotten_flesh 4,tropical_fish 1,magma_cream 64'
const MAX = { stone_pickaxe: 131, diamond_pickaxe: 1561, stone_sword: 131 }
const liveBag = () => LIVE.split(',').map((text, slot) => { const [name, count, left] = text.split(' '); return { slot, name: 'minecraft:' + name, count: +count, ...(left ? { durabilityKnown: true, durabilityRemaining: +left, maxDurability: MAX[name], durabilityUsed: MAX[name] - left } : {}) } })

function scene ({ items = liveBag(), feet = { x: 15368.9, y: 62, z: 11573.6 }, stage = 'nether', dimension = 'overworld', spot = true } = {}) {
  const clock = { t: 1e9 }, lines = [], thrown = []
  const bag = { known: true, items }
  const state = { feet: { ...feet } }
  const shared = { playerHouse: { origin: { x: 15334, y: 79, z: 11505 } } }
  const ctx = {
    shared, now: () => clock.t, log: line => lines.push(line), getFeet: () => state.feet, cancelled: () => false,
    memory: { stage, nether: { gate: { x: 1932, y: 73, z: 1456 }, fortressGuess: { x: 1960, z: 2104 } }, early: {} },
    runtime: { raw: () => ({ dimension }), inventory: () => bag, armor: () => ({ known: true, worn: [] }) },
    cells: () => new Map(spot ? [['a', { x: Math.floor(state.feet.x) + 4, y: state.feet.y, z: Math.floor(state.feet.z) }]] : []),
    walk: async to => { state.feet = { x: to.x, y: to.y, z: to.z }; return true },
    drop: async (slot, count) => { const row = bag.items.find(item => item.slot === slot); thrown.push(row.name.replace('minecraft:', '')); bag.items = bag.items.filter(item => item.slot !== slot); return { phase: 'completed', count } },
    hands: { why: () => null }
  }
  return { ctx, shared, bag, lines, thrown, clock, state }
}
const used = s => new Set(s.bag.items.map(item => item.slot)).size

test('the live bag of 36 stacks: away from the house the odds and ends are thrown until eight slots are free', async () => {
  const s = scene()
  assert.equal(used(s), 36)
  const out = await makeRoom(s.ctx)
  assert.equal(out?.phase, 'waiting', s.lines.join('\n'))
  assert.ok(used(s) <= 36 - FREE + 1, `slots taken after the throw: ${used(s)} (${s.thrown.join(', ')})`)
  for (const kept of ['stone_pickaxe', 'diamond_pickaxe', 'stone_sword', 'leather', 'leather_boots', 'bow', 'cooked_cod', 'cooked_salmon', 'cobblestone', 'crafting_table', 'flint_and_steel', 'torch', 'oak_log', 'stick', 'fishing_rod', 'iron_ingot', 'beef', 'cod', 'mutton', 'apple', 'water_bucket', 'obsidian']) {
    assert.equal(s.thrown.includes(kept), false, `${kept} is not thrown`)
  }
  assert.equal(s.bag.items.filter(item => item.name === 'minecraft:stone_pickaxe').length, 4)
  for (const gone of ['rotten_flesh', 'pufferfish', 'tropical_fish', 'dirt', 'gunpowder', 'brown_mushroom', 'light_gray_wool']) assert.ok(s.thrown.includes(gone), `${gone} goes: ${s.thrown.join(', ')}`)
  assert.equal(s.bag.items.some(item => item.name === 'minecraft:magma_cream' && item.count === 64), true, 'the stack the brew keeps stays')
  assert.ok(s.lines.some(line => /ネザーへ持って行く道具の枠を空けるため（36\/36 枠/.test(line)), s.lines.join('\n'))
  // With room in the bag nothing more goes.
  s.clock.t += 10 * 60000
  assert.equal(await makeRoom(s.ctx), null)
})

test('with eight slots free, at another stage, in the nether: nothing is thrown', async () => {
  const roomy = scene({ items: liveBag().slice(0, 28) })
  assert.equal(await makeRoom(roomy.ctx), null)
  assert.equal(roomy.thrown.length, 0)
  for (const other of [scene({ stage: 'early' }), scene({ dimension: 'nether' })]) { assert.equal(await makeRoom(other.ctx), null); assert.equal(other.thrown.length, 0) }
})

test('by the house the stash is asked instead of a throw; with nowhere to throw from the look rests a minute', async () => {
  const home = scene({ feet: { x: 15345.5, y: 79, z: 11520.5 } })
  assert.equal(await makeRoom(home.ctx), null)
  assert.equal(home.thrown.length, 0)
  assert.equal(home.shared.dragonStashPending, true)
  // The stash gave up its walk home and rests (dragon-pack-stash.js): the room is made by the throw, here.
  const rest = scene({ feet: { x: 15345.5, y: 79, z: 11520.5 } })
  rest.shared.dragonStashRetainedUntil = rest.clock.t + 5 * 60000
  assert.equal((await makeRoom(rest.ctx))?.phase, 'waiting', rest.lines.join('\n'))
  assert.ok(rest.thrown.includes('rotten_flesh') && rest.thrown.length >= 8, rest.thrown.join(', '))
  assert.notEqual(rest.shared.dragonStashPending, true)
  // In water: no cell 3-6 m off to throw from.
  const pond = scene({ spot: false })
  assert.equal(await makeRoom(pond.ctx), null)
  assert.equal(pond.thrown.length, 0)
  assert.ok(pond.shared.tripRoomAt > pond.clock.t)
  assert.ok(pond.lines.some(line => /捨てる場所がありません/.test(line)), pond.lines.join('\n'))
})

test('the parts of arrows, of a bow and of a rod are not spare', () => {
  const items = liveBag()
  for (const [slot, name] of [[1, 'feather'], [7, 'flint'], [10, 'string']]) items[slot] = { slot, name: 'minecraft:' + name, count: 3 }
  const s = scene({ items })
  const names = spare(s.ctx, s.bag).map(stack => stack.name.replace('minecraft:', ''))
  for (const part of ['feather', 'flint', 'string', 'stick']) assert.equal(names.includes(part), false, `${part}: ${names.join(', ')}`)
  assert.ok(names.includes('rotten_flesh'))
})

test('a second bow from skeletons can be stored but is not thrown away while making room away from the base', () => {
  const items = [36, 163].map((durabilityRemaining, slot) => ({
    slot, name: 'minecraft:bow', count: 1, durabilityKnown: true, durabilityRemaining
  }))
  const { ctx, bag } = scene({ items })
  const { stashableStacks } = require('../src/modes/dragon-pack-stash')
  assert.deepEqual(spare(ctx, bag), [], 'the spare bow must survive a field cleanup')
  assert.deepEqual(stashableStacks(ctx, bag).map(item => item.slot), [0], 'bank the shorter-lived bow')
  items.push({ slot: 2, name: 'minecraft:bow', count: 1 })
  assert.deepEqual(spare(ctx, bag), [], 'a bow of unknown wear cannot authorize a discard')
  const version = '1.26.70', max = require('minecraft-data')('bedrock_' + version).itemsByName.bow.maxDurability
  Object.assign(items[2], { durabilityKnown: true, durabilityRemaining: 5 })
  for (const item of items) Object.assign(item, { networkId: 100, stackId: item.slot + 2 })
  ctx.runtime.raw = () => ({ dimension: 'overworld', version })
  ctx.runtime.dragonItems = { rawItem: slot => ({
    network_id: 100, has_stack_id: true, stack_id: slot + 2, count: 1,
    extra: { has_nbt: true, nbt: { type: 'compound', value: { Damage: { type: 'int', value: max - items[slot].durabilityRemaining } } } }
  }) }
  items.push(null)
  assert.deepEqual(spare(ctx, bag).map(item => item.slot), [2], 'only the verified excess can go')
})

test('what the active supply asks for is not spare: wool while a bed is being made', () => {
  const s = scene()
  assert.ok(spare(s.ctx, s.bag).some(stack => stack.name === 'minecraft:light_gray_wool'))
  s.shared.activeSupply = { name: 'bed', target: 1, at: s.clock.t }
  assert.equal(spare(s.ctx, s.bag).some(stack => stack.name === 'minecraft:light_gray_wool'), false)
})

test('afloat, nothing is thrown: the expedition asks neither the trip room nor the pack room while the Bot is in water', () => {
  // Live 2026-12-09 22:28-22:32 JST in a pond: 「いらない物を捨てる場所がありません」 once or twice a minute, each after four
  // dig-walks to a side that found no way (「掘る・積む道もありません（NO_BUILD_ROUTE・調べたマス 2）」).
  const source = require('node:fs').readFileSync(require('node:path').join(__dirname, '../src/modes/dragon-runtime.js'), 'utf8')
  assert.match(source, /const afloat = dim === 'overworld' && require\('\.\/player-water'\)\.wet\(getBlock, ctx\.getFeet\(\)\)/)
  assert.match(source, /record\.stage === 'nether' && ctx\.drop && !afloat && [^\n]*\n\s*const room = await require\('\.\/nether\/trip-room'\)\.makeRoom/)
  assert.match(source, /ctx\.drop && !afloat && !carryingMigration && !ports\.threatened\(\) && packed\(/)
  assert.match(source, /const packed = afloat \? null : await packRoom\(/)
  const { wet } = require('../src/modes/player-water')
  const water = { known: true, name: 'minecraft:water', boundingBox: 'empty', properties: { liquid_depth: 0 } }, dirt = { known: true, name: 'minecraft:dirt', boundingBox: 'block' }, air = { known: true, name: 'minecraft:air', boundingBox: 'empty' }
  const pond = (x, y, z) => y <= 61 ? dirt : y === 62 ? water : air
  assert.equal(wet(pond, { x: 15370.5, y: 62.1, z: 11566.5 }), true)
  assert.equal(wet((x, y, z) => y <= 62 ? dirt : air, { x: 15371.5, y: 63, z: 11564.5 }), false)
})

test('a spare sword and leather stay in the bag (live 2026-12-10 12:59-13:00 JST: thrown twice with no armour worn)', () => {
  const { spare } = require('../src/modes/nether/trip-room')
  const s = scene()
  const bag = { known: true, items: [
    { slot: 0, name: 'minecraft:stone_sword', count: 1, durabilityKnown: true, durabilityRemaining: 77 },
    { slot: 1, name: 'minecraft:stone_sword', count: 1, durabilityKnown: true, durabilityRemaining: 131 },
    { slot: 2, name: 'minecraft:leather', count: 2 },
    { slot: 3, name: 'minecraft:netherrack', count: 64 }
  ] }
  const names = spare(s.ctx, bag).map(stack => stack.name)
  assert.equal(names.includes('minecraft:stone_sword'), false, names.join(', '))
  assert.equal(names.includes('minecraft:leather'), false, names.join(', '))
})
