'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { explore, inView } = require('../src/modes/dragon-supply-gather')
const { roam, MISSES, ROAM_M } = require('../src/modes/supply-roam')

// Solid rock everywhere except the Bot's own cell: no place to walk to in any heading.
function tunnel ({ dimension = 'overworld' } = {}) {
  const trips = [], lines = [], approaches = []
  const memory = { early: {} }
  const ctx = {
    memory, shared: {}, log: line => lines.push(line), cancelled: () => false,
    runtime: { raw: () => ({ dimension }) },
    getFeet: () => ({ x: -4839.5, y: 47, z: -4986.5 }),
    getBlock: (x, y, z) => ({ known: true, name: x === -4840 && z === -4987 && (y === 47 || y === 48) ? 'minecraft:air' : 'minecraft:stone', boundingBox: 'block' }),
    hands: { approach: async target => { approaches.push(target); return false } },
    travelTo: async (input, options) => { trips.push({ input, until: options.until() }); return true }
  }
  return { ctx, trips, lines, approaches, memory }
}

test('a search with nowhere to walk leaves by the long trip after a full turn of headings', async () => {
  const h = tunnel()
  for (let i = 0; i < MISSES - 1; i++) await explore(h.ctx, 'log')
  assert.equal(h.trips.length, 0)
  await explore(h.ctx, 'log')
  assert.equal(h.trips.length, 1)
  const to = h.trips[0].input.destination
  assert.equal(Math.abs(to.x - -4840) + Math.abs(to.z - -4987), ROAM_M)
  assert.equal(h.trips[0].until, false)
  assert.equal(h.lines.filter(line => /log を探して歩ける場所がまわりにないため、長距離移動で場所を変えます/.test(line)).length, 1)
  // The count starts again, and the line is not repeated within a minute.
  for (let i = 0; i < MISSES; i++) await explore(h.ctx, 'log')
  assert.equal(h.trips.length, 2)
  assert.equal(h.lines.length, 1)
  assert.notDeepEqual(h.trips[1].input.destination, to)
})

test('a step that walked starts the count again; outside the overworld no trip is asked for', async () => {
  const h = tunnel()
  for (let i = 0; i < MISSES - 1; i++) await explore(h.ctx, 'log')
  h.ctx.getBlock = (x, y, z) => ({ known: true, name: y <= 46 ? 'minecraft:stone' : 'minecraft:air', boundingBox: y <= 46 ? 'block' : 'empty' })
  h.ctx.hands.approach = async () => true
  await explore(h.ctx, 'log')
  assert.equal(h.memory.early.supplySearch['log:miss'], 0)
  assert.equal(h.trips.length, 0)
  const nether = tunnel({ dimension: 'nether' })
  for (let i = 0; i < MISSES * 2; i++) await explore(nether.ctx, 'soul_sand')
  assert.equal(nether.trips.length, 0)
})

test('walking in an area without logs eventually searches further and expands from the same centre', async () => {
  const h = tunnel()
  h.ctx.getBlock = (x, y, z) => ({ known: true, name: y <= 46 ? 'minecraft:stone' : 'minecraft:air', boundingBox: y <= 46 ? 'block' : 'empty' })
  h.memory.early.supplySearch = { 'log:roam': 73 }
  let feet = h.ctx.getFeet()
  h.ctx.getFeet = () => feet
  h.ctx.hands.approach = async target => { feet = { x: target.x + 0.5, y: target.y, z: target.z + 0.5 }; return true }
  for (let i = 0; i < 7; i++) await explore(h.ctx, 'log')
  assert.equal(h.trips.length, 0)
  const centre = { x: Math.floor(feet.x), z: Math.floor(feet.z) }
  await explore(h.ctx, 'log')
  for (let i = 0; i < 4 * 8; i++) await explore(h.ctx, 'log')
  const destinations = h.trips.map(trip => trip.input.destination)
  assert.deepEqual(destinations, [
    { x: centre.x + ROAM_M, z: centre.z }, { x: centre.x, z: centre.z + ROAM_M },
    { x: centre.x - ROAM_M, z: centre.z }, { x: centre.x, z: centre.z - ROAM_M },
    { x: centre.x + 2 * ROAM_M, z: centre.z }
  ])
})

