'use strict'
// From dusk the expedition goes home and into its bed (src/modes/dragon-night.js).
// Live 2026-11-18 22:03-22:07 JST: hunting beside the house after dark, health 19.1 -> 3.6 in nine hits.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { nightHome, tripYields, duskEndsTrip, TRY_MS } = require('../src/modes/dragon-night')
const { expeditionTrip } = require('../src/modes/dragon-trip')
const { bedOf } = require('../src/modes/house/house-spawn')
const { NIGHT } = require('../src/modes/dragon-rest-pit')
const { homeward } = require('../src/travel/night-stop')
const bedAnswer = require('../src/modes/house/bed-answer')

const origin = { x: 0, y: 64, z: 0 }
function scene ({ time = 13000, source = 'server_set_time', home = true, bedReady = true, skips = true, refuse = null, rest = null, answer = null } = {}) {
  let clock = 1000000
  const bed = bedOf(origin)
  const f = { used: 0, woken: 0, logs: [], time, source, approached: 0, homeward: [], now: () => clock }
  f.ctx = {
    shared: { playerHouse: { origin, done: true } }, now: () => clock, log: line => f.logs.push(line), cancelled: () => false,
    getBlock: (x, y, z) => x === bed.x && y === bed.y && z === bed.z ? { known: true, name: 'minecraft:bed' } : { known: true, name: 'minecraft:air', boundingBox: 'empty' },
    hands: { walk: async () => true },
    operations: { interactions: {
      previewUseBed: () => ({ ready: bedReady }),
      useBed: async () => { if (refuse) throw new Error(refuse); f.used++; answer?.(f); if (skips) f.time = 24000 + 10 },
      wakeBed: async () => { f.woken++ } } }
  }
  f.step = () => nightHome(f.ctx, { clock: () => ({ time: f.time, source: f.source }), rest, approach: async () => { f.approached++; f.homeward.push(homeward(f.ctx.shared, clock)); return home }, sleep: async ms => { clock += ms } })
  f.tick = ms => { clock += ms }
  return f
}

function kitchen (time = 11600, received = true) {
  const f = scene({ time }), { ctx } = f
  const oven = require('../src/modes/house/house-furnace-work').homeFurnaces(ctx)[0]
  const items = [{ name: 'minecraft:porkchop', count: 4 }, { name: 'minecraft:coal', count: 2 }]
  const get = ctx.getBlock, meals = []
  ctx.shared.expeditionStarterOnly = true
  ctx.memory = { stage: 'nether', early: {} }
  ctx.getBlock = (x, y, z) => x === oven.x && y === oven.y && z === oven.z ? { known: true, name: 'minecraft:furnace' } : get(x, y, z)
  ctx.getFeet = () => ({ x: origin.x + 2.5, y: origin.y + 1, z: origin.z + 2.5 })
  ctx.runtime = { raw: () => ({ dimension: 'overworld', health: 20 }), hostiles: () => [],
    inventory: () => ({ known: true, items }) }
  ctx.minePorts = { house: { smelt: async (at, input, amount, fuel, count, output) => {
    meals.push([at, input, amount, fuel, count, output])
    if (received) { items[0].count -= amount; items.push({ name: output, count: amount }) }
    return amount
  } } }
  return Object.assign(f, { oven, meals, items })
}

test('dusk at home uses the short wait for one confirmed batch, leaving the bed its turn', async () => {
  const f = kitchen()
  assert.match((await f.step()).reason, /3個.*受け取り/)
  assert.deepEqual(f.meals, [[f.oven, 'minecraft:porkchop', 3, 'minecraft:coal', 1, 'minecraft:cooked_porkchop']])
  assert.equal(f.used, 0)
  await f.step()
  assert.equal(f.meals.length, 1)
  f.time = 12600
  await f.step()
  assert.equal(f.used, 1)
})

test('before the stronghold departure a safe dusk cooks carried meat with spare ordinary planks while retaining the assembly stock', async () => {
  const f = kitchen(11600)
  f.ctx.memory.stage = 'stronghold'
  f.ctx.memory.stronghold = {}
  f.items[1] = { name: 'minecraft:birch_planks', count: 2 }
  f.items.push({ name: 'minecraft:cooked_beef', count: 15 }, { name: 'minecraft:oak_log', count: 8 })
  assert.match((await f.step()).reason, /3個.*受け取り/)
  assert.deepEqual(f.meals[0], [f.oven, 'minecraft:porkchop', 3, 'minecraft:birch_planks', 2, 'minecraft:cooked_porkchop'])
  f.time = 12600
  await f.step()
  assert.equal(f.used, 1)
})

test('dusk preserves the last wood and uses no unsupported fuel or unconfirmed cooking time', async () => {
  for (const variant of ['last wood', 'nether plank', 'late', 'departed', 'no receipt', 'single fuel']) {
    const f = kitchen(variant === 'late' ? 12400 : 11600, variant !== 'no receipt')
    f.ctx.memory.stage = 'stronghold'
    f.ctx.memory.stronghold = { departed: variant === 'departed' }
    f.items[1] = { name: variant === 'nether plank' ? 'minecraft:crimson_planks' : 'minecraft:birch_planks', count: 1 }
    f.items.push({ name: 'minecraft:cooked_beef', count: 15 }, { name: 'minecraft:oak_log', count: variant === 'last wood' ? 3 : 4 })
    const out = await f.step()
    assert.equal(f.meals.length, ['single fuel', 'no receipt'].includes(variant) ? 1 : 0, variant)
    assert.equal(out.reason.includes('個、持ち物に受け取り'), variant === 'single fuel', variant)
    if (f.meals.length) assert.equal(f.meals[0][2], 1)
  }
})

test('an idle oven with a recorded charcoal charge can be checked for dusk cooking even with an empty fuel bag', async () => {
  const f = kitchen()
  f.items[1].count = 0
  f.ctx.memory.early.furnaceWork = { ovens: [{ at: f.oven, observed: { slots: [{ count: 0 }, { name: 'minecraft:charcoal', count: 1 }, { count: 0 }] } }] }
  assert.match((await f.step()).reason, /3個.*受け取り/)
  assert.deepEqual(f.meals[0], [f.oven, 'minecraft:porkchop', 3, null, 0, 'minecraft:cooked_porkchop'])
  f.time = 12600
  await f.step()
  assert.equal(f.used, 1)
})

test('only an established hunt or a spawner sets the matching half-stock food order', () => {
  const { refillGoal } = require('../src/modes/nether/nether-food')
  const route = { roundTrip: true, firstReturned: true, blazeSpawner: { x: 0, y: 60, z: 10 } }
  assert.equal(refillGoal(route, 32), 16)
  assert.equal(refillGoal({ ...route, pearlGoal: 14 }, 32), 32)
  const known = { ...route, pearlGoal: 14, pearlHunt: { goodSite: '1,2' } }
  assert.equal(refillGoal(known, 32), 16)
  assert.equal(refillGoal({ ...known, barterGoal: 14 }, 32), 32)
  assert.equal(refillGoal({ ...known, roundTrip: false }, 32), 32)
})

test('a return to a productive forest cooks the last meal at dusk from a spare plank in the oven', async () => {
  const f = kitchen()
  f.items[1].count = 0
  f.items.push({ name: 'minecraft:cooked_beef', count: 15 })
  f.ctx.memory.nether = { roundTrip: true, firstReturned: true, pearlGoal: 14, pearlHunt: { goodSite: '10,5' } }
  f.ctx.memory.early.furnaceWork = { ovens: [{ at: f.oven, observed: { slots: [{ count: 0 }, { name: 'minecraft:oak_planks', count: 1 }, { count: 0 }] } }] }
  assert.match((await f.step()).reason, /1個.*受け取り/)
  assert.deepEqual(f.meals[0], [f.oven, 'minecraft:porkchop', 1, null, 0, 'minecraft:cooked_porkchop'])
  f.time = 12600
  await f.step()
  assert.equal(f.used, 1)
})

test('a short dusk, uncertain bag, active furnace or unconfirmed meal never supplies food by assumption', async () => {
  for (const why of ['late', 'unknown', 'busy', 'unconfirmed', 'hostile']) {
    const f = kitchen(why === 'late' ? 12400 : 11600, false)
    if (why === 'unknown') f.ctx.shared.inventoryUncertain = true
    if (why === 'busy') f.ctx.memory.early.furnaceWork = { ovens: [{ at: f.oven, intent: { operation: 'input' } }] }
    if (why === 'hostile') f.ctx.runtime.hostiles = () => [{ positionKnown: false }]
    assert.doesNotMatch((await f.step()).reason, /受け取り/)
    assert.equal(f.meals.length, why === 'unconfirmed' ? 1 : 0)
    assert.equal(f.items[0].count, 4)
  }
})

