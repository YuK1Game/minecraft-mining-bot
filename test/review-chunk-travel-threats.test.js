'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { evaluateThreats } = require('../src/combat/threats')
const { chunkTravelThreatsClear, chunkTravelAvoidance } = require('../src/travel/chunk-travel-threats')
const point = x => ({ x, y: 64, z: 0 })
const actor = (type = 'drowned', x = 10.877, extra = {}) => ({ runtimeId: '22', uniqueId: '-22', kind: 'mob', entityType: `minecraft:${type}`, dimension: 'overworld', alive: true, hostile: true, positionKnown: true, position: point(x), ...extra })
function fixture (entity = actor()) {
  const state = { runtimeEntityId: '1', dimension: 'overworld', health: 20, threatPolicy: 'balanced_mining', position: point(0), entities: [entity] }
  const risk = evaluateThreats(state, state.entities, { observationRadius: 32 })
  const input = { state, previous: point(0), next: point(0.5), risk, attackExposure: () => ({ intercept: false, unknown: false, reason: 'PROJECTILE_SIGHT_BLOCKED' }) }
  return { state, risk, input, entity, clear: extra => chunkTravelThreatsClear({ ...input, ...extra }) }
}
function regroup (f, group) {
  const rows = ['threats', 'outsideDanger', 'suppressedByTerrain', 'unreachable'].flatMap(key => f.risk[key])
  for (const key of ['threats', 'outsideDanger', 'suppressedByTerrain', 'unreachable']) f.risk[key] = []
  f.risk[group] = rows
}

test('the actual blocked-drowned condition permits movement despite being inside its old avoidance radius', () => {
  const f = fixture(), before = structuredClone(f.state), calls = []
  assert.equal(f.risk.threats.length, 1); assert.equal(f.risk.threats[0].dangerRadius, 14)
  assert.equal(f.clear({ attackExposure: (target, projected) => { calls.push(projected.position); assert.equal(target, f.entity); return { intercept: false, unknown: false, sight: false, reason: 'PROJECTILE_SIGHT_BLOCKED' } } }), true)
  assert.ok(calls.length > 2); assert.deepEqual(f.state, before)
})

for (const group of ['threats', 'outsideDanger', 'suppressedByTerrain', 'unreachable']) test(`known blocked attack access is rechecked for ${group}`, () => {
  const f = fixture(); regroup(f, group)
  assert.equal(f.clear(), true)
})

for (const verdict of [{ intercept: true, unknown: false }, { intercept: false, unknown: true }, {}, null, { intercept: false }, { intercept: false, unknown: 0 }]) test(`visible, unknown or malformed access ${JSON.stringify(verdict)} cannot permit a near hostile`, () => {
  assert.equal(fixture().clear({ attackExposure: () => verdict }), false)
})

test('throwing and asynchronous exposure callbacks cannot authorize the synchronous input guard', () => {
  const f = fixture()
  assert.equal(f.clear({ attackExposure: () => { throw Error('unknown terrain') } }), false)
  assert.equal(f.clear({ attackExposure: async () => ({ intercept: false, unknown: false }) }), false)
})

test('current position and the swept segment use existing exposure at intervals no greater than a quarter block', () => {
  const f = fixture(), seen = []
  assert.equal(f.clear({ next: point(7.5), attackExposure: (_actor, projected) => { seen.push(projected.position); return { intercept: false, unknown: false } } }), true)
  assert.equal(seen.length, 32)
  assert.deepEqual(seen[0], f.state.position); assert.deepEqual(seen.at(-1), point(7.5))
  for (let i = 2; i < seen.length; i++) assert.ok(Math.hypot(seen[i].x - seen[i - 1].x, seen[i].y - seen[i - 1].y, seen[i].z - seen[i - 1].z) <= 0.25)
  assert.equal(f.clear({ next: point(8), attackExposure: () => assert.fail('oversized sweeps are not sampled') }), false)
})

