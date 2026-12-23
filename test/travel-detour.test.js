'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createTravelDetour, standpoints } = require('../src/travel/travel-detour')
const { createLongTravel } = require('../src/travel/long-travel')

const air = { known: true, name: 'minecraft:air', boundingBox: 'empty' }
const block = name => ({ known: true, name: 'minecraft:' + name, boundingBox: 'block' })

test('a side tunnel ending at the sky-lit bottom of the pit must not send the player back down it', async () => {
  const feet = { x: 3.5, y: 85, z: 0.5 }
  const getBlock = (x, y, z) => z === 0 && x >= 0 && x <= 3 && y >= 85 && (x === 0 || y < 88) ? air
    : y < 94 ? block('stone') : air
  let attempts = 0
  const detour = createTravelDetour({ getFeet: () => ({ ...feet }), getBlock, covered: () => true,
    climb: () => assert.fail('the shortcut leads back to the bottom'),
    build: async (target, { limits }) => {
      attempts++
      assert.equal(target.y, 94)
      assert.equal(limits.sideSteps, true)
      assert.equal(limits.allowShaft, false)
      Object.assign(feet, target)
    } })
  assert.equal((await detour({ x: 100, z: 0 })).ok, true)
  assert.equal(attempts, 1)
})

test('a deep open night pit can route up to a higher bank without a pillar position command', async () => {
  let feet = { x: 0.5, y: 85, z: 0.5 }
  const getBlock = (x, y, z) => y < (x || z ? 94 : 85) ? block('stone') : air
  let route
  const detour = createTravelDetour({ getFeet: () => feet, getBlock, build: async (target, { done, limits }) => {
    route = require('../src/movement/build-route').planBuildRoute({ getBlock, start: { x: 0, y: 85, z: 0 }, target, done, ...limits, blocks: 100 })
    if (route.ok) feet = route.steps.at(-1).to
    return route
  } })
  const r = await detour({ x: -39, z: -73 })
  assert.ok(r.ok, JSON.stringify(r))
  assert.ok(feet.y >= 93)
  assert.equal(route.steps.some(s => ['stack', 'shaft'].includes(s.kind)), false)
})
// The door step of 2026-11-19 07:05 JST: two cobblestones at y=76, four blocks of air to the south,
// ground at the same height from six cells south, lower ground under the gap.
const step = (x, y, z) => y === 76 && z === 0 && (x === 0 || x === 1) ? block('cobblestone') : y === 76 && z >= 6 ? block('grass_block') : y <= 71 ? block('stone') : air

function setup ({ getBlock = step, covered = false, build = null, climb = null } = {}) {
  const state = { feet: { x: 1.5, y: 77, z: 0.5 }, covered, clock: 0, logs: [], builds: [], climbs: 0 }
  const detour = createTravelDetour({
    getFeet: () => state.feet, getBlock, covered: () => state.covered, now: () => state.clock, log: text => state.logs.push(text),
    climb: climb ?? (async () => { state.climbs++; state.covered = false; state.feet = { ...state.feet, y: state.feet.y + 40 } }),
    build: build ?? (async (target, { done }) => { state.builds.push(target); assert.equal(done(target), true); state.feet = { x: target.x + 0.5, y: target.y, z: target.z + 0.5 }; return { ok: true } })
  })
  return { state, detour }
}

test('standpoints are received cells to stand on toward the destination, same height first', () => {
  const spots = standpoints(step, { x: 1.5, y: 77, z: 0.5 }, { x: 1, z: 200 })
  assert.ok(spots.length > 0)
  assert.deepEqual({ y: spots[0].y, x: spots[0].x }, { y: 77, x: 1 })
  assert.ok(spots[0].z >= 6 && spots[0].z <= 12)
  const unknown = standpoints(() => ({ known: false }), { x: 1.5, y: 77, z: 0.5 }, { x: 1, z: 200 })
  assert.deepEqual(unknown, [], 'unreceived cells are no standpoint')
})

test('no walk on: the build route goes to a standpoint toward the destination', async () => {
  const { state, detour } = setup()
  const went = await detour({ x: 1, z: 200 })
  assert.deepEqual(went, { ok: true, code: 'DETOUR_BUILT' })
  assert.equal(state.builds.length, 1)
  assert.match(state.logs[0], /掘る・積む道で/)
})

