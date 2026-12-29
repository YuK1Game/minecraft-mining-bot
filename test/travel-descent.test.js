'use strict'
// Long travel (coordinator 2026-11-14, choice A): to get down from a canopy the
// bot may break only the leaves directly under its feet, only during long
// travel; the night pit uses the same under-the-feet mining. The quarry rules
// (no leaves) are unchanged.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { createMining } = require('../src/actions/mining')

function relayPlannerSource () {
  const runtime = fs.readFileSync(require.resolve('../src/runtime/long-travel-runtime'), 'utf8')
  assert.match(runtime, /findPoint: \(feet, destination, options\) => rt\.require\('\.\/runtime\/travel-relay-planner'\)\.findTravelPoint\(rt, \{ travelDangerZones, travelClock, inDangerZone, travelLeafEscape \}, feet, destination, options\)/, 'the live Runtime passes its danger and descent policy to the extracted relay planner')
  return fs.readFileSync(require.resolve('../src/runtime/travel-relay-planner'), 'utf8')
}

function fixture (t, allowed, under = 'oak_leaves') {
  const state = { phase: 'spawned', profile: 'bot', realm: { id: '42' }, connectionId: 'connection', startedAt: '2026-11-05T01:30:00.000Z', runtimeEntityId: '41', dimension: 'overworld', lifecycle: { deathId: 3 }, gameMode: 'survival', health: 20, position: { x: 0.5, y: 81.62, z: 0.5 }, inventory: { known: true, items: [] }, onGround: true }
  const blocks = new Map()
  const set = (p, name) => blocks.set(`${p.x},${p.y},${p.z}`, { position: { ...p }, known: true, name: `minecraft:${name}`, runtimeId: 5, boundingBox: 'block', properties: {}, extra: [] })
  set({ x: 0, y: 79, z: 0 }, under)
  set({ x: 1, y: 80, z: 0 }, 'oak_leaves')
  const world = { getBlock: (x, y, z) => blocks.get(`${x},${y},${z}`) ?? { known: true, position: { x, y, z }, name: 'minecraft:air', boundingBox: 'empty', runtimeId: 0, extra: [] } }
  const input = { lookAt () {}, start () {}, stop () {}, sendAction () {}, stats: () => ({ running: false }) }
  const mining = createMining({ getState: () => state, world, getInput: () => input, travelDownAllowance: () => allowed })
  t.after(() => mining.stop('cleanup'))
  return mining
}
const reasons = preview => (preview.errors ?? []).map(String).join(' | ') + ' ' + String(preview.reason ?? '')

test('the leaf under the feet passes only as travel descent during long travel', t => {
  const on = fixture(t, true)
  assert.doesNotMatch(reasons(on.preview([{ x: 0, y: 79, z: 0, accessPreparation: 'travel_down' }])), /LEAF_HARVEST_DISABLED|足元|Travel descent|対象外/)
  assert.match(reasons(on.preview([{ x: 0, y: 79, z: 0 }])), /足元|LEAF_HARVEST_DISABLED/, 'without the travel flag the feet stay protected')
  const off = fixture(t, false)
  assert.match(reasons(off.preview([{ x: 0, y: 79, z: 0, accessPreparation: 'travel_down' }])), /only during long travel/)
})

test('travel descent never reaches a leaf beside the feet', t => {
  const on = fixture(t, true)
  assert.match(reasons(on.preview([{ x: 1, y: 80, z: 0, accessPreparation: 'travel_down' }])), /directly under the feet/)
  assert.match(reasons(on.preview([{ x: 1, y: 80, z: 0 }])), /LEAF_HARVEST_DISABLED/)
})

test('a shelter may clear only the received full snow block underfoot, never powder or a changed target', t => {
  const cell = { x: 0, y: 79, z: 0, accessPreparation: 'travel_down', expectedName: 'minecraft:snow', expectedRuntimeId: 5 }
  const snow = fixture(t, true, 'snow')
  assert.equal(snow.preview([cell]).ready, true, reasons(snow.preview([cell])))
  for (const changed of [{ expectedRuntimeId: 7 }, { expectedName: 'minecraft:powder_snow' }, { x: 1 }]) {
    assert.notEqual(snow.preview([{ ...cell, ...changed }]).ready, true)
  }
  assert.notEqual(fixture(t, false, 'snow').preview([cell]).ready, true)
  assert.notEqual(fixture(t, true, 'powder_snow').preview([cell]).ready, true)
})