test('an End feather search widens after local walks, yields to a live chicken and stays near the home for dusk', async () => {
  const h = tunnel()
  const home = { x: -4840, y: 46, z: -4987 }
  h.ctx.shared.expeditionStarterOnly = true
  h.ctx.shared.playerHouse = { origin: home }
  h.memory.stage = 'stronghold'
  h.memory.stronghold = {}
  h.ctx.getBlock = (x, y, z) => ({ known: true, name: y < 47 ? 'minecraft:stone' : 'minecraft:air', boundingBox: y < 47 ? 'block' : 'empty' })
  h.ctx.hands.approach = async () => true
  h.memory.early.supplySearch = { 'feather:shortWalks': 7 }
  const birds = [], destinations = []
  h.ctx.operations = { perception: { entities: () => birds } }
  h.ctx.travelTo = async ({ destination }, { until }) => {
    destinations.push(destination)
    assert.equal(until(), false)
    const bird = { runtimeId: '7', alive: true, positionKnown: true, entityType: 'minecraft:chicken',
      position: { x: home.x + 8, y: home.y + 1, z: home.z - 5 }, baby: true }
    birds.push(bird)
    assert.equal(until(), false)
    bird.baby = false
    assert.equal(until(), true)
    birds.pop()
  }
  for (let i = 0; i < 14; i++) {
    h.memory.early.supplySearch['feather:shortWalks'] = 7
    await explore(h.ctx, 'feather')
  }
  assert.equal(destinations.length, 14)
  assert.ok(new Set(destinations.map(d => d.x + ',' + d.z)).size >= 8)
  assert.ok(destinations.every(d => Math.hypot(d.x - home.x, d.z - home.z) <= 170))
  h.memory.stronghold.departed = true
  h.memory.early.supplySearch['feather:shortWalks'] = 7
  await explore(h.ctx, 'feather')
  assert.equal(destinations.length, 14)
})

test('flock search releases an area a few steps from the centre without another exact arrival attempt', async () => {
  const h = tunnel()
  const home = { x: 0, z: 0 }, step = {}
  let feet = { x: 0.5, y: 47, z: 0.5 }, calls = 0
  h.ctx.getFeet = () => feet
  h.ctx.travelTo = async ({ destination }, { until }) => {
    calls++
    assert.equal(until(), false)
    feet = { x: destination.x - 4.5, y: 46, z: destination.z - 1.5 }
    assert.equal(until(), true)
    feet = { x: destination.x + 7.5, y: 46, z: destination.z + 10.5 }
    assert.equal(until(), true, 'a near bank in the survey area also ends the search trip')
    feet = { x: destination.x + 22.5, y: 46, z: destination.z + 0.5 }
    assert.equal(until(), false)
    feet = { x: destination.x + 7.5, y: 46, z: destination.z + 10.5 }
    return { phase: 'stopped' }
  }
  const walk = () => roam(h.ctx, 'feather', step, feet, () => false, { afterWalks: true, flockHome: home })
  assert.ok(await walk())
  assert.equal(calls, 1)
  step['feather:roam'] = 0
  await walk()
  assert.equal(calls, 1, 'a reload close to the search centre does not send the same trip again')
  assert.equal(step['feather:roam'], 1)
  assert.equal(step['feather:roamTarget'], undefined)
})

test('an early long-trip arrival is followed by a short walk into the selected area', async () => {
  const h = tunnel()
  let feet = h.ctx.getFeet()
  h.ctx.getFeet = () => feet
  h.ctx.travelTo = async ({ destination }) => {
    feet = { x: destination.x - 19.5, y: feet.y, z: destination.z + 0.5 }
    return { phase: 'arrived', ended: 'finished' }
  }
  for (let i = 0; i < MISSES; i++) await explore(h.ctx, 'log')

  const search = h.memory.early.supplySearch
  assert.deepEqual(search['log:roamTarget'], { x: -4840 + ROAM_M, z: -4987 })
  // The regular next heading follows the Z axis instead of returning to the selected area.
  search.log = 7
  h.ctx.getBlock = (x, y, z) => ({ known: true, name: y <= 46 ? 'minecraft:stone' : 'minecraft:air', boundingBox: y <= 46 ? 'block' : 'empty' })
  h.ctx.hands.approach = async ({ x, y, z }) => { feet = { x: x + 0.5, y, z: z + 0.5 }; return true }
  await explore(h.ctx, 'log')
  assert.equal(feet.x, search['log:roamTarget'].x - 7.5)
  assert.equal(feet.z, search['log:roamTarget'].z + 0.5)
  await explore(h.ctx, 'log')
  assert.equal(search['log:roamTarget'], undefined)
})