test('under natural ground the way up comes first', async () => {
  const { state, detour } = setup({ covered: true })
  assert.deepEqual(await detour({ x: 1, z: 200 }), { ok: true, code: 'DETOUR_CLIMBED' })
  assert.equal(state.climbs, 1)
  assert.equal(state.builds.length, 0)
})

// Live 2026-12-09 18:31 JST: beside the house under the hill (y 77), the gate at y 72; the climb stacked 49 cells up.
test('under ground with the destination lower, the dig-and-stack way runs instead of the climb', async () => {
  const { state, detour } = setup({ covered: true })
  assert.deepEqual(await detour({ x: 1, y: 72, z: 200 }), { ok: true, code: 'DETOUR_BUILT' })
  assert.equal(state.climbs, 0)
  assert.equal(state.builds.length, 1)
  assert.match(state.logs[0], /目的地（y=72）の方が低いため/)
  const higher = setup({ covered: true })
  assert.deepEqual(await higher.detour({ x: 1, y: 74, z: 200 }), { ok: true, code: 'DETOUR_CLIMBED' }, 'less than 4 above it still climbs')
})

test('a detour that did not move the feet rests on that cell for a minute, and three standpoints are the most', async () => {
  let asked = 0
  const { state, detour } = setup({ build: async () => { asked++; return { ok: false, code: 'NO_BUILD_ROUTE' } } })
  assert.deepEqual(await detour({ x: 1, z: 200 }), { ok: false, code: 'NO_BUILD_ROUTE' })
  assert.equal(asked, 3)
  assert.equal((await detour({ x: 1, z: 200 })).code, 'DETOUR_RESTING')
  assert.equal(asked, 3)
  state.clock = 61000
  await detour({ x: 1, z: 200 })
  assert.equal(asked, 6)
})

test('the long trip asks for the detour when neither a point nor a chunk leg moved it, and the pass then counts as moved', async () => {
  const state = { phase: 'spawned', health: 20, position: { x: 0.5, y: 65.62, z: 0.5 } }
  const logs = []
  let detours = 0
  const travel = createLongTravel({
    getState: () => state, log: text => logs.push(text), save: async () => {}, pollMs: 1, stopWhenBlocked: true, maxFailuresInRow: 2,
    chunkTravel: { start: async () => {}, status: () => ({ busy: false, phase: 'failed', error: { code: 'CHUNK_TRAVEL_NO_ROUTE' } }), cancel: async () => {} },
    findPoint: async () => null, walkTo: async () => ({ ok: false }),
    detour: async destination => { detours++; state.position = { ...state.position, x: state.position.x + 12 }; return { ok: true, code: 'DETOUR_BUILT' } }
  })
  travel.start({ destination: { x: 60, z: 0 } })
  const until = Date.now() + 5000
  while (travel.status().busy && Date.now() < until) await new Promise(resolve => setTimeout(resolve, 2))
  assert.equal(travel.status().phase, 'arrived')
  assert.ok(detours >= 3)
  assert.equal(logs.some(text => /どの方向にも進めません/.test(text)), false)
})

// Live 2026-11-19 14:53-15:03 JST: on a dry dirt cell with water in the columns west and north (isInWater true), the
// dig-and-stack route was planned about 60 times; every step ended with ASCENT_POSITION_UNCONFIRMED or a refused step-down.
test('in water the detour leaves the water first and digs or stacks nothing from there', async () => {
  const state = { feet: { x: 1.5, y: 77, z: 0.5 }, wet: true, logs: [], builds: 0, clock: 0 }
  const make = dry => createTravelDetour({ getFeet: () => state.feet, getBlock: step, wet: () => state.wet, dry, now: () => state.clock, log: text => state.logs.push(text), build: async () => { state.builds++; return { ok: true } } })
  const out = await make(async () => { state.wet = false; return { ok: true } })({ x: 1, z: 200 })
  assert.deepEqual(out, { ok: true, code: 'DETOUR_DRIED' })
  assert.equal(state.builds, 0)
  state.wet = true
  const stuck = await make(async () => ({ ok: false, reason: 'NO_LEDGE' }))({ x: 1, z: 200 })
  assert.deepEqual(stuck, { ok: false, code: 'DETOUR_WET:NO_LEDGE' })
  assert.equal(state.builds, 0)
})

