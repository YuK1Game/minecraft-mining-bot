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
function kit (shared, clock, { food = 16, arrows = 0, sword = true, leggings = true, swordLeft = null, parts = false } = {}) {
  const items = [['golden_boots', 1], ['iron_pickaxe', 1], ...(sword ? [['iron_sword', 1]] : []), ['shield', 1], ['flint_and_steel', 1], ['bow', 1], ['cooked_cod', food], ['cobblestone', 128], ...(arrows ? [['arrow', arrows]] : [])]
    .map(([name, count], slot) => ({ slot, name: full(name), count }))
  if (swordLeft != null) Object.assign(items.find(i => i.name === full('iron_sword')), { durabilityKnown: true, durabilityRemaining: swordLeft })
  if (parts) for (const name of ['stick', 'crafting_table']) items.push({ slot: items.length, name: full(name), count: 1 })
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
  assert.equal(committed(shared, clock.t), true, 'the commit holds while the sword is made (live 2026-12-10 09:19 JST)')
  clock.t += 1000
  assert.equal((await kit(shared, clock, { leggings: false }).prepare()).done, true, 'with the sword back the kit goes on as accepted')
})

// Live 2026-12-10 09:31-09:40 JST: a pit under a tree, no place for the table, the parts all in the bag.
test('a worn sword with the parts for a new one in the bag holds the kit two minutes of its time, then the kit goes on', async () => {
  const shared = { playerChestMemory: { seen: new Map() } }, clock = { t: 1e9 }
  const worn = { swordLeft: 12, parts: true }
  let last = null
  for (let i = 0; i < 4; i++) { clock.t += 30000; last = kit(shared, clock, worn); last.out = await last.prepare() }
  assert.notEqual(last.out.done, true, 'asked for while the two minutes run')
  assert.ok(last.asked.includes('stone_sword'), last.asked.join())
  clock.t += 30000
  const go = kit(shared, clock, worn)
  assert.equal((await go.prepare()).done, true, go.asked.join())
  assert.equal(go.lines.filter(line => /新しい剣を 2 分ここで作れないため、今の剣（残り 12 回）で進み、材料を持ったままネザーの中で作ります/.test(line)).length, 1, go.lines.join('\n'))
  // Without the parts (no stick, no table) the sword is waited for as before.
  const shared2 = { playerChestMemory: { seen: new Map() } }
  for (let i = 0; i < 8; i++) { clock.t += 30000; last = kit(shared2, clock, { swordLeft: 12 }); last.out = await last.prepare() }
  assert.notEqual(last.out.done, true)
})

test('after COMMIT_MS without reaching the gate the kit is judged in full again', async () => {
  const shared = { playerChestMemory: { seen: new Map() } }, clock = { t: 1e9 }
  assert.equal((await kit(shared, clock, { food: 16 }).prepare()).done, true)
  clock.t += COMMIT_MS
  assert.notEqual((await kit(shared, clock, { food: 11 }).prepare()).done, true, 'below the line the kit sends the Bot in at')
})

// Live 2026-12-09 16:32 JST: skeletons by the house door broke the helmet with food 15 of the 16 the gate asks for,
// and the kit stood on 「iron_helmet 0/1 ← iron_ingot 0/6」 with no iron in the bag or the chests.
// Five raw iron lie in the bag by default: enough for the helmet, so the piece is asked for (an iron piece with no
// iron at hand is not, see the last test of this group).
function wornKit (shared, clock, { keep = true, pieces = ['iron_chestplate'], iron = 5 } = {}) {
  const items = [['golden_boots', 1], ['iron_pickaxe', 1], ['iron_sword', 1], ['shield', 1], ['flint_and_steel', 1], ['bow', 1], ['cooked_cod', 20], ['cobblestone', 128], ...(iron ? [['raw_iron', iron]] : [])]
    .map(([name, count], slot) => ({ slot, name: full(name), count }))
  const lines = [], asked = []
  const ctx = { operations: {}, runtime: { raw: () => ({ dimension: 'overworld', gameRules: { keepInventory: keep } }), inventory: () => ({ known: true, items: items.map(i => ({ ...i })) }), armor: () => ({ known: true, worn: pieces.map(n => ({ name: full(n), count: 1 })) }) },
    getBlock: () => null, cancelled: () => false, getFeet: () => ({ x: 0, y: 64, z: 0 }), shared, now: () => clock.t, memory: { early: {} }, log: line => lines.push(line), judge: { need: name => { asked.push(name) } } }
  return { prepare: () => createDragonSupplies(ctx).prepare('nether').catch(error => ({ error })), lines, asked }
}