test('long wood search uses a received tree beyond local reach and preserves the fallback search', async () => {
  const h = tunnel()
  const getBlock = h.ctx.getBlock
  const target = { x: -4819, z: -4967 }
  h.ctx.getBlock = (x, y, z) => {
    if (x === -4825 && y === 47 && z === -4987) return { known: true, name: 'minecraft:oak_log', protected: true }
    if (x === -4824 && y === 47 && z === -4987) return { known: false, name: 'minecraft:oak_log' }
    if (x === target.x && y === 46 && z === target.z) return { known: true, name: 'minecraft:oak_log' }
    return getBlock(x, y, z)
  }
  h.ctx.travelTo = async input => {
    h.trips.push(input.destination)
    return { phase: 'blocked' }
  }
  for (let i = 0; i < MISSES; i++) await explore(h.ctx, 'log')
  assert.deepEqual(h.trips, [target])
  assert.match(h.lines[0], /受信済みの原木へ向かいます/)

  for (let i = 0; i < MISSES; i++) await explore(h.ctx, 'log')
  assert.deepEqual(h.trips, [target, { x: -4840 + ROAM_M, z: -4987 }])
})

test('protected logs at home do not cancel travel as though wood had been found', async () => {
  const h = tunnel()
  h.ctx.shared.playerHouse = { origin: { x: -4840, y: 46, z: -4987 } }
  const getBlock = h.ctx.getBlock
  h.ctx.getBlock = (x, y, z) => {
    if (x === -4837 && y === 47 && z === -4984) return { known: true, name: 'minecraft:oak_log' }
    if (x === -4842 && y === 47 && z === -4987) return { known: true, name: 'minecraft:oak_log', protectionSource: 'build' }
    return getBlock(x, y, z)
  }

  assert.deepEqual(inView(h.ctx, 'log'), [])
  for (let i = 0; i < MISSES; i++) await explore(h.ctx, 'log')
  assert.equal(h.trips.length, 1)
  assert.equal(h.trips[0].until, false)
})

test('a flint search passes over a buried cave and targets gravel it can uncover beneath shallow dry soil', async () => {
  const h = tunnel()
  h.ctx.getFeet = () => ({ x: 0.5, y: 64, z: 0.5 })
  h.memory.early.supplySearch = { 'flint:shortWalks': 7 }
  h.ctx.getBlock = (x, y, z) => {
    let name = y < 64 ? 'stone' : 'air'
    if (x === 23 && z === 0 && y === 56) name = 'gravel'
    if (x === 22 && z === 0 && (y === 56 || y === 57)) name = 'air'
    if ((x === 26 || x === 32) && z === 0) {
      if (y === 62) name = 'gravel'
      if (y === 63) name = 'grass_block'
    }
    if (x === 26 && z === 1 && y === 62) name = 'water'
    return { known: true, name: 'minecraft:' + name, boundingBox: name === 'air' ? 'empty' : 'block', extra: [] }
  }
  await explore(h.ctx, 'flint')
  assert.deepEqual(h.trips.map(q => q.input.destination), [{ x: 32, z: 0 }])
  assert.equal(h.trips[0].until, false)
})

test('a stone cliff at departure does not hide a new collectible surface on a long trip', async () => {
  const h = tunnel()
  let check
  h.ctx.travelTo = async (input, options) => { check = options.until }
  for (let i = 0; i < MISSES; i++) await explore(h.ctx, 'cobblestone')
  assert.equal(check(), false)
  h.ctx.getFeet = () => ({ x: 20.5, y: 65, z: 0.5 })
  let protectedRock = true
  h.ctx.getBlock = (x, y, z) => y < 65 ? { known: true, name: 'minecraft:dirt', boundingBox: 'block' }
    : x === 21 && y === 65 && z === 0 ? { known: true, name: 'minecraft:stone', boundingBox: 'block', protected: protectedRock }
      : { known: true, name: 'minecraft:air', boundingBox: 'empty' }
  assert.equal(check(), false)
  protectedRock = false
  assert.equal(check(), true)
})