test('a short Nether food stock may use a free furnace while another one holds ore', async () => {
  const f = kitchen()
  const other = require('../src/modes/house/house-furnace-work').homeFurnaces(f.ctx)[1]
  const get = f.ctx.getBlock
  f.ctx.getBlock = (x, y, z) => x === other.x && y === other.y && z === other.z
    ? { known: true, name: 'minecraft:furnace' } : get(x, y, z)
  f.ctx.memory.early.furnaceWork = { ovens: [{ at: f.oven, minimum: { count: 2, output: 'minecraft:iron_ingot' } }] }
  f.ctx.memory.nether = { roundTrip: true }
  f.items.push({ name: 'minecraft:cooked_beef', count: 8 })
  await f.step()
  assert.deepEqual(f.meals[0]?.[0], other)
  assert.equal(f.ctx.memory.early.furnaceWork.ovens[0].minimum.count, 2)
})

test('dusk cooking rechecks the remaining time after the walk, and a missed window leaves the bed available', async () => {
  const f = kitchen()
  const run = () => nightHome(f.ctx, { clock: () => ({ time: f.time, source: f.source }), approach: async (_, p) => {
    if (p.x === f.oven.x && p.z === f.oven.z) f.time = 12580
    return true
  } })
  await run()
  assert.equal(f.meals.length, 0)
  await f.step()
  assert.equal(f.used, 1)
})

test('by day, with an unknown clock or without a finished house, the step is not a night step', async () => {
  assert.equal(await scene({ time: 6000 }).step(), null)
  assert.equal(await scene({ source: 'guess' }).step(), null, 'an unknown clock is not a night')
  const f = scene(); f.ctx.shared.playerHouse.done = false
  assert.equal(await f.step(), null)
})

test('after dusk away from home: the step walks home and does nothing else', async () => {
  const f = scene({ home: false })
  assert.equal((await f.step()).reason, '夜のため、本拠点へ戻ります。')
  assert.equal(f.used, 0)
})

test('at home the bed is used; the night is slept when the received clock says morning', async () => {
  const f = scene()
  const out = await f.step()
  assert.equal(f.used, 1)
  assert.equal(f.woken, 0, 'the server woke the sleeper')
  assert.equal(out.reason, '朝になりました。作業に戻ります。')
  assert.equal(await f.step(), null, 'morning: the ordinary steps go on')
})

test('the night does not pass: out of the bed, wait in the house, try again after the rest', async () => {
  const f = scene({ skips: false })
  assert.equal((await f.step()).reason, '夜のため、本拠点の中で朝を待ちます。')
  assert.equal(f.used, 1); assert.equal(f.woken, 1)
  f.tick(2000)
  await f.step()
  assert.equal(f.used, 1, 'not again within the rest')
  f.tick(TRY_MS)
  await f.step()
  assert.equal(f.used, 2)
})

test('a refused bed (monsters near) is logged and the Bot stays in the house', async () => {
  const f = scene({ refuse: 'monsters nearby' })
  assert.equal((await f.step()).reason, '夜のため、本拠点の中で朝を待ちます。')
  assert.equal(f.logs.filter(line => /本拠点のベッドを使えません（monsters nearby）/.test(line)).length, 1)
})

// Live 2026-12-24 17:15:03-17:21:31 JST, the first night with the starter's bed (229, 118, 130): 「夜のため、本拠点へ
// 戻ります。」, then the trip home dug its own night pit 35 m from the bed and the night passed in it, unslept.
// Before (main 0cfdf8f): the approach ran with no mark, and the long trip stopped for its night pit.
const lid = () => {
  const calls = []
  return { calls, sleeping: () => false, under: () => true, enterNight: async () => { calls.push('enterNight'); return { phase: 'waiting', reason: NIGHT, wait: { code: 'DAWN' }, way: 'pit' } } }
}

test('35 m from the bed after dusk the walk home goes on, marked so that its trip digs no night pit on the way', async () => {
  const rest = lid(), f = scene({ home: false, rest }), bed = bedOf(origin)
  f.ctx.getFeet = () => ({ x: bed.x + 35.5, y: 64, z: bed.z + 0.5 })
  assert.equal((await f.step()).reason, '夜のため、本拠点へ戻ります。')
  assert.equal(f.approached, 1)
  assert.deepEqual(f.homeward, [true], 'marked while the trip home runs')
  assert.equal(f.ctx.shared.travelNightHome, undefined, 'and not after it')
  assert.deepEqual(rest.calls, [])
})

test('farther than 64 m from the bed after dusk the night is spent under a lid where the Bot stands, with no walk home', async () => {
  const rest = lid(), f = scene({ rest }), bed = bedOf(origin)
  f.ctx.getFeet = () => ({ x: bed.x + 80.5, y: 64, z: bed.z + 0.5 })
  const out = await f.step()
  assert.equal(out.reason, NIGHT)
  assert.equal(out.way, 'under')
  assert.deepEqual(rest.calls, ['enterNight'])
  assert.equal(f.approached, 0)
  assert.equal(f.used, 0)
})

test("already under the long trip's lid the night is waited out in it; out of its column the walk home goes on", async () => {
  const rest = lid(), f = scene({ rest }), bed = bedOf(origin)
  f.ctx.getFeet = () => ({ x: bed.x + 35.5, y: 61, z: bed.z + 0.5 })
  f.ctx.shared.travelNight = { cover: { x: bed.x + 35, y: 63, z: bed.z }, reason: 'night', pitTried: 0 }
  const out = await f.step()
  assert.deepEqual(out, { phase: 'waiting', reason: NIGHT, wait: { code: 'DAWN' }, way: 'under' })
  assert.equal(f.approached, 0)
  rest.under = () => false
  await f.step()
  assert.equal(f.approached, 1)
})

test("the walk home has two minutes a night; then, outside the house, the night goes under a lid where the Bot stands", async () => {
  const rest = lid(), f = scene({ home: false, rest }), bed = bedOf(origin)
  f.ctx.getFeet = () => ({ x: bed.x + 20.5, y: 64, z: bed.z + 0.5 })
  assert.equal((await f.step()).reason, '夜のため、本拠点へ戻ります。')
  f.tick(119000)
  await f.step()
  assert.deepEqual(f.homeward, [true, true])
  assert.deepEqual(rest.calls, [])
  f.tick(1000)
  assert.equal((await f.step()).way, 'under')
  assert.deepEqual(rest.calls, ['enterNight'])
  assert.equal(f.approached, 2)
})

// Live 2026-12-24 19:53:34-19:59:52 JST, 39 m from the bed at (219, 93, 99) below the house: the walk's two minutes
// over, no lid could be made where the Bot stood, and the trip home, unmarked, held for a pit of its own that could not be
// made there either (「ここに夜の穴を作れません: OPEN_WALL:minecraft:air」 eight times): six minutes standing in the open.
// Before: the late walk went on unmarked (homeward false).
test('late, with no lid to be made where it stands, the walk home goes on marked: its trip holds for no pit of its own', async () => {
  const rest = { ...lid(), enterNight: async () => { rest.calls.push('enterNight'); return null } }, f = scene({ home: false, rest }), bed = bedOf(origin)
  f.ctx.getFeet = () => ({ x: bed.x + 20.5, y: 64, z: bed.z + 0.5 })
  await f.step()
  f.tick(120000)
  assert.equal((await f.step()).reason, '夜のため、本拠点へ戻ります。')
  assert.deepEqual(f.homeward, [true, true])
  assert.equal(f.ctx.shared.travelNightHome, undefined, 'not after the walk')
  f.tick(600000)
  await f.step()
  assert.deepEqual(f.homeward, [true, true, true], 'however long the night has gone on')
  assert.deepEqual(rest.calls, ['enterNight', 'enterNight'], 'a lid is looked for again on each later look')
})

// Live 2026-12-24 20:01:25 JST, the first answer read: the bed was used from where the walk home ended, 4 m from it and
// inside a click's reach, and the server answered 「ベッドが遠い（tile.bed.tooFar）」.
// Before: no walk at all while the click could be aimed from where the Bot stood.
const floored = bed => (x, y, z) => x === bed.x && y === bed.y && z === bed.z ? { known: true, name: 'minecraft:bed', boundingBox: 'block' }
  : y === bed.y - 1 ? { known: true, name: 'minecraft:stone', boundingBox: 'block' } : { known: true, name: 'minecraft:air', boundingBox: 'empty' }
