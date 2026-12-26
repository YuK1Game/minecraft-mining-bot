'use strict'
// A food source the hunt cannot walk to is walked to once, then left alone
// (src/modes/dragon-food-reach.js, the food step in dragon-early-food.js).
// Live 2026-11-18 21:37-21:48 JST: seven minutes at one spot showing
// 「狩りで得た肉を確認して調理します。」 with nothing logged, then five search
// trips in 16 s, each cancelled after 0.5 s because a food source was "in view".
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { foodReach, MISSES, REST_MS } = require('../src/modes/dragon-food-reach')
const { provisionFood } = require('../src/modes/dragon-early-food')

const COW = { runtimeId: '1463', name: 'minecraft:cow', kind: 'prey', position: { x: 12.5, y: 48, z: -20.5 } }
const NO_RELAY = '既知の安全な陸上中継を作れないため、別の食料源を待ちます。'
const miss = (target = COW) => ({ ok: true, target, steps: 0, hits: 0, foodGained: 0, reason: NO_RELAY })

// The food step with no food, 40 m from the house. The hunt sees `target` and answers `hunt()`.
function scene ({ target = COW, hunt = () => miss(target) } = {}) {
  let clock = 1000000
  const f = { trips: [], logs: [], hunts: 0, untils: [], tick: ms => { clock += ms } }
  f.ctx = {
    shared: { playerHouse: { origin: { x: 0, y: 64, z: 0 }, done: true } }, memory: {}, now: () => clock, log: line => f.logs.push(line), cancelled: () => false, signal: new AbortController().signal,
    runtime: { inventory: () => ({ known: true, items: [{ name: 'minecraft:stone_sword', count: 1, slot: 0 }] }), raw: () => ({ dimension: 'overworld' }), combatOwns: () => false },
    getFeet: () => ({ x: 40.5, y: 64, z: 0.5 }), getBlock: () => ({ known: false }),
    operations: { foraging: { preview: () => ({ ready: true, kind: 'prey', target, distance: 38 }), stop () {}, execute: async () => { f.hunts++; return hunt() } }, quarry: { travelStatus: () => ({ busy: false }) }, perception: { entities: () => [] } },
    travelTo: async (input, options) => { f.trips.push(input.destination); if (options.until) f.untils.push(options.until()) }
  }
  f.steps = async count => { let last = null; for (let i = 0; i < count; i++) { last = await provisionFood(f.ctx, 32); f.tick(2000) } return last }
  return f
}

test('the dashboard reports no food after a miss or a hit until an item is received', async () => {
  const f = scene()
  assert.match((await f.steps(1)).reason, /食料源/)
  const struck = scene({ hunt: () => ({ ...miss(), hits: 1 }) })
  assert.match((await struck.steps(1)).reason, /回収/)
  const unknown = scene({ hunt: () => ({ ...miss(), foodGained: 2 }) })
  assert.doesNotMatch((await unknown.steps(1)).reason, /受け取/)
  const picked = scene({ hunt: () => ({ ...miss(), foodGained: 2, serverConfirmed: true }) })
  assert.match((await picked.steps(1)).reason, /受け取/)
})

test('misses are counted per source; a hunt that walked or hit is not a miss; the rest ends', () => {
  let clock = 0
  const shared = {}, now = () => clock
  const reach = () => foodReach(shared, { now })
  assert.equal(reach().note(miss()), null)
  assert.equal(reach().given(COW.runtimeId), false)
  assert.equal(reach().note({ ...miss(), steps: 2 }), null, 'it walked: the count starts again')
  assert.equal(reach().note(miss()), null)
  assert.ok(reach().note(miss()), `given up at ${MISSES} misses in a row`)
  assert.equal(reach().given(COW.runtimeId), true)
  assert.equal(reach().given('7'), false, 'another source is untouched')
  assert.deepEqual(reach().trip(COW, { x: 40.5, y: 64, z: 0.5 }), { x: 12, z: -21 })
  assert.equal(reach().trip(COW, { x: 13, y: 64, z: -20 }), null, 'already beside it')
  reach().walked(COW.runtimeId)
  assert.equal(reach().given(COW.runtimeId), false, 'tried again from the new place')
  reach().note(miss()); reach().note(miss())
  assert.equal(reach().trip(COW, { x: 40.5, y: 64, z: 0.5 }), null, 'walked to once only')
  assert.equal(reach().given(COW.runtimeId), true)
  clock += REST_MS
  assert.equal(reach().given(COW.runtimeId), false, 'looked at again after the rest')
})