test('a material already in view when the trip starts does not end that trip before it goes', async () => {
  const h = tunnel()
  // Rock round the Bot's own cell: its faces are open stone in view, yet nowhere to walk (the mine entrance's cliff,
  // live 2026-12-07 10:33-10:35 JST, eight trips cancelled 「探していたものが見つかったため」 at 0 legs).
  assert.ok(inView(h.ctx, 'cobblestone').length > 0, 'stone in view')
  for (let i = 0; i < MISSES; i++) await explore(h.ctx, 'cobblestone')
  assert.equal(h.trips.length, 1)
  assert.equal(h.trips[0].until, false, 'the stone seen before the trip does not end it')
})

function bankDeparture ({ unconfirmed = false, phase = 'blocked' } = {}) {
  const { expeditionTrip } = require('../src/modes/dragon-trip')
  const { departPlayer } = require('../src/modes/player-departure')
  const { dryStart } = require('../src/modes/travel-dry-start')
  const h = tunnel(), { ctx } = h
  const feet = ctx.getFeet(), here = { x: Math.floor(feet.x), z: Math.floor(feet.z) }
  const requests = [], starts = []
  let wet = true, time = 1e9
  ctx.now = () => time
  const landing = { scope: () => ctx, confirmedDry: () => !wet }
  ctx.travelTo = async (input, { aborted, until }) => {
    requests.push(input.destination)
    return expeditionTrip({
      destination: input.destination, cancelled: aborted, until, status: () => ({ busy: false, phase: starts.length ? phase : 'idle' }),
      start: () => departPlayer({
        input, aborted, landing, canPack: () => false, leave: async () => {},
        dry: () => dryStart({ needed: () => wet, exit: async () => ({ ok: false, reason: unconfirmed ? 'DRY_POSITION_UNCONFIRMED' : 'NO_LEDGE' }) }),
        waterNeeded: () => wet && !unconfirmed, travel: async () => { starts.push(input.destination) }
      })
    })
  }
  const look = async () => { for (let i = 0; i < MISSES; i++) await explore(ctx, 'log') }
  return { ctx, feet, here, requests, starts, look, settle: () => { wet = false }, advance: ms => { time += ms } }
}

test('a tree not departed for is still considered on land without erasing older failures', async () => {
  const { cellRest, REST_MS } = require('../src/modes/supply-cell-rest')
  const h = bankDeparture(), { ctx, here } = h
  const tree = { x: here.x + 24, z: here.z + 17 }, column = { ...tree, y: 0 }
  const base = ctx.getBlock
  ctx.getBlock = (x, y, z) => x === tree.x && z === tree.z && y === h.feet.y
    ? { known: true, name: 'minecraft:oak_log' } : base(x, y, z)
  const rest = cellRest(ctx.shared, 'overworld:wood-approach', { now: ctx.now, getBlock: ctx.getBlock })
  rest.miss(column, 0, 0)
  h.advance(REST_MS + 1)
  assert.equal(rest.resting(column), false)
  await h.look()
  assert.deepEqual(h.requests, [tree])
  assert.deepEqual(h.starts, [])
  assert.equal(rest.resting(column), false)
  h.settle()
  await h.look()
  assert.deepEqual(h.starts, [tree])
  assert.equal(rest.resting(column), true, 'the route actually ran and was blocked')
  h.advance(REST_MS + 1)
  assert.equal(rest.resting(column), true, 'the earlier failure still counts')
})