test('home 4 m from the bed with the click in reach, the Bot walks beside the bed before it uses it', async () => {
  const f = scene(), bed = bedOf(origin)
  let feet = { x: bed.x + 4.5, y: bed.y, z: bed.z + 0.5 }
  const walks = [], usedFrom = []
  f.ctx.getBlock = floored(bed); f.ctx.getFeet = () => feet
  f.ctx.hands.walk = async stand => { walks.push(stand); feet = { ...stand }; return true }
  const useBed = f.ctx.operations.interactions.useBed
  f.ctx.operations.interactions.useBed = async at => { usedFrom.push(feet); return useBed(at) }
  await f.step()
  assert.equal(walks.length, 1)
  assert.equal(usedFrom.length, 1)
  assert.ok(Math.hypot(usedFrom[0].x - bed.x - 0.5, usedFrom[0].z - bed.z - 0.5) <= 1.5, 'used from the cell beside the bed')
})

test('already beside the bed the Bot uses it from where it stands', async () => {
  const f = scene(), bed = bedOf(origin), walks = []
  f.ctx.getBlock = floored(bed); f.ctx.getFeet = () => ({ x: bed.x + 1.5, y: bed.y, z: bed.z + 0.5 })
  f.ctx.hands.walk = async stand => { walks.push(stand); return true }
  await f.step()
  assert.deepEqual(walks, [])
  assert.equal(f.used, 1)
})

test("in the house the bed stays the night's place after the walk's two minutes", async () => {
  const rest = lid(), f = scene({ rest, skips: false }), bed = bedOf(origin)
  f.ctx.getFeet = () => ({ x: bed.x + 0.5, y: bed.y, z: bed.z + 0.5 })
  await f.step()
  f.tick(TRY_MS + 120000)
  await f.step()
  assert.deepEqual(rest.calls, [])
  assert.equal(f.used, 2)
})

test('each night has its own two minutes: the record goes by day, and one of an earlier night is not this one', async () => {
  const rest = lid(), f = scene({ home: false, rest }), bed = bedOf(origin)
  f.ctx.getFeet = () => ({ x: bed.x + 20.5, y: 64, z: bed.z + 0.5 })
  await f.step()
  f.tick(120000)
  assert.equal((await f.step()).way, 'under')
  f.time = 24000 + 100
  assert.equal(await f.step(), null)
  assert.equal(f.ctx.shared.dragonNight.homeWalk, undefined)
  f.time = 24000 + 13000
  assert.equal((await f.step()).reason, '夜のため、本拠点へ戻ります。')
  assert.deepEqual(rest.calls, ['enterNight'], 'the next night walks home again')
  // No look by day (in the mine all day): a record 20 minutes old, or one from later in a night, is an earlier night's.
  f.ctx.shared.dragonNight.homeWalk = { at: f.ctx.now() - 20 * 60000, dayTime: 12000 }
  await f.step()
  f.ctx.shared.dragonNight.homeWalk = { at: f.ctx.now() - 5 * 60000, dayTime: 20000 }
  await f.step()
  assert.deepEqual(rest.calls, ['enterNight'])
  assert.equal(f.approached, 4)
})


// Live 2026-12-24 17:51:21-18:01:21 JST, the first night in the starter house: the bed was used every 30 s and the night
// never passed, and nothing said why (「本拠点のベッドを使いましたが、朝になりません。家の中で朝を待ちます」 each time).
// Before: no packet that could tell was read, and an asleep Bot was taken out of the bed after 12 s.
const BOT = '7'
const say = (f, name, packet) => bedAnswer.observe({ shared: f.ctx.shared, getServerFields: () => ({ runtimeEntityId: BOT }) }, name, packet, f.now)
const asleep = f => {
  say(f, 'set_entity_data', { runtime_entity_id: BOT, metadata: [{ key: 'player_flags', value: 2 }] })
  say(f, 'level_event', { event: 'sleeping_players', data: (2 << 16) | 1 })
  say(f, 'text', { type: 'translation', needs_translation: true, message: '%chat.type.sleeping', parameters: ['HouchiChan'] })
}

function blockedWorkshop () {
  const f = scene({ skips: false, answer: f => say(f, 'text', { type: 'translation', needs_translation: true, message: '%tile.bed.notSafe', parameters: [] }) })
  const { ctx } = f, chest = require('../src/modes/house/house-spawn').chestOf(origin)
  const table = require('../src/modes/house/house-blueprint').placements(origin).find(p => p.item === 'crafting_table').position
  const n = { roundTrip: true, firstReturned: true, fortressReturn: true, barterGoal: 14, gate: { x: 8, y: 72, z: 16 },
    homeGate: { x: 17, y: 64, z: 2 }, fortress: { x: -200, y: 62, z: 90 } }
  ctx.memory = { stage: 'nether', early: {}, nether: n }
  ctx.shared.expeditionStarterOnly = true
  const old = ctx.getBlock, same = (p, x, y, z) => p.x === x && p.y === y && p.z === z
  ctx.getBlock = (x, y, z) => same(chest, x, y, z) ? { name: 'minecraft:chest', known: true }
    : same(table, x, y, z) ? { name: 'minecraft:crafting_table', known: true } : old(x, y, z)
  ctx.getFeet = () => ({ x: chest.x + 0.5, y: chest.y, z: chest.z + 0.5 })
  const items = [{ name: 'minecraft:blaze_powder', count: 14 }, { name: 'minecraft:cobblestone', count: 64 },
    { name: 'minecraft:stick', count: 12 }], actions = []
  ctx.runtime = { raw: () => ({ dimension: 'overworld', health: 20 }), host: () => ({ world: { biomeColumns: () => [] } }),
    inventory: () => ({ known: true, items }), hostiles: () => [{ positionKnown: true, position: { x: 3, y: 71, z: 2 } }] }
  ctx.supplies = { acquire: () => assert.fail('no field trips'), store: async (at, name, amount) => {
    actions.push(['bank', name, amount]); items[0].count = 0; return { reason: 'stored' }
  } }
  ctx.minePorts = { house: { craft: async (name, count, at) => {
    actions.push(['craft', name, count]); assert.deepEqual(at, table)
    items.push({ name, count, durabilityRemaining: 131 }); return true
  } } }
  return Object.assign(f, { actions, n, items })
}

test('a blocked bed in an iron refit gives an idle furnace the last torch job, then retries sleep', async () => {
  const f = blockedWorkshop(), { ctx, items } = f
  ctx.memory.recovery = { rearm: true }
  ctx.memory.early.mine = { branch: { request: { resource: 'raw_iron', requester: 'nether' } } }
  items.splice(0, items.length, { name: 'minecraft:oak_log', count: 1 }, { name: 'minecraft:oak_planks', count: 2 },
    { name: 'minecraft:stick', count: 11 }, { name: 'minecraft:torch', count: 1 }, { name: 'minecraft:crafting_table', count: 1 })
  const oven = require('../src/modes/house/house-furnace-work').homeFurnaces(ctx)[0]
  const get = ctx.getBlock
  ctx.getBlock = (x, y, z) => x === oven.x && y === oven.y && z === oven.z ? { known: true, name: 'minecraft:furnace' } : get(x, y, z)
  ctx.minePorts.house.smelt = async (at, input, amount, fuel, n, output) => {
    assert.deepEqual([at, input, amount, fuel, n, output], [oven, 'minecraft:oak_log', 1, 'minecraft:oak_planks', 1, 'minecraft:charcoal'])
    items[0].count--; items[1].count--; items.push({ name: output, count: amount })
    return amount
  }
  ctx.minePorts.house.craft = async (name, times, table) => {
    assert.deepEqual([name, times, table], ['minecraft:torch', 1, null])
    items[2].count--; items[3].count += 4; items.at(-1).count--
    return true
  }
  await f.step()
  assert.equal(f.used, 1)
  assert.match((await f.step()).reason, /木炭を1個/)
  assert.match((await f.step()).reason, /松明を4本/)
  assert.equal(items[3].count, 5)
  f.tick(TRY_MS)
  await f.step()
  assert.equal(f.used, 2)
})

