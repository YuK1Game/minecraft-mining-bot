'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { createNavigator } = require('../src/movement/navigation')
const { createScaffoldPorts } = require('../src/modes/player-scaffold-ports')

// Two matching 3×3×5 incident snapshots, 2026-12-14 21:25 and 21:27 JST. The centre is over ice,
// but ~1 mm of the body rests on the adjacent 3/8 snow. Unseen cells stay unknown.
const ROWS = { 61: ['ssw', 'ssw', 'ssw'], 62: ['sii', 'sii', 'ssi'], 63: ['5..', 's..', 's3.'], 64: ['...', '1..', 's..'], 65: ['...', '...', '0..'] }
const FEET = { x: 16875.611, y: 63.375, z: 12811.701 }
const CENTER = { x: 16875.5, y: 63, z: 12811.5 }
const LAND = { x: 16875.5, y: 63, z: 12810.5 }
const block = (name, properties = {}) => ({ known: true, name: 'minecraft:' + name, properties, boundingBox: ['air', 'snow_layer', 'water'].includes(name) ? 'empty' : 'block', extra: [] })
const received = covered => (x, y, z) => {
  const c = ROWS[y]?.[z - 12810]?.[x - 16874]
  if (!c) return { known: false }
  if (/\d/.test(c)) return block('snow_layer', { height: Number(c), covered_bit: covered })
  return block({ s: 'sand', i: 'ice', '.': 'air', w: 'water' }[c])
}

function replay ({ version = '1.26.70', covered = 0, state = {}, avoidance = [] } = {}) {
  const getBlock = received(covered)
  const nav = createNavigator({ world: { getBlock }, version })
  const initial = nav.physics.fromServer({ position: { ...FEET, y: FEET.y + 1.62 }, rotation: { yaw: 0, pitch: 0 }, gameMode: 'survival' })
  let current = { ...initial, ...state }, clock = 0
  const starts = [], refused = [], attempts = []
  const operations = { movement: { start (target, options) {
    attempts.push(target)
    const route = nav.plan(current, target, { ...options, avoidance })
    if (!route.ready) { refused.push(route.code); throw new Error(route.reason) }
    starts.push({ target, options, route })
    const stepper = nav.createStepper(route, current, options)
    for (let i = 0; i < 80; i++) {
      const frame = stepper.next()
      current = frame.predictedState
      if (frame.phase !== 'moving') break
    }
  } } }
  const ports = createScaffoldPorts({ operations, getBlock, getFeet: () => current.position, getMotion: () => ({ phase: 'idle' }), now: () => clock, sleep: async ms => { clock += ms } })
  return { nav, ports, starts, attempts, refused, initial, current: () => current }
}

test('on the 3/8 snow edge, all four surrounding landings fail but a centre step restores an ordinary walk', async () => {
  for (const version of ['1.26.60', '1.26.70']) for (const covered of [0, 1]) {
    const { nav, ports, starts, initial, current, refused } = replay({ version, covered })
    assert.equal(initial.onGround, true)
    assert.deepEqual(nav.physics.blockAt({ x: 16875, y: 63, z: 12812 }).shapes, [[0, 0, 0, 1, 0.375, 1]])
    for (const [dx, dz] of [[0, -1], [1, -1], [1, 0], [1, 1]]) {
      const route = nav.plan(initial, { x: CENTER.x + dx, y: 63, z: CENTER.z + dz }, { lowStepDown: true, maxDistance: 2 })
      assert.equal(route.ready, false)
      assert.match(route.reason, /did not predict a fully supported landing/)
    }
    assert.equal(await ports.walk(LAND), true, refused.join(','))
    assert.deepEqual(refused, ['NAVIGATION_ORIGIN_UNSUPPORTED'])
    assert.deepEqual(starts.map(s => s.target), [CENTER, LAND])
    assert.deepEqual(starts[0].options, { lowStepDown: true, maxDistance: 2, maxTicks: 40 })
    const last = starts[0].route.predictedTrace.at(-1)
    assert.equal(last.y, 63)
    assert.equal(nav.physics.hasSupport(last), true)
    assert.equal(starts[0].route.serverConfirmed, false)
    assert.equal(current().onGround, true)
  }
})

test('the centre still needs actual support, a dry grounded origin and an avoidance-safe prediction', async () => {
  for (const config of [{ state: { onGround: false } }, { state: { isInWater: true } }, { state: { isInLava: true } }, { avoidance: [{ id: 'avoid', position: { ...CENTER, y: CENTER.y + 1.62, z: CENTER.z - 0.8 }, minDistance: 1, padding: 0 }] }]) {
    const { ports, starts, attempts } = replay(config)
    assert.equal(await ports.stepOff(LAND), false)
    assert.deepEqual(attempts[0], CENTER)
    assert.deepEqual(starts, [])
  }
})

test('no centre candidate for unknown, obstructed, wet or unmatched snow-edge footprints', async () => {
  const snow = block('snow_layer', { height: 3 })
  const empty = block('air'), ice = block('ice'), unknown = { known: false }
  const wet = b => ({ ...b, extra: [block('water')] })
  for (const [y, z, bad] of [
    [63, 12812, unknown], [63, 12812, block('snow_layer')], [63, 12812, block('snow_layer', { height: 2 })],
    [63, 12812, block('water')], [63, 12812, wet(snow)], [63, 12812, block('powder_snow')],
    [62, 12812, unknown], [62, 12812, block('water')], [62, 12811, wet(ice)], [62, 12811, block('magma')],
    [63, 12811, snow], [63, 12811, wet(empty)], [64, 12811, block('stone')], [64, 12812, wet(empty)],
    [65, 12812, unknown]
  ]) {
    const base = received(0), attempts = []
    const getBlock = (x, by, bz) => x === 16875 && by === y && bz === z ? bad : base(x, by, bz)
    const operations = { movement: { start (target) { attempts.push(target); throw new Error('refused') } } }
    const ports = createScaffoldPorts({ operations, getBlock, getFeet: () => FEET })
    assert.equal(await ports.stepOff(LAND), false)
    assert.equal(attempts.some(t => t.x === CENTER.x && t.z === CENTER.z), false)
  }
})

test('a footprint merely touching snow or a cancelled owner cannot use the new step', async () => {
  for (const stopped of [false, true]) {
    const attempts = []
    const operations = { movement: { start (target) { attempts.push(target); throw new Error('refused') } } }
    const getFeet = () => stopped ? FEET : { ...FEET, z: 12811.7 }
    const ports = createScaffoldPorts({ operations, getBlock: received(0), getFeet, disposed: () => stopped })
    assert.equal(await ports.stepOff(LAND), false)
    assert.equal(attempts.some(t => t.x === CENTER.x && t.z === CENTER.z), false)
    if (stopped) assert.equal(attempts.length, 0)
  }
})

test('stepping back does not authorize the unobserved rest of a standstill detour', async () => {
  const { ports, starts, current } = replay()
  assert.equal(await ports.walk({ x: 16885.5, y: 63, z: 12811.5 }), false)
  assert.deepEqual(starts.map(s => s.target), [CENTER])
  assert.equal(current().position.y, 63)
})