test('a source the hunt cannot walk to: two hunts, one trip beside it, two more hunts, then the search goes elsewhere', async () => {
  const f = scene()
  await f.steps(2)
  assert.equal(f.hunts, 2)
  assert.deepEqual(f.trips, [])
  assert.equal(f.logs.filter(line => /食料源 cow へ歩いて近づけません（既知の安全な陸上中継/.test(line)).length, 1, f.logs.join('\n'))
  const beside = await f.steps(1)
  assert.deepEqual(f.trips, [{ x: 12, z: -21 }], 'the long trip to the source')
  assert.equal(beside.reason, '食料源のそばから狩りをやり直します。')
  await f.steps(2)
  assert.equal(f.hunts, 4, 'hunted again from there')
  await f.steps(3)
  assert.equal(f.hunts, 4, 'no more hunts at this source')
  assert.equal(f.trips.length, 4, 'three search trips, none to the source again')
  assert.ok(f.trips.slice(1).every(at => at.x !== 12 || at.z !== -21), JSON.stringify(f.trips))
  assert.deepEqual(f.untils, [false, false, false, false], 'a distant missed source ends neither its own approach nor a new search')
})

test('retrying prey hands off to the local hunt at the search area without an exact waypoint receipt', async () => {
  const f = scene()
  await f.steps(2)
  f.ctx.travelTo = async ({ destination }, { until }) => {
    assert.equal(until(), false)
    f.ctx.getFeet = () => null
    assert.equal(until(), false)
    f.ctx.getFeet = () => ({ x: destination.x - 3, y: 64, z: destination.z + 1 })
    f.ctx.operations.quarry.travelStatus = () => ({ busy: true, phase: 'night' })
    assert.equal(until(), false)
    f.ctx.operations.quarry.travelStatus = () => ({ busy: true, phase: 'moving' })
    assert.equal(until(), true)
    return { phase: 'cancelled', ended: 'found' }
  }
  const out = await f.steps(1)
  assert.equal(out.done, false)
  assert.equal(f.hunts, 2, 'the trip itself makes no hit or pickup')
  await f.steps(1)
  assert.equal(f.hunts, 3)
})

test('a hunt that gains food or lands a hit keeps hunting, with no trip', async () => {
  let n = 0
  const f = scene({ hunt: () => ++n % 2 ? miss() : { ...miss(), hits: 1 } })
  await f.steps(12)
  assert.equal(f.hunts, 12)
  assert.deepEqual(f.trips, [])
})

// Live 2026-11-19 02:15-02:27 JST: a pig in a one-deep ditch under vines; every hunt walked, none hit.
test('hunts that walk without a hit give the source up after three in a row, without a trip', async () => {
  const { CHASES } = require('../src/modes/dragon-food-reach')
  let clock = 0
  const shared = {}, now = () => clock, reach = () => foodReach(shared, { now }), chase = { ...miss(), steps: 5 }
  for (let i = 1; i < CHASES; i++) assert.equal(reach().note(chase), null)
  assert.equal(reach().note({ ...chase, hits: 1 }), null, 'a hit starts the count again')
  for (let i = 1; i < CHASES; i++) assert.equal(reach().note(chase), null)
  assert.equal(reach().note(chase)?.chased, true)
  assert.equal(reach().given(COW.runtimeId), true)
  assert.equal(reach().trip(COW, { x: 40.5, y: 64, z: 0.5 }), null, 'no trip: the bot is beside it')
  clock += REST_MS
  assert.equal(reach().given(COW.runtimeId), false)

  const f = scene({ hunt: () => ({ ...miss(), steps: 4 }) })
  await f.steps(CHASES + 2)
  assert.equal(f.hunts, CHASES, 'not hunted again after the give-up')
  assert.ok(f.logs.some(line => line.includes('歩いても当てられない')))
})