test('indoor relighting during recovery never counts an unconfirmed recipe or diverts a same-world loot run', async () => {
  const f = blockedWorkshop()
  f.ctx.memory.recovery = { rearm: true }
  f.ctx.memory.early.mine = { branch: { request: { resource: 'raw_iron', requester: 'nether' } } }
  f.items.push({ name: 'minecraft:charcoal', count: 1 })
  let crafts = 0
  f.ctx.minePorts.house.craft = async () => { crafts++; return true }
  await f.step()
  f.ctx.memory.lootRecovery = { dimension: 'overworld' }
  assert.equal((await f.step()).phase, 'waiting')
  assert.equal(crafts, 0)
  f.ctx.memory.lootRecovery = { dimension: 'nether' }
  assert.equal((await f.step()).phase, 'waiting')
  assert.equal(crafts, 1)
})

test('only after a server refusal, secure powder and make the tunnel picks without giving up the next bed attempt', async () => {
  const f = blockedWorkshop()
  await f.step()
  assert.equal(f.used, 1)
  assert.deepEqual(f.actions, [])
  assert.match((await f.step()).reason, /歪んだ森/)
  assert.equal(f.n.pearlGoal, 14)
  assert.equal(f.n.warped, undefined)
  await f.step()
  assert.deepEqual(f.actions, [['bank', 'blaze_powder', 14]])
  assert.match((await f.step()).reason, /ツルハシを1本/)
  assert.deepEqual(f.actions[1], ['craft', 'minecraft:stone_pickaxe', 1])
  f.tick(TRY_MS)
  await f.step()
  assert.equal(f.used, 2)
  assert.equal(f.actions.length, 2)
})

test('a mob inside the home, unknown inventory or missing receipt prevents false workshop progress', async () => {
  const f = blockedWorkshop()
  await f.step()
  f.ctx.runtime.hostiles = () => [{ positionKnown: true, position: f.ctx.getFeet() }]
  assert.equal((await f.step()).phase, 'waiting')
  f.ctx.runtime.hostiles = () => []
  f.ctx.shared.inventoryUncertain = true
  assert.equal((await f.step()).phase, 'waiting')
  assert.equal(f.n.barterGoal, 14)
  f.ctx.shared.inventoryUncertain = false
  f.items[0].count = 0
  f.ctx.minePorts.house.craft = async () => true
  await f.step()
  for (let i = 0; i < 3; i++) assert.doesNotMatch((await f.step()).reason, /持ち物で確認/)
  assert.equal((await f.step()).phase, 'waiting')
  assert.equal(f.actions.length, 0)
})

test('indoor preparation preserves a viable barter and never crafts digging tools for an unselected search', async () => {
  const f = blockedWorkshop()
  f.items.push({ name: 'minecraft:gold_ingot', count: 24 })
  await f.step()
  await f.step()
  assert.equal(f.n.barterGoal, 14)
  assert.equal(f.n.pearlGoal, undefined)
  assert.equal(f.n.forestSearch, undefined)
  assert.deepEqual(f.actions, [['bank', 'blaze_powder', 14]])
  assert.equal((await f.step()).phase, 'waiting')
  assert.equal(f.actions.length, 1)
})

test("a refusal (monsters near) ends the wait for the morning at once, and the log says the server's words", async () => {
  const f = scene({ skips: false, answer: f => say(f, 'text', { type: 'translation', needs_translation: true, message: '§f%tile.bed.notSafe', parameters: [] }) })
  const start = f.now()
  assert.equal((await f.step()).reason, '夜のため、本拠点の中で朝を待ちます。')
  assert.ok(f.now() - start < 1000, 'no 12 s wait after a refusal')
  assert.equal(f.woken, 1)
  assert.deepEqual(f.logs, ['プレイヤーモード: 本拠点のベッドを使いましたが、朝になりません（サーバーの返事: 近くに敵がいる（tile.bed.notSafe）・ベッドの近くに受信した敵はいない）。家の中で朝を待ちます'])
})

// Live 2026-12-25 08:55-09:05, 10:14 and 11:53-12:04 JST: the bed was refused for monsters up to 19 times a night, and
// nothing said where they were.
test('a refusal for monsters names the received monsters within the game’s reach of the bed, nearest first', async () => {
  const f = scene({ skips: false, answer: f => say(f, 'text', { type: 'translation', needs_translation: true, message: '§f%tile.bed.notSafe', parameters: [] }) })
  const bed = bedOf(origin), at = (dx, dy, dz) => ({ x: bed.x + dx + 0.5, y: bed.y + dy, z: bed.z + dz + 0.5 })
  f.ctx.runtime = { hostiles: () => [
    { entityType: 'minecraft:skeleton', alive: true, position: at(-7, -5, 2) },
    { entityType: 'minecraft:zombie', alive: true, position: at(3, 0, -2) },
    { entityType: 'minecraft:creeper', alive: true, position: at(12, 0, 0) },
    { entityType: 'minecraft:spider', alive: true, position: at(0, 9, 0) },
    { entityType: 'minecraft:zombie', alive: false, position: at(1, 0, 1) }
  ] }
  await f.step()
  assert.equal(f.logs.at(-1), `プレイヤーモード: 本拠点のベッドを使いましたが、朝になりません（サーバーの返事: 近くに敵がいる（tile.bed.notSafe）・ベッドの近くの敵: zombie (${bed.x + 3}, ${bed.y}, ${bed.z - 2})・skeleton (${bed.x - 7}, ${bed.y - 5}, ${bed.z + 2})）。家の中で朝を待ちます`)
  // Another refusal says nothing of the monsters.
  const g = scene({ skips: false, answer: g => say(g, 'text', { type: 'translation', needs_translation: true, message: '%tile.bed.noSleep', parameters: [] }) })
  g.ctx.runtime = f.ctx.runtime
  await g.step()
  assert.equal(g.logs.at(-1), 'プレイヤーモード: 本拠点のベッドを使いましたが、朝になりません（サーバーの返事: まだ眠れる時刻ではない（tile.bed.noSleep））。家の中で朝を待ちます')
})

test('with no answer at all the log says so', async () => {
  const f = scene({ skips: false })
  await f.step()
  assert.deepEqual(f.logs, ['プレイヤーモード: 本拠点のベッドを使いましたが、朝になりません（サーバーの返事なし）。家の中で朝を待ちます'])
})

test('asleep by the server while another player is awake: the night is waited in the bed, and morning takes it out', async () => {
  const f = scene({ skips: false, answer: asleep })
  const out = await f.step()
  assert.deepEqual(out, { phase: 'waiting', reason: '夜のため、本拠点のベッドの中で朝を待ちます。', wait: { code: 'DAWN' }, way: 'bed' })
  assert.equal(f.woken, 0, 'left in the bed')
  assert.deepEqual(f.logs, ['プレイヤーモード: 本拠点のベッドで眠りましたが、朝になりません（サーバーの返事: ほかのプレイヤーも眠らないと朝にならない（chat.type.sleeping）・眠っている人 1/2・眠った）。ベッドの中で朝を待ちます'])
  f.tick(3 * TRY_MS)
  assert.equal((await f.step()).way, 'bed')
  assert.equal(f.used, 1, 'no new use of the bed while asleep')
  f.time = 24000 + 100
  assert.equal(await f.step(), null)
  assert.equal(f.woken, 1, 'out of the bed: the server still held the Bot in it')
  assert.equal(f.logs.at(-1), 'プレイヤーモード: 本拠点のベッドの中で朝になりました（受信した時計で確認）')
  assert.equal(f.ctx.shared.dragonNight.inBed, undefined)
})

test('woken in the night (a hit): out of the wait in the bed, and the bed is tried again after the rest', async () => {
  const f = scene({ skips: false, answer: asleep })
  await f.step()
  f.tick(1000)
  say(f, 'animate', { action_id: 'wake_up', runtime_entity_id: BOT })
  assert.equal((await f.step()).reason, '夜のため、本拠点の中で朝を待ちます。')
  assert.match(f.logs.at(-1), /^プレイヤーモード: 本拠点のベッドから起きました（サーバーの返事: .*起こされた）。家の中で朝を待ちます$/)
  assert.equal(f.used, 1)
  f.tick(TRY_MS)
  assert.equal((await f.step()).way, 'bed')
  assert.equal(f.used, 2)
})