// The kit looks every half minute for `minutes`; the last look is returned.
async function looks (shared, clock, minutes, options) {
  let last = null
  for (let i = 0; i < minutes * 2; i++) {
    clock.t += 30000
    last = wornKit(shared, clock, options)
    last.out = await last.prepare()
  }
  return last
}

test('under keepInventory the broken iron pieces are asked for ten minutes of the kit\'s time, then the kit goes on without them for thirty', async () => {
  const shared = { playerChestMemory: { seen: new Map() } }, clock = { t: 1e9 }
  const first = wornKit(shared, clock)
  assert.notEqual((await first.prepare()).done, true, 'helmet and leggings are missing: asked for')
  assert.ok(first.asked.includes('iron_helmet'), first.asked.join())
  await looks(shared, clock, 5)
  // Live 2026-12-09 17:55-18:07 JST: one raw iron every few minutes started the ten minutes again each time.
  assert.notEqual((await looks(shared, clock, 4, { iron: 6 })).out.done, true, 'iron came in: nine minutes of the share used')
  const late = await looks(shared, clock, 1.5, { iron: 7 })
  assert.equal(late.out.done, true, 'one count for the pieces together: the kit is accepted with the chestplate alone')
  const said = late.lines.filter(line => /ネザー用の鉄の防具（iron_helmet）を 10 分用意できないため、今ある防具で進みます/.test(line))
  const go = wornKit(shared, clock, { iron: 6 })
  assert.equal((await go.prepare()).done, true)
  assert.ok(said.length + go.lines.filter(line => /鉄の防具/.test(line)).length <= 1, 'said once')
  release(shared)
  clock.t += 31 * 60000
  const again = wornKit(shared, clock, { iron: 6 })
  assert.notEqual((await again.prepare()).done, true, 'after the skip the pieces are asked for again')
  assert.ok(again.asked.includes('iron_helmet'))
})

// Live 2026-12-09 17:21:56 JST: a watch last looked at an hour before gave up in the second it was looked at again.
test('a watch that was not looked at for an hour does not give up at once, and other steps\' minutes are not charged', async () => {
  const shared = { playerChestMemory: { seen: new Map() } }, clock = { t: 1e9 }
  assert.notEqual((await wornKit(shared, clock).prepare()).done, true)
  clock.t += 60 * 60000
  const back = wornKit(shared, clock)
  assert.notEqual((await back.prepare()).done, true, 'one look after an hour is one minute of the kit\'s time')
  assert.ok(back.asked.includes('iron_helmet'))
  // One minute for the look after the hour, seven of looks, a twenty-minute fight charged as one: nine of the ten.
  await looks(shared, clock, 7)
  clock.t += 20 * 60000
  assert.notEqual((await looks(shared, clock, 0.5)).out.done, true)
  assert.equal((await looks(shared, clock, 1)).out.done, true)
})

// Live 2026-12-10 09:19:26 JST: at the gate, 「iron_chestplate 0/1 ← iron_ingot 0/21」 with three ingots at home, and
// the Bot walked the 173 m back.
test('under keepInventory an iron piece with no iron for it in the bag or at home is not asked for', async () => {
  const shared = { playerChestMemory: { seen: new Map() } }, clock = { t: 1e9 }
  const bare = wornKit(shared, clock, { iron: 0 })
  assert.equal((await bare.prepare()).done, true, bare.asked.join())
  assert.equal(bare.asked.some(name => /^iron_(helmet|chestplate|leggings)$/.test(name)), false)
  assert.equal(bare.lines.filter(line => /鉄の防具（iron_helmet）は、鉄が手元と家のチェストに合わせて 0 個しかないため（必要 5）/.test(line)).length, 1)
  const next = wornKit(shared, clock, { iron: 0 })
  await next.prepare()
  assert.equal(next.lines.filter(line => /鉄の防具/.test(line)).length, 0, 'said once')
})