test('eight refused bank exits do not expand the wood search or claim a reached point', async () => {
  const h = bankDeparture(), step = {}
  const search = () => roam(h.ctx, 'log', step, h.feet, () => false, { afterWalks: true, now: h.ctx.now })
  for (let i = 0; i < 8; i++) await search()
  assert.equal(h.requests.length, 8)
  assert.deepEqual(h.starts, [])
  assert.equal(step['log:roamTarget'], undefined)
  h.settle()
  await search()
  await search()
  assert.deepEqual(h.starts, [{ x: h.here.x + ROAM_M, z: h.here.z }, { x: h.here.x, z: h.here.z + ROAM_M }])
})

test('a bank refusal by the home tree search does not immediately try a second departure', async () => {
  const h = bankDeparture(), { ctx, here } = h
  ctx.shared.playerHouse = { origin: { x: here.x - 99, y: h.feet.y, z: here.z - 99 } }
  await h.look()
  assert.deepEqual(h.requests, [{ x: here.x - 96, z: here.z - 96 }])
  assert.deepEqual(h.starts, [])
  assert.equal(ctx.memory.early.supplySearch['log:roamTarget'], undefined)
  h.settle()
  await h.look()
  assert.deepEqual(h.starts, [{ x: here.x + ROAM_M, z: here.z }], 'home cooldown still applies')
})

test('other failures still change heading, and other supplies keep their own search policy', async () => {
  for (const [resource, code] of [['log', 'HOUSE_EXIT_FAILED'], ['flint', 'WATER_EXIT_FAILED']]) {
    const h = bankDeparture(), step = {}
    h.ctx.travelTo = async ({ destination }) => {
      h.requests.push(destination)
      throw Object.assign(new Error('unavailable'), { code })
    }
    for (let i = 0; i < 2; i++) await roam(h.ctx, resource, step, h.feet, () => false, { afterWalks: true })
    assert.deepEqual(h.requests, [{ x: h.here.x + ROAM_M, z: h.here.z }, { x: h.here.x, z: h.here.z + ROAM_M }])
  }
})

test('an unconfirmed bank does not turn a refused search into a short walk or goal progress', async () => {
  const h = bankDeparture({ unconfirmed: true }), { ctx } = h
  ctx.memory.early.supplySearch = { 'log:shortWalks': 7 }
  ctx.getBlock = (x, y, z) => y < h.feet.y
    ? { known: true, name: 'minecraft:stone', boundingBox: 'block' }
    : { known: true, name: 'minecraft:air', boundingBox: 'empty' }
  let steps = 0
  ctx.hands.approach = async () => { steps++; return true }
  ctx.goal = { reached: () => { steps++ } }
  await explore(ctx, 'log')
  assert.equal(h.requests.length, 1)
  assert.deepEqual(h.starts, [])
  assert.equal(steps, 0)
})

test('a failed exit cannot rewind a superseding search', async () => {
  const h = bankDeparture(), step = {}, next = { x: 40, z: 12 }
  h.ctx.travelTo = async () => {
    step['log:roamOrigin'] = next
    step['log:roam'] = 1
    throw Object.assign(new Error('wet'), { code: 'WATER_EXIT_FAILED' })
  }
  await roam(h.ctx, 'log', step, h.feet, () => false, { afterWalks: true })
  assert.equal(step['log:roamOrigin'], next)
  assert.equal(step['log:roam'], 1)
})

test('landing rechecks a newly protected tree, and a real trip does not extend the next tree rest', async () => {
  const { cellRest, REST_MS } = require('../src/modes/supply-cell-rest')
  const h = bankDeparture(), { ctx, here } = h
  const first = { x: here.x + 21, z: here.z + 9 }, next = { x: here.x + 28, z: first.z }
  const base = ctx.getBlock, travel = ctx.travelTo
  let protectedNow = false
  ctx.getBlock = (x, y, z) => y === h.feet.y && z === first.z && (x === first.x || x === next.x)
    ? { known: true, name: 'minecraft:oak_log', protected: x === first.x && protectedNow } : base(x, y, z)
  await h.look()
  assert.deepEqual(h.requests, [first])
  protectedNow = true
  h.settle()
  ctx.travelTo = async (...args) => {
    const result = await travel(...args)
    h.advance(REST_MS - 1)
    return result
  }
  await h.look()
  assert.deepEqual(h.starts, [next])
  const rest = cellRest(ctx.shared, 'overworld:wood-approach', { now: ctx.now, getBlock: ctx.getBlock })
  assert.equal(rest.resting({ ...next, y: 0 }), true)
  h.advance(1)
  assert.equal(rest.resting({ ...next, y: 0 }), false, 'measured from selection, not return')
})