test("the server's answer: only its own words and the Bot's own flags count", () => {
  const shared = {}, host = { shared, getServerFields: () => ({ runtimeEntityId: BOT }) }
  let clock = 100
  const now = () => clock
  assert.equal(bedAnswer.observe(host, 'text', { type: 'chat', source_name: 'someone', message: 'tile.bed.notSafe' }, now), false, 'player chat is never read')
  assert.equal(bedAnswer.observe(host, 'text', { type: 'translation', message: '%commands.generic.disabled' }, now), false)
  assert.equal(bedAnswer.observe(host, 'set_entity_data', { runtime_entity_id: '8', metadata: [{ key: 'player_flags', value: 2 }] }, now), false, 'another player')
  assert.equal(bedAnswer.observe(host, 'set_entity_data', { runtime_entity_id: BOT, metadata: [{ key: 'player_flags', value: 0 }] }, now), false, 'awake flags are no waking')
  assert.equal(bedAnswer.observe(host, 'level_event', { event: 'particle_destroy', data: 5 }, now), false)
  clock = 200
  assert.equal(bedAnswer.observe(host, 'text', { type: 'json', message: '{"rawtext":[{"translate":"tile.bed.noSleep"}]}' }, now), true)
  assert.equal(bedAnswer.observe(host, 'level_event', { event: 'sleeping_players', data: (3 << 16) | 2 }, now), true)
  assert.equal(bedAnswer.observe(host, 'set_entity_data', { runtime_entity_id: BOT, metadata: [{ key: 'player_flags', value: 2 }] }, now), true)
  assert.deepEqual(bedAnswer.answerSince(shared, 150), { said: ['tile.bed.noSleep'], refused: true, asleep: true, woke: false, sleepers: { sleeping: 2, players: 3 } })
  assert.deepEqual(bedAnswer.answerSince(shared, 250), { said: [], refused: false, asleep: false, woke: false, sleepers: null }, 'nothing since a later use')
  clock = 300
  assert.equal(bedAnswer.observe(host, 'respawn', { state: 1 }, now), true, 'a respawn ends the sleep')
  assert.deepEqual(bedAnswer.answerSince(shared, 150).woke, true)
  assert.equal(bedAnswer.describe(bedAnswer.answerSince(shared, 150)), 'サーバーの返事: まだ眠れる時刻ではない（tile.bed.noSleep）・眠っている人 2/3・起こされた')
  assert.equal(bedAnswer.observe(host, 'text', { type: 'raw', message: 'tile.bed.respawnSet' }, now), true)
  assert.equal(bedAnswer.answerSince(shared, 250).refused, false, 'setting the spawn point is no refusal')
})

// Live 2026-12-24 18:11:10 JST: a trip 49 m from the bed dug its own night pit at the received time 11616 before the
// night step ran, and the night passed in it (18:11-18:21 JST), the bed unused.
test("another step's trip at dusk within 64 m of the bed is given up once a night, so that the night step walks home", () => {
  const bed = bedOf(origin), shared = { playerHouse: { origin, done: true } }
  const feet = { x: bed.x + 49.5, y: 64, z: bed.z + 0.5 }, dusk = { time: 11616, source: 'server_set_time' }
  let now = 1e6
  assert.equal(tripYields(shared, { feet, clock: { time: 6000, source: 'server_set_time' }, now }), null, 'by day the trip goes on')
  assert.equal(tripYields(shared, { feet, clock: { time: 11616, source: 'guess' }, now }), null, 'an unknown clock is no dusk')
  assert.equal(tripYields(shared, { feet: { ...feet, x: bed.x + 80.5 }, clock: dusk, now }), null, 'farther than 64 m: its own pit, as before')
  assert.equal(tripYields({ ...shared, travelNightHome: { until: now + 60000 } }, { feet, clock: dusk, now }), null, 'the walk home itself')
  assert.equal(tripYields({ ...shared, travelNight: { cover: { x: 1, y: 2, z: 3 } } }, { feet, clock: dusk, now }), null, 'already under a lid')
  assert.equal(tripYields({ playerHouse: { origin, done: false } }, { feet, clock: dusk, now }), null, 'a house its build owns has no bed to go to')
  assert.equal(Math.round(tripYields(shared, { feet, clock: dusk, now }).away), 49)
  now += 60000
  assert.equal(tripYields(shared, { feet, clock: { time: 12816, source: 'server_set_time' }, now }), null, 'once a night: a later trip of this night digs its pit')
  now += 20 * 60000
  assert.ok(tripYields(shared, { feet, clock: { time: 24000 + 11600, source: 'server_set_time' }, now }), 'the next night again')
})

test('2026-12-31 17:03 JST: after a night slept, the dusk ten minutes later ends its trip for the bed again', async () => {
  const f = scene({ time: 6000 }), bed = bedOf(origin), { shared } = f.ctx
  const feet = { x: bed.x + 49.5, y: 64, z: bed.z + 0.5 }
  const ask = time => tripYields(shared, { feet, clock: { time, source: 'server_set_time' }, now: f.now() })
  assert.ok(ask(11000))
  f.tick(60000)
  assert.equal(ask(11600), null, 'still the same evening')
  f.time = 24000 + 500
  await f.step()
  f.tick(9 * 60000)
  assert.ok(ask(24000 + 11634), 'the next evening, twelve minutes on')
})

// The walk home begins before dusk by the way to the bed (dragon-night.js `leaveAt`): 49 m across and 1 down is 400 + 40 x
// (49 + 2) = 2440 received ticks before the bed can be used (12542), at 10102.
test('the trip asks at each look: before dark near the bed, by the way home, it is cancelled with a line, and the night step takes the night', async () => {
  const bed = bedOf(origin), shared = { playerHouse: { origin, done: true } }, lines = []
  let time = 9900, now = 1e6, busy = false, cancels = 0
  const runtime = { raw: () => ({ dimension: 'overworld' }), travel: () => ({ travelClock: () => ({ time, source: 'server_set_time' }) }) }
  const ctx = { shared, memory: { stage: 'early', early: {} }, getFeet: () => ({ x: bed.x + 49.5, y: 64, z: bed.z + 0.5 }) }
  const ends = () => duskEndsTrip({ ctx, runtime, shared, feet: ctx.getFeet(), log: line => lines.push(line), now })
  // The real waiting loop of a step's trip (dragon-trip.js), with this as its `cancelled`.
  const trip = expeditionTrip({ start: async () => { busy = true; return { operationId: 1 } }, status: () => ({ busy, operationId: 1, remaining: 60 }), cancel: async () => { cancels++; busy = false },
    cancelled: ends, now: () => now, sleep: async ms => { now += ms; time += 10 } })
  const out = await trip
  assert.equal(out.ended, 'cancelled')
  assert.equal(cancels, 1)
  assert.ok(time >= 10102 && time < 10120, `at the way home's own time, not at dusk: ${time}`)
  assert.deepEqual(lines, ['遠征: 暗くなるため、長距離移動をやめて本拠点のベッドへ戻ります（ベッドまで 49m）'])
  ctx.memory.stage = 'nether'
  shared.dragonNight = {}
  assert.equal(ends(), false, 'past the overworld part the night step does not run: the trip goes on')
})

// Live 2026-12-24 18:24-18:41 JST: the death's walk back to the house's reserve chest (refused for fifteen minutes,
// CONTAINER_LIFE_UNCONFIRMED) went before the night, and the night was spent beside that chest, the bed unused.
test("only the death's drops go before the night: the walk back to the reserve chest waits for the morning", () => {
  const { recoveryHoldsNight } = require('../src/modes/dragon-night')
  assert.equal(recoveryHoldsNight({}), false)
  assert.equal(recoveryHoldsNight({ recovery: { at: 1, cause: 'zombie' } }), true, 'the drops are not looked at yet')
  assert.equal(recoveryHoldsNight({ recovery: { at: 1, lootChecked: true }, lootRecovery: { position: { x: 300, y: 117, z: 173 } } }), true, 'the drops are picked up')
  assert.equal(recoveryHoldsNight({ lootRecovery: { position: { x: 300, y: 117, z: 173 } } }), true)
  assert.equal(recoveryHoldsNight({ recovery: { at: 1, lootChecked: true } }), false, 'the reserve chest waits')
  assert.equal(recoveryHoldsNight({ recovery: { at: 1, cause: 'rearm', lootChecked: true } }), false)
  assert.equal(recoveryHoldsNight({ recovery: { at: 1, gather: { name: 'iron_ingot', count: 3 } } }), false)
})