test('attack access opening only between blocked endpoints still stops the next input', () => {
  const f = fixture(), seen = []
  assert.equal(f.clear({ next: point(1), attackExposure: (_actor, projected) => { seen.push(projected.position.x); return { intercept: projected.position.x === 0.5, unknown: false } } }), false)
  assert.ok(seen.includes(0.5))
})

for (const changed of ['uid', 'type', 'dimension', 'position']) test(`${changed} changing during the canonical probe invalidates actor proof`, () => {
  const f = fixture()
  assert.equal(f.clear({ attackExposure: () => {
    if (changed === 'uid') f.entity.uniqueId = '-99'
    if (changed === 'type') f.entity.entityType = 'minecraft:zombie'
    if (changed === 'dimension') f.entity.dimension = 'nether'
    if (changed === 'position') f.entity.position.x++
    return { intercept: false, unknown: false }
  } }), false)
})

for (const missing of ['uid', 'runtime', 'type', 'dimension', 'positionKnown', 'duplicate']) test(`${missing} actor information fails closed before exposure is trusted`, () => {
  const f = fixture()
  if (missing === 'uid') delete f.entity.uniqueId
  if (missing === 'runtime') delete f.entity.runtimeId
  if (missing === 'type') delete f.entity.entityType
  if (missing === 'dimension') delete f.entity.dimension
  if (missing === 'positionKnown') f.entity.positionKnown = false
  if (missing === 'duplicate') f.state.entities.push(structuredClone(f.entity))
  assert.equal(f.clear({ attackExposure: () => assert.fail('missing identity is not a known blocked attack') }), false)
})

for (const missing of ['risk', 'array', 'observation', 'unknownPosition', 'truncated']) test(`${missing} risk information cannot become permission`, () => {
  const f = fixture()
  if (missing === 'risk') f.input.risk = null
  if (missing === 'array') delete f.risk.unreachable
  if (missing === 'observation') f.risk.requiresObservation = true
  if (missing === 'unknownPosition') f.risk.unknownPositions.push({ runtimeId: '99' })
  if (missing === 'truncated') f.risk.truncated = true
  assert.equal(f.clear(), false)
})

for (const [type, extra] of [['cow', { hostile: false }], ['pig', { hostile: false }], ['player', { kind: 'player' }], ['item', { kind: 'item' }], ['npc', { kind: 'npc' }]]) test(`confirmed passive ${type} remains allowed without inventing combat access`, () => {
  const f = fixture(actor(type, 2, extra))
  assert.equal(f.clear({ attackExposure: () => assert.fail('passive actors need no new combat policy') }), true)
})
for (const hostile of [undefined, true]) test(`unclassified generic mob with hostility ${String(hostile)} is not assumed safe`, () => {
  const f = fixture(actor('custom_unknown_mob', 2, { hostile }))
  assert.equal(f.clear(), false)
})

test('a creeper inside its blast margin is never waived by blocked sight or a missing walk route', () => {
  const f = fixture(actor('creeper', 4))
  assert.equal(f.clear({ attackExposure: () => assert.fail('creeper blast does not need an attack route') }), false)
})
test('an outside creeper keeps the existing full segment corridor and tolerance', () => {
  const f = fixture(actor('creeper', 10)), noProbe = () => assert.fail('outside creepers use the existing blast corridor')
  assert.equal(f.clear({ next: point(1), attackExposure: noProbe }), true)
  assert.equal(f.clear({ next: point(3), attackExposure: noProbe }), false)
  const edge = fixture(actor('creeper', 8 - 0.00005)); regroup(edge, 'outsideDanger'); edge.risk.outsideDanger[0].dangerous = false
  assert.equal(edge.clear({ previous: point(0), next: point(0), attackExposure: noProbe }), true)
  edge.entity.position.x = 8 - 0.0002; edge.risk.outsideDanger[0].position.x = edge.entity.position.x
  assert.equal(edge.clear({ previous: point(0), next: point(0), attackExposure: noProbe }), false)
})