test('a tree selected before reconnect does not sample the next world or change its memory', async () => {
  const { lifeKey } = require('../src/common/life-key')
  const h = bankDeparture({ phase: 'arrived' }), { ctx, here } = h
  const state = { connectionId: 'first', dimension: 'overworld' }
  const scope = () => lifeKey({}, () => state)
  const owner = scope(), base = ctx.getBlock, travel = ctx.travelTo
  const reads = new Set()
  ctx.cancelled = () => scope() !== owner
  ctx.getBlock = (x, y, z) => {
    if (Math.abs(y) <= 1) reads.add(state.connectionId)
    return x === here.x + 24 && z === here.z + 17 && y === h.feet.y
      ? { known: true, name: 'minecraft:oak_log' } : base(x, y, z)
  }
  h.settle()
  const next = {}
  ctx.travelTo = (input, options) => {
    const pending = travel(input, options)
    state.connectionId = 'second'
    ctx.shared.cellFailures = next
    return pending
  }
  await h.look()
  assert.deepEqual(h.starts, [])
  assert.deepEqual([...reads], ['first'])
  assert.deepEqual(next, {})
})

test('a real wood trip that finishes still hands its verified destination to the short walk', async () => {
  const h = bankDeparture({ phase: 'arrived' }), { ctx, here } = h
  const tree = { x: here.x + 24, z: here.z + 17 }
  const base = ctx.getBlock
  ctx.getBlock = (x, y, z) => x === tree.x && z === tree.z && y === h.feet.y
    ? { known: true, name: 'minecraft:oak_log' } : base(x, y, z)
  h.settle()
  await h.look()
  assert.deepEqual(h.starts, [tree])
  assert.deepEqual(ctx.memory.early.supplySearch['log:roamTarget'], tree)
})

for (const [scenario, home, changes, local] of [
  ['an invalidated branch is skipped before going home', true, true, false],
  ['a near tree without a local route planner is skipped before going home', true, false, false],
  ['a near tree without a local route planner is skipped before a heading', false, false, false],
  ['a local route was tried before going home', true, false, true]
]) {
  test('a wet refusal rests only a tree actually tried: ' + scenario, async () => {
    const { cellRest } = require('../src/modes/supply-cell-rest')
    const h = bankDeparture(), { ctx, here, feet } = h
    const tree = { x: here.x + (changes ? 24 : 16), y: feet.y, z: here.z }
    const origin = { x: here.x - 100, y: feet.y, z: here.z }
    if (home) ctx.shared.playerHouse = { origin }
    const base = ctx.getBlock
    let branch = false, inspected = false
    ctx.getBlock = (x, y, z) => {
      if (x === tree.x && z === tree.z) {
        if (y === tree.y) {
          inspected = true
          // The scan yields between columns; the trunk below can change before the final check.
          if (changes) setImmediate(() => { branch = true })
          return { known: true, name: 'minecraft:oak_log' }
        }
        if (branch && y < tree.y && y >= tree.y - 4) return { known: true, name: 'minecraft:air' }
      }
      return base(x, y, z)
    }
    let attempted = false
    if (local) {
      ctx.hands.feet = () => { attempted = true; return feet }
      ctx.hands.block = (x, y, z) => {
        const block = ctx.getBlock(x, y, z)
        return block.name === 'minecraft:stone' ? { ...block, name: 'minecraft:bedrock' } : block
      }
    }
    const rest = cellRest(ctx.shared, 'overworld:wood-approach', { now: ctx.now, getBlock: ctx.getBlock })
    await h.look()
    assert.equal(inspected, true)
    assert.equal(branch, changes)
    assert.deepEqual(h.requests, [home ? { x: origin.x + 3, z: origin.z + 3 } : { x: here.x + ROAM_M, z: here.z }])
    assert.deepEqual(h.starts, [])
    assert.equal(attempted, local)
    assert.equal(rest.resting({ ...tree, y: 0 }), local)
  })
}