test('without keepInventory a broken piece is waited for as before', async () => {
  const shared = { playerChestMemory: { seen: new Map() } }, clock = { t: 1e9 }
  assert.notEqual((await wornKit(shared, clock, { keep: false }).prepare()).done, true)
  clock.t += 60 * 60000
  const late = wornKit(shared, clock, { keep: false })
  assert.notEqual((await late.prepare()).done, true)
  assert.ok(late.asked.includes('iron_helmet'))
})

// Live 2026-12-09 20:11:50 JST: 93 m from the gate, eight minutes after the kit was accepted, a hot reload made the
// step decide again; a creeper's hole at the base had made its repair the forced work and 「施工の続きへ戻っています」
// walked the Bot 100 m back to the house.
test('with the kit committed the base\'s build is asked for a flooding leak at home only, and that never calls the Bot back', async () => {
  const { commit, release, buildOptions, COMMIT_MS } = require('../src/modes/nether/kit-commit')
  const { runWaterguard } = require('../src/modes/house/waterguard-runtime')
  const shared = { waterguardAutoBuild: true }
  let t = 1e9
  assert.deepEqual(buildOptions(shared, t), {}, 'no kit accepted: the build as before')
  commit(shared, t)
  assert.deepEqual(buildOptions(shared, t += 8 * 60000), { urgentLeakOnly: true })
  // The build's own rule for that request: away from the plot it is nothing, whatever stands open at the base.
  const origin = { x: 15334, y: 79, z: 11507 }
  const ctx = {
    shared, cancelled: () => false, runtime: { raw: () => ({ dimension: 'overworld' }) },
    memory: { early: { waterguard: { origin, operational: true, done: true } } },
    getFeet: () => ({ x: 15395.5, y: 70, z: 11590.5 }),
    travelTo: () => assert.fail('a trip home was asked for')
  }
  assert.equal(await runWaterguard(ctx, buildOptions(shared, t)), null)
  assert.deepEqual(buildOptions(shared, t += COMMIT_MS), {}, 'the commit ran out')
  commit(shared, t)
  release(shared)
  assert.deepEqual(buildOptions(shared, t), {}, 'through the gate')
})

