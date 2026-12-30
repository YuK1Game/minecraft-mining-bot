'use strict'
// Night stop during long travel (2026-11-14, coordinator relay): the day/night
// cycle is expected to run, so the trip stops before sunset and waits for
// morning in a covered pit. Judged only from the received clock.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { dayPhase, planPit, homeward, inPit } = require('../src/travel/night-stop')
const { createLongTravel } = require('../src/travel/long-travel')
const { createLongTravelRuntime } = require('../src/runtime/long-travel-runtime')

test('an intact lid stays shut for nearby dawn mobs, not the ones in deep caves', () => {
  const { exitThreat } = require('../src/travel/night-stop')
  const lid = { x: 0, y: 70, z: 0 }
  const actor = { entityType: 'minecraft:skeleton', position: { x: 13, y: 71, z: 0.5 } }
  const look = (dayTime, solid = true) => exitThreat(lid, [actor], () => ({ known: true, boundingBox: solid ? 'block' : 'empty' }), dayTime)
  assert.ok(look(200))
  assert.equal(look(200, false), null)
  assert.ok(look(1800), 'the dawn wave holds until the clock passes 2400')
  assert.equal(look(2600), null)
  actor.position.y = 53
  assert.equal(look(200), null)
  actor.position = { x: 4, y: 71, z: 0.5 }
  assert.ok(look(2600), 'a surface archer still in melee reach is directly above the exit')
  actor.entityType = 'minecraft:creeper'
  assert.ok(look(2600))
  actor.alive = false
  assert.equal(look(200), null)
})

test('past the dawn hold a creeper or an archer within 10 m keeps the lid shut, a zombie does not, and walls count', () => {
  const { exitThreat } = require('../src/travel/night-stop')
  const lid = { x: 0, y: 70, z: 0 }
  // Live 2026-12-30 20:23:36 JST (clock ~3300): left with a skeleton 7.2 m away and a creeper round the pit, dead at 20:24:30.
  const open = (x, y, z) => ({ known: true, boundingBox: x === 0 && z === 0 && y <= 70 ? 'block' : 'empty' })
  const at = (entityType, x) => [{ entityType, position: { x, y: 71, z: 0.5 } }]
  assert.ok(exitThreat(lid, at('minecraft:skeleton', 7.7), open, 3300, 1))
  assert.ok(exitThreat(lid, at('minecraft:creeper', 9.5), open, 3300, 2))
  assert.equal(exitThreat(lid, at('minecraft:zombie', 7.7), open, 3300, 3), null)
  assert.equal(exitThreat(lid, at('minecraft:skeleton', 12), open, 3300, 4), null)
  const walled = (x, y, z) => ({ known: true, boundingBox: x === 0 && z === 0 && y <= 70 || x === 3 ? 'block' : 'empty' })
  assert.equal(exitThreat(lid, at('minecraft:skeleton', 6.5), walled, 3300, 6), null, 'a wall between them lets the Bot out')
})

test('combat interrupting the cover transfer retries the newly observed slot without digging a second pit', async () => {
  const { coverItem } = require('../src/travel/night-stop')
  const item = { slot: 26, name: 'minecraft:cobblestone', count: 60 }
  const bag = { known: true, items: [item] }
  const slots = []
  const options = { inventory: () => bag, cancelled: () => false, sleep: async () => {},
    equip: async slot => {
      slots.push(slot)
      if (slot === 26) { item.slot = 19; throw Error('combat') }
      item.slot = 4
    } }
  assert.equal((await coverItem(options)).slot, 4)
  assert.deepEqual(slots, [26, 19])
  item.slot = 27
  assert.equal(await coverItem({ ...options, cancelled: () => true }), null)
  bag.uncertain = true
  assert.equal(await coverItem(options), null)
  assert.equal(slots.length, 2)
})