test('a source that already missed once does not cancel a search trip when its short foraging cooldown expires', async () => {
  let cooldown = false
  const f = scene({ hunt: () => { cooldown = true; return miss(COW) } })
  f.ctx.operations.foraging.preview = () => cooldown
    ? { ready: false, code: 'NO_KNOWN_FOOD_SOURCE' }
    : { ready: true, kind: 'prey', target: COW, distance: 38 }
  f.ctx.travelTo = async (input, options) => {
    f.trips.push(input.destination)
    // Simulate foraging's 15 s cooldown expiring mid-trip.
    cooldown = false
    if (options.until) f.untils.push(options.until())
  }
  await f.steps(2)
  assert.equal(f.hunts, 1)
  assert.equal(f.trips.length, 1)
  assert.deepEqual(f.untils, [false], 'a previously missed source must not abort an ongoing search trip')
})

test('a chase that ends nearer its source each time is progress, not a miss', () => {
  const { foodReach, CHASES } = require('../src/modes/dragon-food-reach')
  const shared = {}, reach = foodReach(shared, { now: () => 1000 })
  const hunt = { target: { runtimeId: 7, position: { x: 0, y: 64, z: 0 } }, steps: 8, hits: 0, foodGained: 0 }
  for (let i = 0; i < CHASES + 2; i++) assert.equal(reach.note(hunt, { x: 30 - 4 * i, y: 64, z: 0 }), null)
  assert.equal(reach.given(7), false)
  let gave = null
  for (let i = 0; i <= CHASES && !gave; i++) gave = reach.note(hunt, { x: 10, y: 64, z: 0 })
  assert.equal(gave?.chased, true)
})

// Live 2026-12-01 18:51-20:06 JST: 102 of 154 hunts that gained nothing were at animals 16 m and more away, each
// refused where the Bot stood and tried again from there.
test('a source beyond the hunt\'s own walk is walked up to first, once a minute; a walk that brings the Bot no nearer is a miss', () => {
  const { HUNT_M, APPROACH_MS } = require('../src/modes/dragon-food-reach')
  let at = 1e6
  const shared = {}, reach = () => foodReach(shared, { now: () => at })
  const far = { runtimeId: '31', name: 'minecraft:sheep', position: { x: 30, y: 70, z: 0 } }, feet = { x: 0, y: 64, z: 0 }
  assert.equal(reach().far({ ...far, position: { x: HUNT_M - 1, y: 64, z: 0 } }, feet), false, 'within the hunt\'s own walk')
  assert.equal(reach().far(far, feet), true)
  assert.equal(reach().approached(far, feet, { x: 21, y: 66, z: 0 }), null, 'nearer: not a miss')
  assert.equal(reach().far(far, { x: 21, y: 66, z: 0 }), false, 'hunted from here, not walked to again at once')
  at += APPROACH_MS
  assert.equal(reach().far(far, { x: 15, y: 66, z: 0 }), true, 'the animal walked off: up to it again')
  assert.equal(reach().approached(far, feet, { x: 1, y: 64, z: 0 }), null, 'one walk that got nowhere')
  at += APPROACH_MS
  assert.ok(reach().approached(far, feet, feet), `given up at ${MISSES}`)
  assert.equal(reach().given(far.runtimeId), true)
  at += REST_MS
  assert.equal(reach().given(far.runtimeId), false, 'tried again after the rest')
})