test('an unsearched far outside zombie retains the old outside-circle movement permission', () => {
  const f = fixture(actor('zombie', 50))
  assert.equal(f.risk.outsideDanger.length, 1)
  assert.equal(f.clear({ attackExposure: (_actor, projected) => ({ intercept: false, unknown: true, distance: 50 - projected.position.x, recognitionRadius: 12, reason: 'ATTACK_ACCESS_UNKNOWN' }) }), true)
})
test('unknown access cannot approach the legacy circle even while outside canonical recognition range', () => {
  const f = fixture(actor('drowned', 15))
  assert.equal(f.risk.outsideDanger[0].dangerRadius, 14)
  assert.equal(f.clear({ next: point(2), attackExposure: (_actor, projected) => ({ intercept: false, unknown: true, distance: 15 - projected.position.x, recognitionRadius: 12 }) }), false)
  assert.equal(f.clear({ next: point(2) }), true, 'known blocked access still uses the canonical decision')
})
for (const group of ['threats']) test(`far unknown fallback is not granted to ${group}`, () => {
  const f = fixture(actor('zombie', 50)); regroup(f, group)
  assert.equal(f.clear({ attackExposure: () => ({ intercept: false, unknown: true, distance: 50, recognitionRadius: 12 }) }), false)
})
for (const verdict of [{ intercept: false, unknown: true }, { intercept: false, unknown: true, distance: 50, recognitionRadius: '12' }, { intercept: false, unknown: true, distance: 12, recognitionRadius: 12 }, { intercept: true, unknown: false, distance: 50, recognitionRadius: 12 }]) test(`a far malformed or recognized attack ${JSON.stringify(verdict)} still stops`, () => {
  assert.equal(fixture(actor('zombie', 50)).clear({ attackExposure: () => verdict }), false)
})

test('a creeper that has not moved for minutes lets the Bot walk inside its circle, but not into its fuse range', () => {
  const old = new Date(Date.now() - 51 * 60 * 1000).toISOString()
  const still = fixture(actor('creeper', 7.78, { positionUpdatedAt: old }))
  assert.equal(still.risk.threats.length, 0); assert.equal(still.risk.unreachable[0]?.standingStill, true)
  assert.equal(still.clear(), true)
  assert.equal(still.clear({ previous: point(3), next: point(3.5) }), false, 'a step that ends 4.28 m from it')
  const moving = fixture(actor('creeper', 7.78, { positionUpdatedAt: new Date().toISOString() }))
  assert.equal(moving.clear(), false)
})

for (const group of ['suppressedByTerrain', 'unreachable']) test(`a far unsearched zombie set aside as ${group} keeps the outside-circle corridor (live 2026-11-17 21:13 JST)`, () => {
  const f = fixture(actor('zombie', 31)); regroup(f, group)
  assert.equal(f.clear({ attackExposure: (_actor, projected) => ({ intercept: false, unknown: true, distance: 31 - projected.position.x, recognitionRadius: 12, reason: 'ATTACK_ACCESS_UNKNOWN' }) }), true)
  assert.equal(f.clear({ attackExposure: (_actor, projected) => ({ intercept: false, unknown: true, distance: 11, recognitionRadius: 12 }) }), false, 'inside recognition')
  assert.equal(f.clear({ attackExposure: () => ({ intercept: true, unknown: false }) }), false)
})