// Live 2026-12-25 08:32:36 JST: killed by zombies by the shaft's top 17 m from the bed at the received time 16232, the Bot
// respawned by the bed, went back for its drops at once with nothing in its hands, and a skeleton shot it dead on the way
// (08:33:12); respawned again it slept at once and the night passed, and the drops were not found again.
test('after a death at night the respawn by the bed tries the bed once before the drops, which go first when it is not slept', async () => {
  const { recoveryHoldsNight, SLEEP_FIRST_MS } = require('../src/modes/dragon-night')
  const f = scene({ time: 16232, skips: false })
  const bed = bedOf(origin), death = f.now()
  const record = { stage: 'early', early: {}, recovery: { at: death, cause: 'zombie', dimension: 'overworld', position: { x: bed.x + 14, y: bed.y - 5, z: bed.z - 10 } } }
  const byBed = { x: bed.x + 1.5, y: bed.y, z: bed.z + 0.5 }
  const at = (extra = {}) => ({ shared: f.ctx.shared, feet: byBed, clock: { time: f.time, source: f.source }, now: f.now(), ...extra })
  // The runtime's order (dragon-runtime.js): the night step unless the drops hold the night, then the recovery.
  const look = async () => recoveryHoldsNight(record, at()) ? 'drops' : (await f.step())?.reason
  f.tick(3000)
  assert.equal(recoveryHoldsNight(record), true, 'asked without where and when: the drops first, as before')
  assert.equal(await look(), '夜のため、本拠点の中で朝を待ちます。', 'the bed is tried first')
  assert.equal(f.used, 1)
  assert.equal(await look(), 'drops', 'not slept: the drops go first')
  // Slept: the morning comes at once and the drops are walked to by day.
  const g = scene({ time: 16232 }), slept = { ...record, recovery: { ...record.recovery, at: g.now() } }
  g.tick(3000)
  assert.equal(recoveryHoldsNight(slept, { shared: g.ctx.shared, feet: byBed, clock: { time: g.time, source: g.source }, now: g.now() }), false)
  assert.equal((await g.step()).reason, '朝になりました。作業に戻ります。')
  assert.equal(g.used, 1)
  assert.equal(await g.step(), null, 'morning: the night step lets the recovery go on')
  // The drops go first: away from the bed, before the bed can be used, late after the death, once a pickup began, with
  // no received clock or no bed.
  const fresh = { ...record, recovery: { ...record.recovery, at: f.now() } }
  delete f.ctx.shared.dragonNight
  assert.equal(recoveryHoldsNight(fresh, at()), false)
  assert.equal(recoveryHoldsNight(fresh, at({ feet: { ...byBed, x: bed.x + 20.5 } })), true)
  assert.equal(recoveryHoldsNight(fresh, at({ clock: { time: 12000, source: f.source } })), true)
  assert.equal(recoveryHoldsNight(fresh, at({ now: f.now() + SLEEP_FIRST_MS + 1 })), true)
  assert.equal(recoveryHoldsNight({ ...fresh, lootRecovery: { at: fresh.recovery.at, position: fresh.recovery.position, tried: ['7'] } }, at()), true)
  assert.equal(recoveryHoldsNight(fresh, at({ clock: { time: 16232, source: 'guess' } })), true)
  assert.equal(recoveryHoldsNight(fresh, at({ shared: { playerHouse: { origin, done: false } } })), true)
})

// Live 2026-12-24 18:51:08-19:01:34 JST: a long trip of the starter jobs (the first tools, a walk to the trees) dug its
// own night pit at (236, 117, 130), 7 m from the bed (229, 118, 130), at the received time 11639, and the expedition
// waited for that trip until the morning (「待ち OWNER は期限切れ」); the bed was not used.
test('an overworld mining death during a Nether refill restores bedtime without abandoning a pickup or a live crossing', () => {
  const { nightTakes, nightYield } = require('../src/modes/dragon-night')
  const bed = bedOf(origin)
  const record = {
    stage: 'nether', early: { outfitted: true }, lastLife: { connectionId: 'new', deathId: 0 },
    lastDeath: { dimension: 'overworld', stage: 'nether' },
    nether: { site: bed, homeGate: { ...bed, x: bed.x + 11 }, roundTrip: true, gate: { x: 1, y: 60, z: 1 },
      departure: { from: 'overworld', connectionId: 'old', deathId: 0 } }
  }
  const shared = { expeditionStarterOnly: true, playerHouse: { origin, done: true }, worldTime: { ticks: 13900, source: 'server_set_time' } }
  const args = { record, shared, feet: { ...bed, z: bed.z - 20 }, runtime: { raw: () => ({ dimension: 'overworld' }) } }
  assert.equal(nightTakes(args), true)
  record.lootRecovery = { dimension: 'overworld' }
  assert.equal(nightYield(args), null)
  delete record.lootRecovery
  assert.equal(nightTakes({ ...args, feet: record.nether.homeGate }), false)
  assert.equal(nightTakes({ ...args, feet: { ...bed, y: bed.y - 43 } }), false)
  record.nether.departure.connectionId = 'new'
  assert.equal(nightTakes(args), false)
})

test('after a Nether loss the new life can sleep while gathering supplies, and leaves its drops for the next crossing', () => {
  const { nightYield, recoveryHoldsNight } = require('../src/modes/dragon-night')
  const bed = bedOf(origin)
  const shared = { expeditionStarterOnly: true, playerHouse: { origin, done: true }, worldTime: { ticks: 10800, source: 'server_set_time' } }
  const record = { stage: 'nether', early: { outfitted: true }, lastLife: { deathId: 1 },
    lastDeath: { dimension: 'nether' }, lootRecovery: { dimension: 'nether', position: { x: 12, y: 60, z: 100 } },
    nether: { site: bed, homeGate: { ...bed, x: bed.x + 11 }, gate: { x: 8, y: 96, z: 5 }, roundTrip: true, departure: { from: 'overworld', deathId: 0 } } }
  const args = { shared, record, feet: { ...bed, z: bed.z + 73 }, runtime: { raw: () => ({ dimension: 'overworld' }) } }
  assert.equal(recoveryHoldsNight(record), false)
  assert.match(nightYield(args), /ベッド/)
  assert.ok(record.lootRecovery)
  delete shared.dragonNight
  record.nether.returning = 'supplies'
  record.nether.returningFor = 'health'
  record.recovery = { dimension: 'nether', lootChecked: true, rearm: true, gather: { name: 'iron_pickaxe' } }
  assert.equal(recoveryHoldsNight(record), false)
  assert.match(nightYield(args), /ベッド/, 'a return interrupted by death is not an active portal crossing')
  assert.equal(record.nether.returning, 'supplies', 'night policy does not grant or clear portal evidence')
  delete record.recovery
  assert.equal(nightYield(args), null)
  delete record.nether.returning
  delete shared.dragonNight
  record.nether.departure.deathId = 1
  assert.equal(nightYield(args), null)
  record.lootRecovery.dimension = 'overworld'
  assert.equal(recoveryHoldsNight(record), true)
})

test('before sleep a packed stronghold kit can bank surplus blocks once without putting away its tools or bed', async () => {
  for (const variant of ['normal', 'no receipt', 'no inventory change', 'unknown mob', 'late']) {
    const f = kitchen(variant === 'late' ? 12400 : 11600)
    const { ctx } = f
    ctx.memory = { stage: 'stronghold', early: {}, nether: { finished: true, roundTrip: true, homeGate: { x: 35, y: 65, z: 40 } }, stronghold: {} }
    if (variant === 'unknown mob') ctx.runtime.hostiles = () => [{ positionKnown: false }]
    const names = ['diamond_sword', 'diamond_pickaxe', 'iron_chestplate', 'diamond', 'stone_sword',
      'warped_nylium', 'netherrack', 'warped_fungus', 'bed', 'chest', 'torch', 'shield', 'bow', 'ender_eye']
    while (names.length < 29) names.push('cobblestone')
    f.items.splice(0, f.items.length, ...names.map((name, slot) => ({ slot, name: 'minecraft:' + name, count: 1 })))
    let calls = 0
    ctx.minePorts.storage = { depositHome: async ({ select }) => {
      const stacks = select(ctx.runtime.inventory())
      calls++
      for (const row of stacks) assert.match(row.name, /^minecraft:(?:warped_nylium|warped_fungus|netherrack|stone_sword)$/)
      assert.ok(stacks.length >= 3)
      if (variant !== 'no inventory change') for (const row of stacks) f.items[row.slot].count = 0
      return { serverConfirmed: variant !== 'no receipt' }
    } }
    const out = await f.step()
    assert.equal(out.reason.includes('枠増えました'), variant === 'normal', variant)
    await f.step()
    assert.equal(calls, ['unknown mob', 'late'].includes(variant) ? 0 : 1, variant)
    f.time = 12600
    await f.step()
    assert.equal(f.used, 1)
  }
})