test('the night pit mines the block under the feet as travel descent', t => {
  const on = fixture(t, true, 'dirt')
  assert.doesNotMatch(reasons(on.preview([{ x: 0, y: 79, z: 0, accessPreparation: 'travel_down' }])), /足元|Travel descent/)
})

test('the runtime grants travel descent briefly, checks the fall on received ground, and resumes a trip after a reload', () => {
  const src = require('./helpers/runtime-source').runtimeSource()
  assert.match(src, /travelDownAllowance: \(\) => Date\.now\(\) < \(host\.shared\.travelDownUntil \?\? 0\)/)
  const esc = src.slice(src.indexOf('  async function travelLeafEscape (signal) {'), src.indexOf('  async function travelBeforeLeg (signal) {'))
  assert.match(esc, /if \(b\?\.known !== true\) return null/, 'unreceived cells below refuse the spot')
  assert.match(esc, /health - d\.damage >= 6/)
  assert.match(esc, /accessPreparation: 'travel_down'/)
  assert.doesNotMatch(esc, /pickup|command_request/)
  assert.match(src, /host\.shared\.longTravelResume = \{ destination:/)
  assert.match(src, /operations\.quarry\.travelTo\(\{ destination: r\.destination \}, \{ handoff: r\.doc/)
  assert.match(src, /resumable\(r\.doc, scope\(\), r\.destination\)/)
  assert.match(src, /longTravel\?\.cancel\('MANUAL_STOP'\)/)
  const retreat = src.slice(src.indexOf('  async function travelShooterRetreat (signal) {'), src.indexOf('  async function travelMakeBoat (signal) {'))
  assert.match(retreat, /<= 20\)/)
  assert.match(retreat, /if \(!hurt && nearest > 16\) return false/)
  assert.match(retreat, /if \(low && !covered\(t\)/)
  const relay = relayPlannerSource()
  assert.match(relay, /createTravelCostPolicy\(\{\s+dangerZones: travelDangerZones\(\),\s+shooters,/)
  assert.match(relay, /blocked: costPolicy, costPolicy,/)
  const { buildShooterCircles } = require('../src/travel/travel-cost-policy')
  const feet = { x: 0, z: 0 }, nearby = [{ x: 40, z: 0 }, { x: 40, z: 1 }, { x: 41, z: 0 }]
  assert.deepEqual(buildShooterCircles(nearby.slice(0, 2), feet).map(circle => circle.hardRadius), [20, 20])
  assert.deepEqual(buildShooterCircles(nearby, feet).map(circle => circle.hardRadius), [32, 32, 32], 'three nearby shooters enlarge the live route exclusion')
  assert.equal(buildShooterCircles([{ x: 40, z: 0 }, { x: 40, z: 16 }, { x: 40, z: -16 }], feet)[0].hardRadius, 32, 'the group radius includes sixteen metres')
  assert.equal(buildShooterCircles([{ x: 40, z: 0 }, { x: 40, z: 16.01 }, { x: 40, z: -16.01 }], feet)[0].hardRadius, 20, 'shooters beyond sixteen metres do not form this group')
  assert.match(relay, /if \(!route\.ready\) \{ const stairs = await planRoute\(\{ faceStairs: true/)
  assert.match(src, /!process\.env\.NODE_TEST_CONTEXT && !shared\.quarryRestoreDisabled/, 'a test runner never resumes the live trip')
  assert.doesNotMatch(retreat, /command_request/)
})

// Coordinator 2026-11-14: drowned are fought on land as melee enemies; water is
// avoided by the route; a kit is gathered before the trip.
test('drowned are fought on land, never from the water; the route prices water higher; the kit is made from received items', () => {
  const src = require('./helpers/runtime-source').runtimeSource()
  assert.match(src, /function drownedOnLand \(target, state\) \{ return \/drowned\/\.test\(String\(target\?\.entityType \?\? target\?\.name \?\? ''\)\) && state\?\.isInWater !== true/)
  assert.match(src, /if \(!drownedOnLand\(target, state\) && !emptyHandedAllows\(target, state\)\)/)
  assert.match(src, /const emptyHandedAllows = \(target, state\) => playerArmed\(state\) \|\| require\('\.\/safety\/learning-health'\)\.emptyHandedTargetAllowed\(state, target\)/)
  const route = require('node:fs').readFileSync(require.resolve('../src/travel/coarse-route'), 'utf8')
  assert.match(route, /\(s\.water \? 10 : 1\)/)
  const kit = src.slice(src.indexOf('      prepKit: async (input = {}) => {'), src.indexOf('      // Read-only: why the empty-handed preparation flag is on or off.'))
  assert.match(kit, /wool: 3/)
  assert.match(kit, /wooden_sword/)
  assert.match(kit, /minecraft:bed/)
  assert.doesNotMatch(kit, /command_request|\/give/)
})

// Live 2026-11-14: long-trip walks in water had every frame rejected while any
// hostile was listed; they now use the chunk-move admission rule (attack access
// along the step), as chunk travel already does.
// Live 2026-11-18: water exits too (a drowned in the pond rejected every frame).
test('long-trip walks and water exits use the combat-aware water frame guard', () => {
  const src = require('./helpers/runtime-source').runtimeSource()
  assert.match(src, /preparedPortableOptions = normalWaterMovementOptions\(portableMovementOptions\(target, options\), \{ combatAware: !!longTravel\?\.status\?\.\(\)\.busy \|\| options\?\.waterExit === true \}\)/)
  const guard = src.slice(src.indexOf('  function normalWaterMovementOptions ('), src.indexOf('  function startMotion ('))
  assert.match(guard, /else if \(combatAware\) \{\s+if \(!chunkTravelThreatsClear\(/)
})

// Coordinator 2026-11-14: a few totems and a tool from a supply box before the
// trip; the box is broken only under this placement's own record, combat waits
// from the break until it is back, and it goes back into the home chest.
test('the supply-box step keeps ownership, the combat hold and the received checks', () => {
  const src = require('./helpers/runtime-source').runtimeSource()
  const step = src.slice(src.indexOf('  async function travelSupplyBoxTake ('), src.indexOf('  async function travelMakeBoat (signal) {'))
  assert.match(step, /if \(armorThreatNear\(\)\) throw/)
  assert.match(step, /accessPreparation: 'owned_shulker', expectedName: boxName, ownershipKey: host\.shared\.travelShulker\.key/)
  assert.match(step, /host\.shared\.travelShulkerHold = \{/)
  assert.match(step, /finally \{ host\.shared\.travelShulkerHold = null \}/)
  assert.match(step, /depositItem\(\{ sourceSlot: back\.slot, count: 1, chestSlot, expectedName: boxName \}\)/)
  assert.doesNotMatch(step, /command_request|\/give|\/clear/)
  assert.match(src, /if \(!hold && host\.shared\.travelShulkerHold\) hold = host\.shared\.travelShulkerHold/)
  assert.match(src, /rec\.life !== actualLifeId\(\)/)
})

// Live 2026-11-14 22:24: the fallback chunk moves and relay points ignored the
// danger zones and walked the bot into the pillager zone; pillager zones are 120 m.
test('danger zones also bind the fallback chunk moves and relay points; pillager zones are 120 m', () => {
  const src = require('./helpers/runtime-source').runtimeSource()
  assert.match(src, /if \(inDangerZone\(cx, cz\) && !\(p && inDangerZone\(p\.x, p\.z\)\)\) throw/)
  assert.match(relayPlannerSource(), /if \(inDangerZone\(x, z\) && !inDangerZone\(feet\.x, feet\.z\)\) continue/)
  assert.match(src, /r: \/pillager\|vindicator\|evoker\/\.test\(kind\) \? 120 : 48/)
})

test('the live Runtime applies remembered zones to the extracted fallback relay and chunk entry', async () => {
  const { createRequire } = require('node:module')
  const { createMovement } = require('../src/movement/movement')
  const { createLongTravelRuntime } = require('../src/runtime/long-travel-runtime')
  const { inZone } = require('../src/travel/danger-zones')
  const nativeRequire = createRequire(require.resolve('../src/runtime'))
  const destination = { x: 100, z: 0.5 }, feet = { x: 0.5, y: 65, z: 0.5 }
  const zones = [
    { x: 14.5, z: 0.5, r: 3, kind: 'minecraft:skeleton' },
    { x: 24, z: 8, r: 3, kind: 'minecraft:skeleton' },
    { x: 500, z: 500, r: 48, kind: 'minecraft:pillager' }
  ]
  const world = { revision: () => 1, getBlock: (x, y, z) => ({ known: true, position: { x, y, z }, name: `minecraft:${y < 65 ? 'stone' : 'air'}`, boundingBox: y < 65 ? 'block' : 'empty', properties: {}, extra: [] }) }
  const state = { phase: 'spawned', health: 20, gameMode: 'survival', dimension: 'overworld', position: { ...feet, y: feet.y + 1.62 }, inventory: { items: [] } }
  const snapshot = () => structuredClone(state)
  let ports, helperLoads = 0, coarseCalls = 0, chunkCreates = 0
  const previews = [], queued = []
  const rt = { host: { shared: {}, world, log () {} }, working: snapshot, raw: snapshot, quarryState: snapshot, allActors: () => [],
    require: name => {
      if (name === './travel/long-travel') return { createLongTravel: options => { ports = options; return { status: () => ({ busy: false, destination }) } } }
      // A failed wide search must retain the same policy at its real fallback.
      if (name === './travel/coarse-route') return { planCoarseRouteAsync: async () => { coarseCalls++; throw new Error('wide search unavailable') } }
      if (name === './runtime/travel-relay-planner') helperLoads++
      return nativeRequire(name)
    },
    createChunkTravel: () => { chunkCreates++; return { start () {} } }
  }
  const movement = createMovement({ world, client: { queue: (...args) => queued.push(args) }, getState: () => rt.motionOrigin ?? snapshot(), startGame: { current_tick: 0 }, version: '1.26.60' })
  const preview = movement.previewAsync
  movement.previewAsync = (target, options) => { previews.push({ ...target }); return preview(target, options) }
  rt.movement = movement
  const runtime = createLongTravelRuntime(rt)
  runtime.storage.danger().push(...zones)
  runtime.ensureLongTravel()
  assert.throws(() => ports.chunkTravel.start({ area: { x1: 1, z1: 0 } }), { code: 'CHUNK_TRAVEL_DANGER_ZONE' })
  assert.equal(chunkCreates, 0, 'danger is rejected before constructing or starting chunk movement')
  assert.equal(zones[2].r, 120, 'the live policy upgrades remembered pillager zones')
  assert.equal(inZone(zones, 14.5, 0.5, destination), true, 'the first sampled relay is inside the remembered zone')
  const point = await ports.findPoint(feet, destination)
  assert.equal(helperLoads, 1)
  assert.equal(coarseCalls, 1)
  assert.ok(point && previews.length > 0, 'the actual ordinary planner finds an alternative fallback relay')
  assert.ok(previews.every(target => !inZone(zones, target.x, target.z, destination)), 'a forbidden relay never reaches movement preparation')
  assert.equal(inZone(zones, point.x, point.z, destination), false)
  assert.deepEqual(queued, [], 'selection is read-only and cannot send movement input')
})

// Live 2026-12-09 22:42-22:46 JST: afloat under an oak's leaves the head bobbed 0.08 m into them and every swim frame
// was refused [overlap:oak_leaves]; a head within HEAD_GRAZE of a ceiling's underside is no overlap.
test('the water frame guard lets a floating head graze a ceiling, and names an overlap', () => {
  const src = require('./helpers/runtime-source').runtimeSource()
  const guard = src.slice(src.indexOf('  const HEAD_GRAZE='), src.indexOf('  function startMotion ('))
  assert.match(guard, /^  const HEAD_GRAZE=\.2\n/)
  assert.match(guard, /n\.position\.y\+1\.8>y\+box\[1\]\+HEAD_GRAZE&&n\.position\.y<y\+box\[4\]-1e-4\)return G\(`overlap:\$\{b\.name\}`\)/)
})