test('a chased source that missed with steps > 0 does not cancel a search trip, and far sources beyond 32 m wait until nearer', async () => {
  let cooldown = false
  let previewTarget = COW
  let previewDistance = 20
  const f = scene({ hunt: () => { cooldown = true; return { ...miss(COW), steps: 2, reason: '接地した新しいサーバー補正を確認できないため食料移動を停止します。' } } })
  f.ctx.operations.foraging.preview = (opts = {}) => {
    if (cooldown) return { ready: false, code: 'NO_KNOWN_FOOD_SOURCE' }
    if (opts.excludeRuntimeIds?.includes(String(previewTarget.runtimeId))) return { ready: false, code: 'NO_KNOWN_FOOD_SOURCE' }
    return { ready: true, kind: 'prey', target: previewTarget, distance: previewDistance }
  }
  f.ctx.travelTo = async (input, options) => {
    f.trips.push(input.destination)
    cooldown = false
    f.untils.push(options.until())
    previewTarget = { ...COW, runtimeId: '9999' }
    previewDistance = 60
    f.untils.push(options.until())
    previewDistance = 24
    f.untils.push(options.until())
  }
  await f.steps(2)
  assert.equal(f.hunts, 1)
  assert.equal(f.trips.length, 1)
  assert.deepEqual(f.untils, [false, false, true])
})

test('a provision trip does not climb for an apple when cooked food is carried, and still allows emergency food', async () => {
  for (const [health, meals, skip] of [[20, 9, true], [9, 9, false], [20, 0, false]]) {
    const f = scene()
    f.ctx.shared.expeditionStarterOnly = true
    const apple = { runtimeId: '7401', kind: 'item', name: 'minecraft:apple', position: { x: 40, y: 70, z: 0 } }
    const meat = { runtimeId: '7402', kind: 'item', name: 'minecraft:mutton', position: { x: 41, y: 64, z: 1 } }
    f.ctx.operations.perception.entities = () => [apple, meat]
    f.ctx.runtime.raw = () => ({ dimension: 'overworld', health })
    f.ctx.runtime.inventory = () => ({ known: true, items: [{ slot: 0, name: 'minecraft:bread', count: meals }] })
    const excluded = []
    f.ctx.operations.foraging.preview = opts => {
      const ids = opts.excludeRuntimeIds ?? []
      excluded.push(ids)
      return { ready: true, kind: 'drop', target: ids.includes(apple.runtimeId) ? meat : apple, distance: 2 }
    }
    f.ctx.operations.foraging.execute = async opts => {
      excluded.push(opts.excludeRuntimeIds ?? [])
      return { ok: true, serverConfirmed: true, foodGained: 1 }
    }
    await f.steps(1)
    assert.ok(excluded.length >= 2)
    for (const ids of excluded) {
      assert.equal(ids.includes(apple.runtimeId), skip)
      assert.equal(ids.includes(meat.runtimeId), false)
    }
  }
})

test('when the nearest source is already given up with no trip left, another live neighbour is hunted instead of departing', async () => {
  const PIG = { runtimeId: '2001', name: 'minecraft:pig', kind: 'prey', position: { x: 42.5, y: 64, z: 0.5 } }
  const SHEEP = { runtimeId: '2002', name: 'minecraft:sheep', kind: 'prey', position: { x: 44.5, y: 64, z: 0.5 } }
  const executed = []
  const f = scene({ target: PIG })
  f.ctx.operations.foraging.preview = (opts = {}) => {
    const excluded = new Set((opts.excludeRuntimeIds ?? []).map(String))
    const pick = [PIG, SHEEP].find(t => !excluded.has(String(t.runtimeId)))
    return pick ? { ready: true, kind: 'prey', target: pick, distance: 4 } : { ready: false, code: 'NO_KNOWN_FOOD_SOURCE' }
  }
  f.ctx.operations.foraging.execute = async opts => {
    f.hunts++
    executed.push(opts)
    const excluded = new Set((opts?.excludeRuntimeIds ?? []).map(String))
    const target = excluded.has(PIG.runtimeId) ? SHEEP : PIG
    return target === SHEEP ? { ok: true, target: SHEEP, steps: 1, hits: 1, foodGained: 1 } : { ...miss(PIG), steps: 3 }
  }
  await f.steps(4)
  assert.equal(f.trips.length, 0, 'did not depart on a search trip while a neighbour remained')
  assert.equal(f.hunts, 4)
  assert.ok(executed[3].excludeRuntimeIds.includes(PIG.runtimeId))
  assert.equal(executed[3].maxSteps, 8)
  assert.equal(executed[3].maxHits, 8)
})