test('the final kit supply walk still returns to bed at dusk, without taking over the mine or the stronghold trip', () => {
  const { nightTakes } = require('../src/modes/dragon-night')
  const f = scene({ home: false, time: 11400 }), bed = bedOf(origin), shared = f.ctx.shared
  shared.expeditionStarterOnly = true
  shared.worldClocks = { 0: { name: 'minecraft:overworld', source: 'server_sync_world_clocks', time: f.time } }
  const feet = { x: bed.x - 1.5, y: bed.y - 4, z: bed.z + 40 }
  const gate = { x: bed.x + 11, y: bed.y, z: bed.z - 6 }
  const record = { stage: 'stronghold', early: {}, stronghold: {}, nether: { finished: true, roundTrip: true, homeGate: gate } }
  const args = { record, shared, runtime: { raw: () => ({ dimension: 'overworld' }) }, feet }
  assert.equal(nightTakes(args), true)
  assert.equal(nightTakes({ ...args, feet: { ...feet, y: bed.y - 30 } }), false)
  assert.equal(nightTakes({ ...args, feet: gate }), false)
  record.stronghold.departed = true
  assert.equal(nightTakes(args), false)
  record.stronghold.departed = false
  record.nether.departure = { from: 'nether' }
  assert.equal(nightTakes(args), false)
})

test('an offshore death marker does not keep a rearming player from the home bed, but local pickups still do', () => {
  const { recoveryHoldsNight, nightYield } = require('../src/modes/dragon-night')
  const f = scene({ home: false, rest: lid(), time: 11450 }), bed = bedOf(origin)
  const shared = f.ctx.shared
  shared.expeditionStarterOnly = true
  shared.worldClocks = { overworld: { name: 'minecraft:overworld', source: 'server_sync_world_clocks', time: 11450 } }
  const feet = { x: bed.x, y: bed.y, z: bed.z + 45 }
  const record = { stage: 'stronghold', stronghold: {}, nether: { finished: true, roundTrip: true, homeGate: { ...bed, x: bed.x + 11 } },
    recovery: { rearm: true, lootChecked: true, at: 200 }, lootRecovery: { at: 200, dimension: 'overworld', position: { ...feet, x: feet.x + 900 } } }
  const args = { record, shared, runtime: { raw: () => ({ dimension: 'overworld' }) }, feet }
  assert.equal(recoveryHoldsNight(record, { feet }), false)
  assert.ok(nightYield(args))
  assert.ok(record.lootRecovery)
  record.lootRecovery.position.x = feet.x + 20
  assert.equal(recoveryHoldsNight(record, { feet }), true)
})

test('a distant End provisions trip starts its return during daylight and never starts a new long walk at night', () => {
  const { nightTakes } = require('../src/modes/dragon-night')
  const f = scene({ home: false, rest: lid(), time: 9600 }), bed = bedOf(origin)
  const shared = f.ctx.shared
  shared.expeditionStarterOnly = true
  shared.worldClocks = { overworld: { name: 'minecraft:overworld', source: 'server_sync_world_clocks', time: 9600 } }
  const feet = { x: bed.x - 150, y: bed.y - 6, z: bed.z }
  const record = { stage: 'stronghold', early: {}, stronghold: {}, nether: { finished: true, roundTrip: true, homeGate: { ...bed, x: bed.x + 11 } } }
  const args = { record, shared, runtime: { raw: () => ({ dimension: 'overworld' }) }, feet }
  assert.equal(nightTakes(args), true)
  assert.equal(nightTakes({ ...args, feet: { ...feet, y: bed.y - 20 } }), false)
  record.stronghold.departed = true
  assert.equal(nightTakes(args), false)
  record.stronghold.departed = false
  shared.worldClocks.overworld.time = 14000
  assert.equal(nightTakes(args), false)
  shared.dragonNight = { homeWalk: { at: Date.now(), dayTime: 9600 } }
  assert.equal(nightTakes(args), true)
})

test('a first scout on the way back from hunting goes to the bed before dusk, even just outside 64 m', async () => {
  const { nightTakes, nightYield } = require('../src/modes/dragon-night')
  const rest = lid(), f = scene({ home: false, rest, time: 10993 }), bed = bedOf(origin)
  const { ctx } = f, shared = ctx.shared
  const feet = { x: bed.x - 1.5, y: bed.y - 6, z: bed.z + 65 }
  const gate = { x: bed.x + 11, y: bed.y, z: bed.z - 6 }
  ctx.getFeet = () => feet
  shared.expeditionStarterOnly = true
  shared.worldClocks = { 0: { name: 'minecraft:overworld', source: 'server_sync_world_clocks', time: f.time } }
  const record = ctx.memory = { stage: 'nether', early: { outfitted: true, reserveReady: true },
    nether: { site: gate, homeGate: gate, departure: { from: 'overworld' } } }
  const args = { record, shared, runtime: { raw: () => ({ dimension: 'overworld' }) }, feet }
  assert.equal(nightTakes(args), true)
  assert.ok(nightYield(args))
  assert.equal((await f.step()).reason, '夜のため、本拠点へ戻ります。')
  assert.deepEqual(rest.calls, [])
  assert.deepEqual(f.homeward, [true])
  assert.equal(nightTakes({ ...args, feet: gate }), false, 'do not interrupt the actual crossing')
  assert.equal(nightTakes({ ...args, feet: { ...feet, z: bed.z + 110 } }), false)
  record.nether.roundTrip = true
  assert.equal(nightTakes(args), false, 'the hunting trip keeps its own plans')
})

test("from dusk near the bed the night is the expedition's, also while the starter jobs have the player", () => {
  const { nightTakes } = require('../src/modes/dragon-night')
  const bed = bedOf(origin), clock = { name: 'minecraft:overworld', source: 'server_sync_world_clocks', time: 6000 }
  const shared = { playerHouse: { origin, done: true }, worldClocks: { 0: clock } }
  let dimension = 'overworld'
  // The received clock is read from `shared`, never from the travel runtime (not there while the runtime is built).
  const runtime = { raw: () => ({ dimension }), travel: () => { throw new ReferenceError("Cannot access 'travelRuntime' before initialization") } }
  const record = { stage: 'early', early: {} }, feet = { x: bed.x + 7.5, y: bed.y - 1, z: bed.z + 0.5 }
  const takes = (extra = {}) => nightTakes({ record, runtime, shared, feet, ...extra })
  assert.equal(takes(), false, 'by day the starter jobs keep the player')
  clock.time = 11639
  assert.equal(takes(), true)
  assert.equal(takes({ feet: { ...feet, x: bed.x + 80.5 } }), false, 'farther than 64 m: the starter jobs keep their own night, as before')
  assert.equal(takes({ feet: null }), false)
  assert.equal(takes({ record: { stage: 'nether', nether: {} } }), false, 'past the overworld part the expedition owns the player anyway')
  const frame = { stage: 'nether', early: { outfitted: true, reserveReady: true }, nether: { site: { ...bed, x: bed.x + 12 } } }
  const building = (options = {}) => takes({ record: frame, shared: { ...shared, expeditionStarterOnly: true }, ...options })
  assert.equal(building(), true, 'still building the first portal outside the house')
  assert.equal(building({ feet: { ...feet, y: -53 } }), false, 'do not stop work at lava depth')
  assert.equal(building({ runtime: { raw: () => ({ dimension: 'nether' }) } }), false)
  frame.nether.homeGate = frame.nether.site
  // Live 2027-01-01 04:18 JST: the gate lit, the kit still gathered from home, the night spent in a pit 27 m from the bed.
  assert.equal(building(), true, 'the kit for the first crossing is gathered from home')
  assert.equal(building({ feet: { x: frame.nether.homeGate.x + 0.5, y: frame.nether.homeGate.y, z: frame.nether.homeGate.z + 0.5 } }), false, 'at the gate the crossing goes on')
  for (const extra of [{ gate: { x: 1, y: 60, z: 1 } }, { roundTrip: true }, { returning: 'supplies' }, { departure: { from: 'nether' } }]) {
    assert.equal(building({ record: { ...frame, nether: { ...frame.nether, ...extra } } }), false, 'gate crossings have their own protection')
  }
  assert.equal(nightTakes({ record, runtime, shared: { ...shared, playerHouse: { origin, done: false } }, feet }), false, 'a house its build owns has no bed')
  assert.equal(nightTakes({ record, runtime, shared: { ...shared, worldClocks: { 0: { ...clock, source: 'guess' } } }, feet }), false, 'an unknown clock is no dusk')
  assert.equal(nightTakes({ record, runtime, shared: { playerHouse: shared.playerHouse, worldTime: { source: 'server_set_time', ticks: 11639 } }, feet }), true, "the set_time clock in the overworld")
  dimension = 'nether'
  assert.equal(takes(), false)
  dimension = 'overworld'
  const unready = { raw: () => ({ dimension }), mineState: () => { throw new ReferenceError("Cannot access 'quarryRuntime' before initialization") } }
  assert.equal(nightTakes({ record: { stage: 'early', early: { mine: { branch: { shaft: {}, plan: {} } } } }, runtime: unready, shared, feet }), false, 'what cannot be read is no night of the expedition')
  clock.time = 24000 + 100
  assert.equal(takes(), false, 'the morning gives the player back')
  shared.dragonNight = { inBed: { at: 1, bed } }
  assert.equal(takes(), true, 'in the bed until the night step lets the Bot out in the morning')
  delete shared.dragonNight.inBed
  shared.travelNight = { cover: { x: 1, y: 2, z: 3 }, owner: 'dragon', reason: 'night' }
  assert.equal(takes({ feet: { ...feet, x: bed.x + 80.5 } }), true, "under the night step's own lid, also far from the bed")
  shared.travelNight.reason = 'rest'
  assert.equal(takes(), false, 'a pit for health by day is not the night')
})