test('the lid goes against a received wall exactly once and needs both the block and consumption', async () => {
  for (const issue of ['ok', 'missing', 'noConsumption', 'noBlock', 'cancelled']) {
    const item = { slot: 2, name: 'minecraft:dirt', count: 5 }, cover = { x: 4, y: 60, z: 5 }
    let sent = 0, closed = false
    const getBlock = (x, y, z) => {
      if (x === 4 && z === 5) return closed && y === 60
        ? { known: true, name: item.name, boundingBox: 'block' } : { known: true, name: 'minecraft:air', boundingBox: 'empty' }
      return { known: issue !== 'missing' && x === 3, name: 'minecraft:stone', boundingBox: 'block' }
    }
    const result = await require('../src/travel/night-stop').closePit({
      plan: { cover }, item, getBlock, inventory: () => ({ known: true, items: [item] }), cancelled: () => issue === 'cancelled',
      interactions: { previewPlaceAgainst: () => ({ ready: true }), placeAgainst: async req => {
        sent++
        assert.deepEqual(req.clicked, { x: 3, y: 60, z: 5 })
        assert.equal(req.face, 5)
        closed = issue !== 'noBlock'
        if (issue !== 'noConsumption') item.count--
      } }
    })
    assert.equal(sent, ['cancelled', 'missing'].includes(issue) ? 0 : 1)
    assert.equal(result.ok, issue === 'ok', issue)
  }
})

test('day phase comes only from a received server clock; unknown is not day', () => {
  assert.deepEqual(dayPhase({ time: null, source: 'unknown' }), { known: false, dayTime: null, shelter: false, resume: false })
  assert.equal(dayPhase({ time: 6000, source: 'guess' }).known, false, 'a clock not received from the server does not count')
  assert.equal(dayPhase({ time: 6000, source: 'server_sync_world_clocks' }).shelter, false)
  assert.equal(dayPhase({ time: 11499, source: 'server_set_time' }).shelter, false)
  assert.equal(dayPhase({ time: 11500, source: 'server_set_time' }).shelter, true, 'dusk stops the trip before mobs spawn')
  assert.equal(dayPhase({ time: 18000, source: 'server_set_time' }).shelter, true)
  assert.equal(dayPhase({ time: 24000 * 3 + 100, source: 'server_set_time' }).resume, true, 'the clock wraps to sunrise')
  assert.equal(dayPhase({ time: 24000 * 3 + 100, source: 'server_set_time' }).shelter, false)
  assert.equal(dayPhase({ time: 11200, source: 'server_set_time' }).resume, false, 'between resume and shelter neither fires')
})

// Flat stone world: grass top at y=63, stone below, unreceived above y=80.
function world (patch = {}) {
  return (x, y, z) => {
    const k = `${x},${y},${z}`
    if (k in patch) return patch[k]
    if (y > 80) return { known: false }
    if (y >= 64) return { known: true, name: 'minecraft:air', boundingBox: 'empty' }
    if (y === 63) return { known: true, name: 'minecraft:grass_block', boundingBox: 'block' }
    return { known: true, name: 'minecraft:stone', boundingBox: 'block' }
  }
}
const feet = { x: 5.4, y: 64, z: 7.6 }

test('the full player footprint must fit over a one-block pit before the floor is dug', () => {
  for (const offset of [0.19, 0.81]) {
    assert.equal(planPit(world(), { ...feet, x: 5 + offset }).ready, false)
    assert.equal(planPit(world(), { ...feet, z: -8 + offset }).ready, false)
  }
})

test('a pit is three received solid cells under the feet with solid walls and floor; the cover goes in the top cell', () => {
  const p = planPit(world(), feet)
  assert.equal(p.ready, true, p.reason)
  assert.deepEqual(p.dig.map(c => c.y), [63, 62, 61])
  assert.deepEqual(p.cover, { x: 5, y: 63, z: 7 })
  assert.equal(p.stand.y, 61)
})

test('unreceived, cave-opened, liquid or falling cells refuse the pit', () => {
  assert.equal(planPit(world({ '5,62,7': { known: false } }), feet).reason, 'UNRECEIVED')
  assert.equal(planPit(world({ '6,61,7': { known: true, name: 'minecraft:air', boundingBox: 'empty' } }), feet).reason, 'OPEN_WALL')
  assert.equal(planPit(world({ '4,62,7': { known: true, name: 'minecraft:water', boundingBox: 'empty' } }), feet).reason, 'OPEN_WALL')
  assert.equal(planPit(world({ '5,62,7': { known: true, name: 'minecraft:sand', boundingBox: 'block' } }), feet).reason, 'NOT_DIGGABLE')
  assert.equal(planPit(world({ '5,60,7': { known: true, name: 'minecraft:lava', boundingBox: 'empty' } }), feet).reason, 'NO_FLOOR')
  assert.equal(planPit(world(), null).reason, 'POSITION_UNKNOWN')
})