// Live 2026-12-09 08:39-08:51 JST: out of the same pond 39 times, the walk led back into it every time, and the
// dig-and-stack way never ran. The second exit of the same water goes on to dig or stack from the dry cell.
test('out of the same water a second time the detour digs or stacks from the dry cell', async () => {
  const state = { feet: { x: 1.5, y: 77, z: 0.5 }, wet: true, logs: [], builds: [], clock: 0 }
  const detour = createTravelDetour({
    getFeet: () => state.feet, getBlock: step, wet: () => state.wet, now: () => state.clock, log: text => state.logs.push(text),
    dry: async () => { state.wet = false; state.feet = { x: 1.5, y: 77, z: 1.5 }; return { ok: true } },
    build: async target => { state.builds.push(target); state.feet = { x: target.x + 0.5, y: target.y, z: target.z + 0.5 }; return { ok: true } }
  })
  assert.deepEqual(await detour({ x: 1, z: 200 }), { ok: true, code: 'DETOUR_DRIED' })
  assert.equal(state.builds.length, 0)
  // The walk went back into the same water.
  Object.assign(state, { wet: true, feet: { x: 1.5, y: 77, z: 0.5 }, clock: 20000 })
  assert.deepEqual(await detour({ x: 1, z: 200 }), { ok: true, code: 'DETOUR_BUILT' })
  assert.equal(state.builds.length, 1)
  assert.ok(state.logs.some(text => /同じ水から 2 回上がりました/.test(text)))
  // Long after, the same water counts afresh.
  Object.assign(state, { wet: true, feet: { x: 1.5, y: 77, z: 0.5 }, clock: 20000 + 6 * 60000 })
  assert.deepEqual(await detour({ x: 1, z: 200 }), { ok: true, code: 'DETOUR_DRIED' })
})

test('standpoints climb steep mountain slopes up to 12 blocks higher when destination.y is above feet', () => {
  const slope = (x, y, z) => {
    const rise = z <= 0 ? 0 : Math.min(20, z)
    const top = 81 + rise
    return y < top ? block('stone') : y === top ? block('grass_block') : air
  }
  const spots = standpoints(slope, { x: 0.5, y: 82, z: 0.5 }, { x: 0, y: 101, z: 80 })
  assert.ok(spots.length > 0, 'finds uphill standpoints on a 1:1 slope')
  assert.ok(spots[0].y > 88, `prefers high uphill ledge straight ahead, got y=${spots[0].y}`)
  assert.ok(Math.abs(spots[0].x) <= 2, `stays on heading instead of veering sideways, got x=${spots[0].x}`)
})

// Live 2026-12-07 12:13-12:25 JST: the climb took a floating island 27 over the slope for cover and stacked a dirt
// pillar onto it; on the island every standpoint lay on the island and the detour walked it to and fro.
test('on a floating ledge the detour first goes down the own pillar (planned by the real build route)', async () => {
  const { planBuildRoute } = require('../src/movement/build-route')
  const { underCover } = require('../src/modes/player-surface')
  const { aloft } = require('../src/travel/travel-detour')
  const world = (x, y, z) => {
    if (y <= 0) return block('stone')
    if (y === 25 && x >= 0 && x <= 10 && z >= 0 && z <= 10) return block('grass_block')
    if (x === 11 && z === 5 && y >= 1 && y <= 24) return block('dirt')
    return air
  }
  assert.equal(underCover(world, { x: 3.5, y: 1, z: 3.5 }), false, 'an island 23 over the head is not a roof to climb through')
  assert.equal(aloft(world, { x: 5.5, y: 26, z: 5.5 }), true)
  assert.equal(aloft(world, { x: 5.5, y: 1, z: 5.5 }), false)
  let planned = null
  const { state, detour } = setup({
    getBlock: world,
    build: async (target, { done, limits }) => {
      state.builds.push(target)
      planned = planBuildRoute({ getBlock: world, start: { x: 5, y: 26, z: 5 }, target, done, allowDrop: true, ...limits })
      if (planned.ok) { const end = planned.steps.at(-1).to; state.feet = { x: end.x + 0.5, y: end.y, z: end.z + 0.5 } }
      return planned
    }
  })
  state.feet = { x: 5.5, y: 26, z: 5.5 }
  const went = await detour({ x: 200, z: 200 })
  assert.equal(planned?.ok, true, JSON.stringify({ code: planned?.code, logs: state.logs }))
  assert.ok(planned.shaft >= 10, 'down the own pillar: ' + JSON.stringify({ shaft: planned.shaft, logs: state.logs, targets: state.builds }))
  assert.deepEqual(went, { ok: true, code: 'DETOUR_DESCENDED' })
  assert.ok(state.feet.y <= 2, JSON.stringify(state.feet))
})