test('waterExit allows climbing onto dry land despite a reachable drowned/hostile so land combat can engage, while still avoiding creepers in fuse range', () => {
  const drowned = fixture(actor('drowned', 5))
  assert.equal(drowned.clear({ attackExposure: () => ({ intercept: true, unknown: false }) }), false, 'normal chunk travel still blocks reachable drowned')
  assert.equal(drowned.clear({ waterExit: true, attackExposure: () => ({ intercept: true, unknown: false }) }), true, 'waterExit climbs out so drownedOnLand combat can engage')

  const nearCreeper = fixture(actor('creeper', 4))
  assert.equal(nearCreeper.clear({ waterExit: true, previous: point(0), next: point(0.5), attackExposure: () => assert.fail('creeper uses blast check') }), false, 'waterExit does not step toward a creeper in fuse range')
  assert.equal(nearCreeper.clear({ waterExit: true, previous: point(0), next: point(-0.5), attackExposure: () => assert.fail('creeper uses blast check') }), true, 'waterExit may step away from a creeper onto land')

  const farCreeper = fixture(actor('creeper', 7))
  assert.equal(farCreeper.clear({ waterExit: true, previous: point(0), next: point(0.5), attackExposure: () => assert.fail('creeper uses blast check') }), true, 'unprimed creeper outside fuse range does not trap the Bot in water')
})

test('escapePaused allows stepping away from a non-creeper outside 3m while still blocking approaches, close melee, creepers and unknown threats', () => {
  const z = fixture(actor('zombie', 4.4))
  const exposed = () => ({ intercept: true, unknown: false })
  assert.equal(z.clear({ previous: point(0), next: point(-0.5), attackExposure: exposed }), false, 'default still blocks')
  assert.equal(z.clear({ escapePaused: true, previous: point(0), next: point(-0.5), attackExposure: exposed }), true, 'stepping away from 4.4m zombie is allowed while escape is paused')
  assert.equal(z.clear({ escapePaused: true, previous: point(0), next: point(0.5), attackExposure: exposed }), false, 'stepping toward the zombie remains blocked')
  assert.equal(z.clear({ escapePaused: true, previous: point(0), next: point(-0.5), attackExposure: () => ({ intercept: true, unknown: true }) }), false, 'unknown exposure stays blocked')

  const closeZ = fixture(actor('zombie', 2.5))
  assert.equal(closeZ.clear({ escapePaused: true, previous: point(0), next: point(-0.5), attackExposure: exposed }), false, 'melee-contact zombie <= 3m remains blocked')

  const creeper = fixture(actor('creeper', 5))
  assert.equal(creeper.clear({ escapePaused: true, previous: point(0), next: point(-0.5), attackExposure: () => assert.fail('creeper uses blast check') }), false, 'creepers are never relaxed by escapePaused')

  const state = { ...z.state, entityStats: { unknownPositions: 0 } }
  assert.equal(chunkTravelAvoidance({ state, attackExposure: exposed, escapePaused: false }).code, 'NEARBY_THREAT')
  const plan = chunkTravelAvoidance({ state, attackExposure: exposed, escapePaused: true })
  assert.equal(plan.ready, true)
  assert.equal(plan.avoidance.length, 1)
  assert.ok(plan.avoidance[0].minDistance < 4.4 && plan.avoidance[0].minDistance >= 2.0, 'avoidance ring stays inside current distance so planner can step away')

  const closeState = { ...closeZ.state, entityStats: { unknownPositions: 0 } }
  assert.equal(chunkTravelAvoidance({ state: closeState, attackExposure: exposed, escapePaused: true }).code, 'NEARBY_THREAT')
})

// Owner 2026-12-01 02:33 JST: armed and armoured, the Bot walks on past a zombie or a skeleton it cannot reach instead of
// standing until it is gone (live 01:49-01:52 JST: three under an overhang 5-9 m off, every step refused).
test('an armed and armoured Bot with its health up walks past a zombie or skeleton; creepers, low health and an unready Bot keep the old rule', () => {
  const exposed = () => ({ intercept: true, unknown: false })
  for (const type of ['zombie', 'skeleton']) {
    const f = fixture(actor(type, 4.4))
    assert.equal(f.clear({ attackExposure: exposed }), false, `${type}: as before without the kit`)
    f.state.battleReady = true
    assert.equal(f.clear({ attackExposure: exposed }), true, `${type}: walks on`)
    assert.equal(f.clear({ attackExposure: () => ({ intercept: true, unknown: true }) }), true, `${type}: an unsearched attack route does not hold it either`)
    f.state.health = 11
    assert.equal(f.clear({ attackExposure: exposed }), false, `${type}: below 12 health the old rule`)
  }
  const c = fixture(actor('creeper', 4.4))
  c.state.battleReady = true
  assert.equal(c.clear({ attackExposure: exposed }), false, 'a creeper keeps its distance rule')
})