test('a long trip at dusk near the bed ends where it stands, once a night, and not once the night step walks home', () => {
  const { nightYield } = require('../src/modes/dragon-night')
  const bed = bedOf(origin), clock = { name: 'minecraft:overworld', source: 'server_sync_world_clocks', time: 11639 }
  let now = 1e6
  const runtime = { raw: () => ({ dimension: 'overworld' }) }
  const record = { stage: 'early', early: {} }, feet = { x: bed.x + 7.5, y: bed.y - 1, z: bed.z + 0.5 }
  const worldClocks = { 0: clock }, shared = { playerHouse: { origin, done: true }, worldClocks }
  const ask = (extra = {}) => nightYield({ record, runtime, shared, feet, now, ...extra })
  assert.equal(ask({ record: { stage: 'early', early: {}, recovery: { at: 1, cause: 'zombie' } } }), null, "the death's drops go first")
  assert.equal(ask({ shared: { ...shared, travelNightHome: { until: now + 60000 } } }), null, 'the walk home itself')
  assert.equal(ask({ shared: { ...shared, travelNight: { cover: { x: 1, y: 2, z: 3 } } } }), null, 'already under a lid')
  assert.equal(ask({ feet: { ...feet, x: bed.x + 80.5 } }), null, 'farther than 64 m')
  assert.equal(ask(), '暗くなるため、移動をやめて本拠点のベッドへ戻ります（ベッドまで 7m）')
  now += 30000
  assert.equal(ask(), null, 'once a night: a later trip of this night takes its pit')
  now += 20 * 60000
  clock.time += 24000
  assert.ok(ask(), 'the next night again')
  // The night step has begun this night's walk: its trip (late, unmarked) may take a pit of its own, as before.
  const walking = { playerHouse: { origin, done: true }, worldClocks, dragonNight: { homeWalk: { at: now, dayTime: 11639 } } }
  assert.equal(ask({ shared: walking }), null)
  assert.ok(ask({ shared: walking, now: now + 20 * 60000 }), "an earlier night's walk is not this night's")
})

test("a trip ended at dusk for the bed is no failure of its way", async () => {
  const run = async reason => {
    let busy = false, fails = 0, time = 0
    const goal = { spent: () => false, mark: () => {}, step: () => {}, fail: () => { fails++; return { count: 1 } } }
    const out = await expeditionTrip({ start: async () => { busy = true; return { operationId: 1 } },
      status: () => ({ busy, operationId: 1, phase: busy ? 'travelling' : 'stopped', reason: busy ? null : reason, remaining: 60 }),
      cancel: async () => { busy = false }, goal, destination: { x: 100, y: 70, z: 0 }, getFeet: () => ({ x: 0, y: 70, z: 0 }),
      now: () => time, sleep: async ms => { time += ms; busy = false } })
    return { out, fails }
  }
  const night = await run('LONG_TRAVEL_NIGHT_HOME')
  assert.equal(night.out.ended, 'night')
  assert.equal(night.fails, 0)
  const short = await run('LONG_TRAVEL_NO_PROGRESS')
  assert.equal(short.out.ended, 'finished')
  assert.equal(short.fails, 1, 'any other stop is one failure of this way, as before')
})

// Live 2026-12-24 22:11-22:13 JST: the walk home began at dusk (11500) 25 m from the bed and 11 m below it; a skeleton
// shot the Bot beside the house at the received time 13617 and killed it at 22:12:59. Respawned at the bed, it slept at
// once and the night passed. Before: the walk home began at dusk whatever the way home.
test('the walk home begins by the way to the bed, early enough to be in the house before the bed can be used', () => {
  const { leaveAt, SLEEP_AT } = require('../src/modes/dragon-night')
  const { SHELTER_AT } = require('../src/travel/night-stop')
  const bed = bedOf(origin), at = (across, down = 0) => leaveAt({ x: bed.x + across + 0.5, y: bed.y - down, z: bed.z + 0.5 }, bed)
  assert.equal(at(25, 11), SLEEP_AT - 400 - 40 * (25 + 22), "the night of 22:11: 25 m across, 11 m below")
  assert.equal(at(25, 11), 10262)
  assert.equal(at(5), SHELTER_AT, 'near the house: at dusk, as before')
  assert.equal(at(60, 10), 10000, 'never before 10000')
  assert.equal(at(80), SHELTER_AT, 'farther than 64 m: no walk home, the dusk of the night pit')
  assert.equal(leaveAt(null, bed), SHELTER_AT)
  assert.equal(leaveAt({ x: 0, y: 64, z: 0 }, null), SHELTER_AT, 'no bed')
})

test('before dusk at its own time the walk home begins; once begun it holds as the way gets shorter; home early, the bed waits for its time', async () => {
  const f = scene({ home: false, time: 10200, skips: true }), bed = bedOf(origin)
  let feet = { x: bed.x + 25.5, y: bed.y - 11, z: bed.z + 0.5 }
  f.ctx.getFeet = () => feet
  assert.equal(await f.step(), null, 'before 10262: still day for this way')
  f.time = 10300
  assert.equal((await f.step()).reason, '夜のため、本拠点へ戻ります。')
  assert.equal(f.approached, 1)
  // Nearer, the way's own time is dusk again: the walk that has begun goes on.
  feet = { x: bed.x + 5.5, y: bed.y, z: bed.z + 0.5 }; f.time = 10600; f.tick(20000)
  assert.equal((await f.step()).reason, '夜のため、本拠点へ戻ります。')
  assert.equal(f.approached, 2)
  // Home before the bed can be used: no use, the wait is in the house.
  const home = scene({ time: 11800 }), walks = []
  home.ctx.getFeet = () => ({ x: bed.x + 1.5, y: bed.y, z: bed.z + 0.5 })
  home.ctx.hands.walk = async stand => { walks.push(stand); return true }
  const waitOut = await home.step()
  assert.deepEqual(waitOut, { phase: 'waiting', reason: '暗くなる前に本拠点へ戻りました。眠れる時刻まで家の中で待ちます。', wait: { code: 'DAWN' } })
  assert.equal(home.used, 0)
  home.time = 12600
  assert.equal((await home.step()).reason, '朝になりました。作業に戻ります。')
  assert.equal(home.used, 1)
})

test("from the way home's own time near the bed the night is the expedition's", () => {
  const { nightTakes } = require('../src/modes/dragon-night')
  const bed = bedOf(origin), clock = { name: 'minecraft:overworld', source: 'server_sync_world_clocks', time: 10200 }
  const shared = { playerHouse: { origin, done: true }, worldClocks: { 0: clock } }
  const runtime = { raw: () => ({ dimension: 'overworld' }) }, record = { stage: 'early', early: {} }
  const feet = { x: bed.x + 25.5, y: bed.y - 11, z: bed.z + 0.5 }
  assert.equal(nightTakes({ record, runtime, shared, feet }), false)
  clock.time = 10300
  assert.equal(nightTakes({ record, runtime, shared, feet }), true)
  assert.equal(nightTakes({ record, runtime, shared, feet: { x: bed.x + 5.5, y: bed.y, z: bed.z + 0.5 } }), false, 'near the house the work goes on until dusk')
  shared.dragonNight = { homeWalk: { at: Date.now(), dayTime: 10300 } }
  assert.equal(nightTakes({ record, runtime, shared, feet: { x: bed.x + 5.5, y: bed.y, z: bed.z + 0.5 } }), true, 'once the walk home has begun')
})