// Live 2026-12-09 22:55 JST: out of the pond, the trip home walked back into it; a walk that led into water now tells
// the caller (mode-runtime sets shared.waterTroubleAt, and the relay planner keeps out of water for an hour).
test('a trip walk that led into water calls onWet before the water exit', async () => {
  const state = { feet: { x: 1.5, y: 77, z: 0.5 }, wet: true, wets: 0 }
  const detour = createTravelDetour({ getFeet: () => state.feet, getBlock: step, wet: () => state.wet, dry: async () => { state.wet = false; return { ok: true } }, onWet: () => { state.wets++ }, build: async () => ({ ok: true }) })
  assert.deepEqual(await detour({ x: 1, z: 200 }), { ok: true, code: 'DETOUR_DRIED' })
  assert.equal(state.wets, 1)
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '../src/modes/mode-runtime.js'), 'utf8')
  assert.match(src, /onWet: \(\) => \{ shared\.waterTroubleAt = Date\.now\(\) \}/)
})

// Live 2026-12-11 20:09-20:18 JST, (15355, 11404): down from a mountain's overhang to y 152-157, the stand straight
// ahead brought the Bot back up to y 161-163 ten times, the mine 55 m below.
test('a destination well below takes no stand above the feet while a level or lower one is there', () => {
  // Ahead (+z) a ridge up to y=160; to the side (+x, 60°) ground at the feet's height, 155.
  const ridge = (x, y, z) => {
    if (x <= 2 && z >= 6) return y <= 160 ? block('stone') : air
    if (x > 2) return y <= 154 ? block('stone') : air
    return y <= 154 ? block('stone') : air
  }
  const spots = standpoints(ridge, { x: 0.5, y: 155, z: 0.5 }, { x: 0, y: 101, z: 60 })
  assert.ok(spots.length > 0)
  assert.ok(spots.every(spot => spot.y <= 155), `no stand above the feet: ${JSON.stringify(spots.slice(0, 3))}`)
  const only = standpoints((x, y, z) => z >= 6 && y <= 160 ? block('stone') : y <= 154 && z < 6 && x === 0 ? block('stone') : air, { x: 0.5, y: 155, z: 0.5 }, { x: 0, y: 101, z: 60 })
  assert.ok(only.length > 0 && only[0].y > 155, 'with no other stand the higher one is still taken')
  assert.ok(!('dy' in spots[0]), 'the stand carries only its cell and score')
})

test('swimming four blocks without reaching confirmed dry ground does not complete an exit or dig', async () => {
  let feet = { x: 1.5, y: 63, z: 0.5 }, dry = false
  const detour = createTravelDetour({
    getFeet: () => feet, getBlock: step, wet: () => true, dryConfirmed: () => dry,
    dry: async () => { feet = { ...feet, x: feet.x + 4 }; return { ok: true } },
    build: async () => assert.fail('no dry stand is confirmed')
  })
  assert.deepEqual(await detour({ x: 30, z: 0 }), { ok: false, code: 'DETOUR_WET_PROGRESS' })
  dry = true
  assert.deepEqual(await detour({ x: 30, z: 0 }), { ok: true, code: 'DETOUR_DRIED' })
})