test('a hold from the between-legs hook pauses the trip without a leg or a failure', async () => {
  let clock = 12000, legs = 0
  const state = { phase: 'spawned', health: 20, position: { x: 0, y: 65.62, z: 0 } }
  const lt = createLongTravel({
    getState: () => state,
    chunkTravel: { start: async () => { legs++ }, status: () => ({ busy: false, phase: 'arrived', serverConfirmed: true }) },
    beforeLeg: async () => dayPhase({ time: clock, source: 'server_sync_world_clocks' }).shelter ? { hold: true, phase: 'night', message: '夜', waitMs: 5 } : { hold: false },
    log: () => {}, save: async () => {}, pollMs: 5, damagePauseMs: 5
  })
  lt.start({ destination: { x: 500, z: 0 } })
  await new Promise(r => setTimeout(r, 80))
  assert.equal(legs, 0, 'no leg starts at night')
  assert.equal(lt.status().phase, 'night')
  assert.equal(lt.status().failures, 0)
  clock = 24100
  const until = Date.now() + 2000
  while (Date.now() < until && legs === 0) await new Promise(r => setTimeout(r, 5))
  assert.ok(legs > 0, 'the trip continues in the morning')
  await lt.cancel?.()
})

test('the runtime wires the night stop and food between legs to the received clock only', () => {
  const source = require('./helpers/runtime-source').runtimeSource()
  assert.match(source, /beforeLeg: async \(\{ signal \} = \{\}\) => travelBeforeLeg\(signal\)/)
  const hook = source.slice(source.indexOf('  async function travelBeforeLeg (signal) {'), source.indexOf('  function ensureLongTravel () {'))
  assert.match(hook, /NS\.dayPhase\(travelClock\(\)\)/)
  assert.match(hook, /if \(!phase\.known\) return \{ hold: true/)
  assert.match(hook, /prepGather\(\{ logs: 0, maxMs: 90000, signal \}\)/)
  const clock = source.slice(source.indexOf('  function travelClock () {'), source.indexOf('  async function travelNightPit'))
  assert.match(clock, /server_sync_world_clocks/)
  assert.doesNotMatch(clock, /Date\.now|command/, 'the clock is never guessed or set by command')
  assert.doesNotMatch(source.slice(source.indexOf('  async function travelNightPit'), source.indexOf('  function ensureLongTravel () {')), /command_request|\/time|\/tp/)
})

// The long trip's look between two legs over a flat dirt field (grass at y 70, the feet in y 71). Mining reaches 6 m, as
// the server's does; `time` is the received overworld clock.
function between ({ feet = { x: 0.5, y: 71, z: 0.5 }, time = 13000, shared = {}, patch = {} } = {}) {
  const changed = new Map(Object.entries(patch))
  const getBlock = (x, y, z) => { const name = changed.get(`${x},${y},${z}`) ?? (y > 70 ? 'air' : y === 70 ? 'grass_block' : 'dirt'); return { known: true, name: 'minecraft:' + name, boundingBox: /^(?:air|short_grass|tall_grass|leaf_litter)$/.test(name) ? 'empty' : 'block' } }
  const f = { feet: { ...feet }, mined: [], placed: [], lines: [], bag: [{ slot: 1, name: 'minecraft:dirt', count: 8 }] }
  const items = () => f.bag.filter(item => item.count > 0)
  f.shared = { worldClocks: { 0: { name: 'minecraft:overworld', source: 'server_sync_world_clocks', time } }, ...shared }
  f.trip = createLongTravelRuntime({
    require: name => name.startsWith('node:') ? require(name) : require(path.resolve(__dirname, '..', 'src', name)),
    __dirname: path.resolve(__dirname, '..', 'src'),
    host: { world: { getBlock }, shared: f.shared, log: line => f.lines.push(line) },
    raw: () => ({ phase: 'test', dimension: 'overworld' }),
    armor: { snapshot: () => ({ worn: [] }), preview: () => null },
    working: () => ({ position: { x: f.feet.x, y: f.feet.y + 1.62, z: f.feet.z }, inventory: { known: true, items: items() }, heldItem: null, health: 20 }),
    operations: {
      mining: { start ([cell]) {
        if (Math.hypot(cell.x + 0.5 - f.feet.x, cell.y + 0.5 - f.feet.y, cell.z + 0.5 - f.feet.z) > 6) throw new Error('ブロックが遠すぎます。')
        changed.set(`${cell.x},${cell.y},${cell.z}`, 'air'); f.mined.push({ x: cell.x, y: cell.y, z: cell.z })
        if (cell.x === Math.floor(f.feet.x) && cell.z === Math.floor(f.feet.z) && cell.y === Math.round(f.feet.y) - 1) f.feet.y = cell.y
      } },
      interactions: require('./helpers/pit-interactions')(getBlock, f.bag, changed, f.placed),
      inventory: { equip: async () => ({ phase: 'completed', slot: 0 }) }
    }
  })
  f.look = () => f.trip.travelBeforeLeg(new AbortController().signal)
  return f
}

// Live 2026-12-24 17:15:20 JST: the trip home to the starter's bed, 35 m off, stopped for its own night pit.
test('after dusk the trip home to the bed digs no night pit while its mark lasts; without it, the pit is dug', async () => {
  const f = between({ shared: { travelNightHome: { until: Date.now() + 60000 } } })
  const out = await f.look()
  assert.notEqual(out.phase, 'night', JSON.stringify(out))
  assert.deepEqual(f.mined, [])
  assert.equal(f.shared.travelNight.cover, null)
  f.shared.travelNightHome.until = Date.now() - 1
  const pit = await f.look()
  assert.equal(pit.phase, 'night')
  assert.deepEqual(f.mined, [70, 69, 68].map(y => ({ x: 0, y, z: 0 })))
  assert.deepEqual(f.shared.travelNight.cover, { x: 0, y: 70, z: 0 })
  assert.equal(homeward({ travelNightHome: { until: 2000 } }, 1000), true)
  assert.equal(homeward({ travelNightHome: { until: 500 } }, 1000), false)
  assert.equal(homeward(null, 1000), false)
})

test('a pit the Bot is no longer in is forgotten: no lid out of reach is mined in the morning, no hold in the open at night', async () => {
  const lid = { x: 40, y: 70, z: 40 }
  const morning = between({ time: 24100, shared: { travelNight: { cover: { ...lid }, reason: 'night', pitTried: 0 } } })
  const out = await morning.look()
  assert.notEqual(out.phase, 'morning', JSON.stringify(out))
  assert.deepEqual(morning.mined, [])
  assert.equal(morning.shared.travelNight.cover, null)
  assert.ok(morning.lines.includes('長距離移動: 夜の穴 (40, 70, 40) の外にいるため、その穴の記録を片付けます'), morning.lines.join('\n'))
  const night = between({ shared: { travelNight: { cover: { ...lid }, reason: 'night', pitTried: 0 } } })
  assert.equal((await night.look()).phase, 'night')
  assert.deepEqual(night.shared.travelNight.cover, { x: 0, y: 70, z: 0 }, 'a new pit where the Bot stands')
  assert.equal(inPit(lid, { x: 40.5, y: 68, z: 40.5 }), true)
  assert.equal(inPit(lid, { x: 40.5, y: 71, z: 40.5 }), false, 'on top of the lid')
  assert.equal(inPit(lid, { x: 41.5, y: 68, z: 40.5 }), false)
  assert.equal(inPit(lid, null), false)
})

test('in its own pit the trip waits for the morning, then opens the lid within reach', async () => {
  const f = between({ feet: { x: 0.5, y: 68, z: 0.5 }, time: 18000, shared: { travelNight: { cover: { x: 0, y: 70, z: 0 }, reason: 'night', pitTried: 0 } } })
  assert.equal((await f.look()).phase, 'night')
  f.shared.worldClocks[0].time = 24100
  const out = await f.look()
  assert.notEqual(out.phase, 'morning', JSON.stringify(out))
  assert.deepEqual(f.mined, [{ x: 0, y: 70, z: 0 }])
  assert.equal(f.shared.travelNight.cover, null)
})

// Live 2026-12-24 17:15 (231, 116, 94) under leaf litter and 17:39:58 (243, 108, 147): every dig of the pit's first cell
// was refused for sight, and the night was spent standing in the open. Before (main 15961f3): the first dig ran into it.
test('a plant or leaf litter at the feet is taken first; with one in the head cell the own column takes no pit', async () => {
  for (const plant of ['short_grass', 'leaf_litter']) {
    const f = between({ patch: { '0,71,0': plant } })
    const out = await f.trip.travelNightPit(new AbortController().signal)
    assert.equal(out.ok, true, JSON.stringify(out))
    assert.deepEqual(f.mined, [71, 70, 69, 68].map(y => ({ x: 0, y, z: 0 })), plant)
    assert.deepEqual(f.placed, [{ x: 0, y: 70, z: 0 }])
  }
  const f = between({ patch: { '0,71,0': 'tall_grass', '0,72,0': 'tall_grass' } })
  const out = await f.trip.travelNightPit(new AbortController().signal)
  assert.deepEqual(out, { ok: false, reason: 'HEAD_BLOCKED' })
  assert.deepEqual(f.mined, [])
})


// Live 2026-12-24 18:51:08 JST: a trip of the starter jobs dug its own night pit 7 m from the house bed, and the night
// passed in it. The player mode answers through `shared.travelNightYield` (modes/dragon-night.js `nightYield`).
test('at dusk the trip asks first whether the night is taken in the house bed: then it ends with no pit', async () => {
  const line = '夕方になったため、移動をやめて本拠点のベッドへ戻ります（ベッドまで 7m）'
  let asked = 0
  const f = between({ shared: { travelNightYield: () => { asked++; return line } } })
  assert.deepEqual(await f.look(), { stop: true, code: 'LONG_TRAVEL_NIGHT_HOME', message: line })
  assert.equal(asked, 1)
  assert.deepEqual(f.mined, [])
  assert.equal(f.shared.travelNight.cover, null)
  f.shared.travelNightYield = () => null
  assert.equal((await f.look()).phase, 'night', 'no answer: the pit is dug, as before')
  assert.deepEqual(f.mined, [70, 69, 68].map(y => ({ x: 0, y, z: 0 })))
  f.shared.travelNightYield = () => { asked++; return line }
  assert.equal((await f.look()).phase, 'night', 'under its lid the trip waits for the morning')
  assert.equal(asked, 1, 'and does not ask again')
  const home = between({ shared: { travelNightHome: { until: Date.now() + 60000 }, travelNightYield: () => { asked++; return line } } })
  assert.notEqual((await home.look()).stop, true, 'the walk home itself goes on')
  assert.equal(asked, 1)
  const broken = between({ shared: { travelNightYield: () => { throw Error('gone') } } })
  assert.equal((await broken.look()).phase, 'night', 'a failing answer digs the pit, as before')
  const day = between({ time: 6000, shared: { travelNightYield: () => { asked++; return line } } })
  assert.notEqual((await day.look()).stop, true)
  assert.equal(asked, 1, 'by day nothing is asked')
})

test('a stop from the between-legs hook ends the trip where it stands: stopped with its code, no leg and no failure', async () => {
  let legs = 0
  const lines = [], state = { phase: 'spawned', health: 20, position: { x: 0, y: 65.62, z: 0 } }
  const lt = createLongTravel({
    getState: () => state,
    chunkTravel: { start: async () => { legs++ }, status: () => ({ busy: false, phase: 'arrived', serverConfirmed: true }) },
    beforeLeg: async () => ({ stop: true, code: 'LONG_TRAVEL_NIGHT_HOME', message: '夕方になったため、移動をやめて本拠点のベッドへ戻ります（ベッドまで 7m）' }),
    log: line => lines.push(line), save: async () => {}, pollMs: 5, damagePauseMs: 5
  })
  lt.start({ destination: { x: 500, z: 0 } })
  const until = Date.now() + 2000
  while (Date.now() < until && lt.status().busy) await new Promise(r => setTimeout(r, 5))
  const s = lt.status()
  assert.equal(s.busy, false)
  assert.equal(s.phase, 'stopped')
  assert.equal(s.reason, 'LONG_TRAVEL_NIGHT_HOME')
  assert.equal(legs, 0)
  assert.equal(s.failures, 0)
  assert.ok(lines.some(line => line.startsWith('長距離移動: 停止: 夕方になったため、移動をやめて本拠点のベッドへ戻ります（ベッドまで 7m）')), lines.join('\n'))
})