test('battleReady reads three worn armour pieces and a sword of stone or better from what the runtime hands it', () => {
  const { battleReady } = require('../src/safety/threat-policy')
  const iron = ['helmet', 'chestplate', 'leggings', 'boots'].map(piece => ({ piece, name: `minecraft:iron_${piece}` }))
  const kit = (worn, names) => ({ battleKit: () => ({ worn, items: names.map(name => ({ name, count: 1 })) }) })
  let clock = 0
  const ask = shared => { clock += 5000; return battleReady(shared, () => clock) }
  assert.equal(ask(kit(iron, ['minecraft:cobblestone', 'minecraft:stone_sword'])), true)
  assert.equal(ask(kit(iron, ['minecraft:wooden_sword'])), false, 'a wooden sword is not enough')
  // Live 2026-12-09 02:36-02:39 JST: no chestplate after a death and the nether's golden boots; three pieces are enough.
  assert.equal(ask(kit([...iron.slice(0, 3), { piece: 'boots', name: 'minecraft:golden_boots' }], ['minecraft:stone_sword'])), true, 'golden boots count')
  assert.equal(ask(kit([iron[0], { piece: 'chestplate', name: null }, iron[2], { piece: 'boots', name: 'minecraft:golden_boots' }], ['minecraft:iron_sword'])), true, 'one empty slot is still armoured')
  // Live 2026-12-10 09:04 JST: iron helmet and chestplate with the kit's leather leggings and boots; leather counts.
  assert.equal(ask(kit([iron[0], iron[1], { piece: 'leggings', name: 'minecraft:leather_leggings' }, { piece: 'boots', name: 'minecraft:leather_boots' }], ['minecraft:stone_sword'])), true, 'leather pieces count')
  assert.equal(ask(kit([iron[0], { piece: 'chestplate', name: null }, { piece: 'leggings', name: null }, { piece: 'boots', name: 'minecraft:leather_boots' }], ['minecraft:stone_sword'])), false, 'two pieces are not')
  assert.equal(ask(kit([...iron.slice(0, 2), { piece: 'leggings', name: null }, { piece: 'boots', name: null }], ['minecraft:stone_sword'])), false, 'two empty slots are not')
  assert.equal(ask({}), false)
})

// Live 2026-12-01 03:41 JST: the kit was read from the state that is itself built by asking battleReady; every second the
// question went round to the depth of the stack (「処理の停止 1568ms … battleReady threat-policy.js」).
test('battleReady asked from inside its own reading answers at once and does not go round', () => {
  const { battleReady } = require('../src/safety/threat-policy')
  let reads = 0, clock = 1e9
  const shared = { battleKit: () => { reads++; battleReady(shared, () => clock); return { worn: [], items: [] } } }
  assert.equal(battleReady(shared, () => clock), false)
  assert.equal(reads, 1)
})

test('a recursive equipment check never borrows readiness from the previous reader', () => {
  const { battleReady } = require('../src/safety/threat-policy')
  const first = { battleKit: () => ({
    worn: ['helmet', 'chestplate', 'leggings'].map(piece => ({ name: 'minecraft:iron_' + piece })),
    items: [{ name: 'minecraft:stone_sword', count: 1 }]
  }) }
  const now = () => 5000
  assert.equal(battleReady(first, now), true)
  let nested
  const second = { battleKit: () => { nested = battleReady(second, now); return {} } }
  assert.equal(battleReady(second, now), false)
  assert.equal(nested, false)
})