// Live 2026-12-24 04:25-14:13 JST, the new world's base on a mountain at (220,117,120): 76 hunts gained nothing and not
// one animal was struck. 70 of them were at animals 2 to 30 blocks above or below the Bot, 41 ended without a step
// (「既知の安全な陸上中継を作れない」 59 times), e.g. 11:26:49 chicken#8702 0.1 m off and fifteen blocks above the Bot,
// which stood in a hole (足元 214.5,82.0,113.5). The source within the hunt's own 10 m was never walked up to.
test('a source above or below the Bot is walked up to first however near; one at its height within the hunt\'s walk is not', () => {
  const { CLIMB_M, APPROACH_MS } = require('../src/modes/dragon-food-reach')
  let at = 1e6
  const shared = {}, reach = () => foodReach(shared, { now: () => at })
  const feet = { x: 214.5, y: 82, z: 113.5 }
  const chicken = { runtimeId: '8702', name: 'minecraft:chicken', position: { x: 214.6, y: 97, z: 113.5 } }
  assert.equal(reach().far(chicken, feet), true, 'fifteen blocks above, 0.1 m across')
  assert.equal(reach().climb(chicken, feet), true)
  assert.equal(reach().far({ ...chicken, position: { x: 218.5, y: 83, z: 113.5 } }, feet), false, 'one block up: the hunt\'s own walk')
  assert.equal(reach().far({ ...chicken, position: { x: 218.5, y: 82 - CLIMB_M, z: 113.5 } }, feet), true, `${CLIMB_M} blocks down`)
  assert.equal(reach().far({ ...chicken, position: { x: 218.5, y: undefined, z: 113.5 } }, feet), false, 'no height received: as before')
  // The height counts in the walk's progress: up the hole and two blocks aside is nearer, though no nearer across.
  assert.equal(reach().approached(chicken, feet, { x: 216.5, y: 96, z: 113.5 }), null)
  assert.equal(reach().given(chicken.runtimeId), false)
  at += APPROACH_MS
  assert.equal(reach().approached(chicken, feet, feet), null, 'one walk that got nowhere')
  at += APPROACH_MS
  assert.ok(reach().approached(chicken, feet, { x: 214.5, y: 83, z: 113.5 }), `one block up is no progress: given up at ${MISSES}`)
})