// Live 2026-12-09 JST: deaths in the nether at 13:27, 17:33 and 19:12 with every item kept (keepInventory); the
// next 「ネザー用の装備がそろったため出発します」 came 142, 56 and 51 minutes later, the kit judged line by line.
test('after a death in the nether with every item kept, the kit carried is accepted as it is, three times an hour', async () => {
  const { reenter, REENTRY_MAX, REENTRY_WINDOW_MS } = require('../src/modes/nether/kit-commit')
  const { recoverDragon } = require('../src/modes/dragon-recovery')
  const shared = { playerChestMemory: { seen: new Map() } }, clock = { t: 1e9 }
  // Never accepted here, the kit with food 12, no arrows and no leggings is not complete.
  assert.notEqual((await kit(shared, clock, { food: 12, leggings: false }).prepare()).done, true)
  const lines = []
  const died = dimension => {
    const raw = { dimension: 'overworld', position: { x: 0.5, y: 65.62, z: 0.5 }, health: 20, inventory: { known: true, items: [{ slot: 0, name: full('iron_sword'), count: 1 }] } }
    const record = { stage: 'nether', early: { reserveReady: true }, stronghold: {}, recovery: { fromStage: 'nether', dimension, position: { x: 1951, y: 67, z: 1517 }, at: clock.t, repeated: false, lootChecked: false } }
    const ctx = { runtime: { raw: () => raw, host: () => ({ meta: { startGame: { gamerules: [{ name: 'keepinventory', value: true }] } }, entities: { snapshot: () => [] } }) },
      getBlock: () => ({ known: false }), getFeet: () => ({ x: 0.5, y: 65, z: 0.5 }), shared, now: () => clock.t, cancelled: () => false, log: line => lines.push(line) }
    return recoverDragon(ctx, record).then(out => ({ out, record }))
  }
  const first = await died('nether')
  assert.equal(first.record.recovery, null)
  assert.equal(committed(shared, clock.t), true)
  assert.equal(lines.filter(line => /装備をそろえ直さずに入り直します/.test(line)).length, 1, lines.join('\n'))
  assert.equal((await kit(shared, clock, { food: 12, leggings: false }).prepare()).done, true, 'goes in with what it carries')
  assert.notEqual((await kit(shared, clock, { food: 12, sword: false }).prepare()).done, true, 'a sword is still asked for')
  release(shared)
  assert.notEqual((await kit(shared, clock, { food: NETHER_FOOD_MIN - 1 }).prepare()).done, true, 'and food at the turn-back line')
  // A death on the overworld is no re-entry.
  release(shared)
  await died('overworld')
  assert.equal(committed(shared, clock.t), false)
  // Three an hour: the fourth death in the nether is a kit judged in full.
  for (let i = 1; i < REENTRY_MAX; i++) { release(shared); clock.t += 5 * 60000; await died('nether'); assert.equal(committed(shared, clock.t), true, `re-entry ${i + 1}`) }
  release(shared); clock.t += 5 * 60000
  await died('nether')
  assert.equal(committed(shared, clock.t), false, 'the fourth within the hour')
  clock.t += REENTRY_WINDOW_MS
  assert.equal(reenter(shared, clock.t), true, 'an hour later again')
  // A trip that brought a blaze rod is not a death that repeats: with more rods than at the entry before, the count
  // begins again (live 2026-12-10 04:11 JST: the fourth entry of the hour, after the first rod, was 45 minutes at home).
  const hunt = {}
  let t = 5e9
  for (let i = 0; i < REENTRY_MAX; i++) assert.equal(reenter(hunt, t += 5 * 60000, { rods: 1 }), true)
  assert.equal(reenter(hunt, t += 5 * 60000, { rods: 1 }), false, 'the fourth with no rod gained')
  assert.equal(reenter(hunt, t += 5 * 60000, { rods: 2 }), true, 'a rod gained')
  assert.deepEqual(hunt.netherReentries, { at: [t], rods: 2 })
  // A bag not read tells nothing: counted as before, the last known number kept.
  assert.equal(reenter(hunt, t += 60000, { rods: null }), true)
  assert.equal(hunt.netherReentries.rods, 2)
})

// The walk from the house to the gate is 185 m; a bag that filled on it sent the Bot home to its chests, and a door
// button knocked off behind it made a plank the step (live 2026-12-09 15:45 and 18:31-18:41 JST).
test('with the kit accepted, on the overworld only, the runtime passes the stash walk and the door\'s plank by', () => {
  const { commit, release, onTrip, COMMIT_MS } = require('../src/modes/nether/kit-commit')
  const shared = {}, t = 1e9
  assert.equal(onTrip(shared, 'overworld', t), false)
  commit(shared, t)
  assert.equal(onTrip(shared, 'overworld', t + 60000), true)
  assert.equal(onTrip(shared, 'nether', t + 60000), false)
  assert.equal(onTrip(shared, 'overworld', t + COMMIT_MS + 1), false)
  release(shared)
  assert.equal(onTrip(shared, 'overworld', t + 60000), false)
  // The runtime asks it before those two steps (and still throws what may go from a full bag where the Bot stands).
  const source = require('node:fs').readFileSync(require.resolve('../src/modes/dragon-runtime'), 'utf8')
  assert.match(source, /const stashed = onTrip \? null : await stashPackRoom\(/)
  assert.match(source, /!inMine && !onTrip \? await require\('\.\/house\/door-button-need'\)/)
})