test('in a shaft five blocks under a chicken: the hops cannot climb out, the dig-and-stack road brings the Bot up beside it, and the hunt goes on from there', async () => {
  const { createDigWorld } = require('./helpers/dig-world')
  // Grass at y 70 (feet in y 71), dirt to 67, stone under it. A shaft at (5, 66..70, 5) with the Bot at its bottom.
  const legend = { a: 'air', g: 'grass_block', d: 'dirt', s: 'stone' }
  const rows = {}
  for (let y = 60; y <= 76; y++) {
    rows[y] = []
    for (let z = 0; z < 16; z++) {
      let row = ''
      for (let x = 0; x < 16; x++) row += x === 5 && z === 5 && y >= 66 && y <= 70 ? 'a' : y > 70 ? 'a' : y === 70 ? 'g' : y >= 67 ? 'd' : 's'
      rows[y].push(row)
    }
  }
  const w = createDigWorld({ x0: 0, z0: 0, feet: { x: 5.5, y: 66, z: 5.5 }, legend, rows }, {
    outside: () => null,
    items: [{ slot: 0, name: 'minecraft:stone_pickaxe', count: 1, durabilityKnown: true, durabilityRemaining: 120 }, { slot: 1, name: 'minecraft:dirt', count: 16 }, { slot: 2, name: 'minecraft:stone_sword', count: 1 }]
  })
  const CHICKEN = { runtimeId: '8702', name: 'minecraft:chicken', kind: 'prey', position: { x: 9.5, y: 71, z: 5.5 } }
  let clock = 1e6
  const hunts = []
  const ctx = {
    ...w.ctx, now: () => clock, signal: new AbortController().signal, memory: { early: {} },
    shared: { playerHouse: null },
    runtime: { ...w.ctx.runtime, combatOwns: () => false },
    operations: { ...w.ctx.operations,
      foraging: { preview: () => ({ ready: true, kind: 'prey', target: CHICKEN, distance: 6 }), stop () {}, execute: async () => { hunts.push(w.cell()); return { ok: true, target: CHICKEN, steps: 2, hits: 1, foodGained: 1 } } },
      quarry: { travelStatus: () => ({ busy: false }) } },
    travelTo: async () => { throw new Error('no long trip here') }
  }
  const first = await provisionFood(ctx, 32)
  assert.equal(first.reason, '食料源へ近づいてから狩ります。', JSON.stringify(first))
  const at = w.cell()
  assert.ok(Math.abs(at.y - 71) <= 1 && Math.max(Math.abs(at.x - 9), Math.abs(at.z - 5)) <= 2, `beside the chicken on its level: ${JSON.stringify(at)} ${w.lines.slice(-6).join(' / ')}`)
  assert.ok(w.lines.some(line => /食料源 chicken#8702 へ歩いて近づきます（6m・高低5\.0）/.test(line)), w.lines.join('\n'))
  assert.ok(w.lines.some(line => /食料源 chicken と高さが違うため、掘る・積む道で同じ高さへ移りました/.test(line)), w.lines.join('\n'))
  assert.deepEqual(hunts, [], 'the walk is this look\'s work')
  clock += 2000
  await provisionFood(ctx, 32)
  assert.equal(hunts.length, 1, 'the hunt from beside it')
})

test('the dig-and-stack road is tried only for a source near enough across and up or down, and not when the hops already brought the Bot to its level', async () => {
  const { approachSource, BUILD_M } = require('../src/modes/hunt-approach')
  const scene = feet => {
    const built = []
    const ctx = { cancelled: () => false, getFeet: () => ({ ...feet }), shared: {}, hands: { approach: async () => false } }
    return { ctx, built, build: async (cell, { done }) => { built.push({ cell, beside: done({ x: cell.x + 2, y: cell.y, z: cell.z }), inside: done({ x: cell.x + 3, y: cell.y, z: cell.z }) }); return { ok: true } } }
  }
  const climb = feet => Math.abs(97 - feet.y) >= 2
  const near = scene({ x: 214.5, y: 82, z: 113.5 })
  assert.deepEqual(await approachSource(near.ctx, { x: 214.6, y: 97, z: 113.5 }, { climb, build: near.build }), { built: true, ok: true, code: null })
  assert.deepEqual(near.built, [{ cell: { x: 214, y: 97, z: 113 }, beside: true, inside: false }], 'to a cell within two of it, on its level')
  const wide = scene({ x: 214.5, y: 82, z: 113.5 })
  assert.deepEqual(await approachSource(wide.ctx, { x: 214.5 + BUILD_M + 2, y: 97, z: 113.5 }, { climb, build: wide.build }), { built: false })
  assert.deepEqual(wide.built, [], 'farther across: left to the hops and the next look')
  const level = scene({ x: 214.5, y: 96, z: 113.5 })
  assert.deepEqual(await approachSource(level.ctx, { x: 214.6, y: 97, z: 113.5 }, { climb, build: level.build }), { built: false })
})
