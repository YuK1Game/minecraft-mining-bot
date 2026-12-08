'use strict'

// Live 2026-12-07 03:10-03:11 JST (Easy, Nether by the gate (1933, 73, 1456)):
// hit by a ghast to health 10.8, the health wait stood on the same spot with
// 「安全な場所で食事を取り、体力18以上への回復を待ちます。」 while losing 1 HP
// every 0.5 s from fire until death.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { heal, WAIT } = require('../src/modes/dragon-heal')
const { observeOwnFire, isOnFire, inFireHazard, findSafeEscapeCells, trackHealDamage } = require('../src/modes/dragon-heal-escape')
const { originFireEscape } = require('../src/movement/origin-fire-escape')
const { createDragonExpedition } = require('../src/modes/dragon-expedition')
const { createDragonState } = require('../src/modes/dragon-state')

const solid = (name = 'minecraft:netherrack') => ({ known: true, name, boundingBox: 'block', extra: [] })
const air = () => ({ known: true, name: 'minecraft:air', boundingBox: 'empty', extra: [] })
const blockOf = (name, boundingBox = 'empty') => ({ known: true, name, boundingBox, extra: [] })

function makeWorld (overrides = {}) {
  return (x, y, z) => {
    const key = `${x},${y},${z}`
    if (Object.hasOwn(overrides, key)) return overrides[key]
    if (y === 72) return solid()
    if (y >= 73) return air()
    return solid()
  }
}

test('standing in fire steps out to a safe non-lava cell instead of waiting or eating', async () => {
  const walked = []
  const calls = []
  const getBlock = makeWorld({
    '1933,73,1456': blockOf('minecraft:fire'),
    // East cell is next to lava and must never be chosen.
    '1935,72,1456': blockOf('minecraft:lava', 'empty')
  })
  const shared = { playerWanted: true, botMode: 'player', travelLastDamageAt: 999500 }
  const record = { nether: { gate: { x: 1930, y: 73, z: 1456 } }, recovery: null }
  const out = await heal({
    ctx: {
      getFeet: () => ({ x: 1933.5, y: 73, z: 1456.5 }),
      getBlock,
      hands: { walk: async p => { walked.push(p); return true } },
      operations: { food: { preview: () => ({ ready: true }), eat: async () => { calls.push('eat') }, snapshot: () => ({ hunger: 16 }) } }
    },
    record,
    dim: 'nether',
    shared,
    now: () => 1000000,
    runtime: {
      raw: () => ({ health: 10.8, dimension: 'nether' }),
      inventory: () => ({ known: true, items: [{ slot: 0, name: 'minecraft:cooked_beef', count: 8 }] }),
      hostiles: () => [],
      travel: () => ({ retreatFromHostiles: async () => { calls.push('retreat') } })
    },
    threatened: () => false,
    supplies: { acquire: async () => ({ done: false, reason: 'acquire' }) },
    nether: async () => { calls.push('nether'); return { phase: 'working', reason: 'nether' } },
    recover: async () => ({ done: false, reason: 'recover' })
  })
  assert.equal(walked.length, 1)
  assert.notEqual(Math.floor(walked[0].x), 1934, 'must not step adjacent to lava')
  assert.equal(calls.length, 0)
  assert.notEqual(out.reason, WAIT)
})

test('in the Nether with food held and a return gate, heal returns through the gate instead of waiting', async () => {
  const calls = []
  const shared = { playerWanted: true, botMode: 'player', travelLastDamageAt: 999000 }
  const record = { nether: { gate: { x: 1930, y: 73, z: 1456 } }, recovery: null }
  const out = await heal({
    ctx: {
      getFeet: () => ({ x: 1933.5, y: 73, z: 1456.5 }),
      getBlock: makeWorld(),
      hands: { walk: async () => true },
      operations: { food: { preview: () => ({ ready: false, code: 'HUNGER_FULL' }), eat: async () => { calls.push('eat') }, snapshot: () => ({ hunger: 20 }) } }
    },
    record,
    dim: 'nether',
    shared,
    now: () => 1000000,
    runtime: {
      raw: () => ({ health: 10.8, dimension: 'nether' }),
      inventory: () => ({ known: true, items: [{ slot: 0, name: 'minecraft:cooked_beef', count: 8 }] }),
      hostiles: () => [],
      travel: () => ({ retreatFromHostiles: async () => { calls.push('retreat') } })
    },
    threatened: () => false,
    supplies: { acquire: async () => ({ done: false, reason: 'acquire' }) },
    nether: async () => { calls.push('nether'); return { phase: 'working', reason: 'returning' } },
    recover: async () => ({ done: false, reason: 'recover' })
  })
  assert.deepEqual(calls, ['nether'])
  assert.equal(record.nether.returning, 'supplies')
  assert.notEqual(out.reason, WAIT)
})

test('observeOwnFire records onfire from set_entity_data and heal moves away when burning or losing health', async () => {
  const shared = {}
  const host = {
    shared,
    getState: () => ({ runtimeEntityId: '42', connectionId: 'c1', dimension: 'overworld', lifecycle: { deathId: 0 } })
  }
  assert.equal(observeOwnFire(host, { runtime_entity_id: '42', metadata: [{ key: 'flags', value: { onfire: true } }] }, () => 1000), true)
  assert.equal(isOnFire({ connectionId: 'c1', dimension: 'overworld', lifecycle: { deathId: 0 } }, shared), true)
  // Scope mismatch (after death/dimension change) must not carry stale burning state.
  assert.equal(isOnFire({ connectionId: 'c1', dimension: 'nether', lifecycle: { deathId: 0 } }, shared), false)

  // Repeated health loss while waiting also triggers hazard escape.
  const watchShared = {}
  assert.equal(trackHealDamage(watchShared, 10.8, 1000), false)
  assert.equal(trackHealDamage(watchShared, 9.8, 1500), true)
  assert.equal(trackHealDamage(watchShared, 10.8, 2000), false)

  const walked = []
  const out = await heal({
    ctx: {
      getFeet: () => ({ x: 10.5, y: 73, z: 10.5 }),
      getBlock: makeWorld(),
      hands: { walk: async p => { walked.push(p); return true } },
      operations: { food: { preview: () => ({ ready: false, code: 'HUNGER_FULL' }), eat: async () => {}, snapshot: () => ({ hunger: 20 }) } }
    },
    record: { nether: { gate: null }, recovery: null },
    dim: 'overworld',
    shared,
    now: () => 2000,
    runtime: {
      raw: () => ({ health: 9.8, connectionId: 'c1', dimension: 'overworld', lifecycle: { deathId: 0 } }),
      inventory: () => ({ known: true, items: [{ slot: 0, name: 'minecraft:cooked_beef', count: 4 }] }),
      hostiles: () => [],
      travel: () => ({ retreatFromHostiles: async () => {} })
    },
    threatened: () => false,
    supplies: { acquire: async () => ({ done: false, reason: 'acquire' }) },
    nether: async () => ({ phase: 'working', reason: 'nether' }),
    recover: async () => ({ done: false, reason: 'recover' })
  })
  assert.equal(walked.length, 1)
  assert.notEqual(out.reason, WAIT)
})

test('findSafeEscapeCells excludes lava-adjacent cells and inFireHazard detects fire and magma', () => {
  const getBlock = makeWorld({
    '0,73,0': blockOf('minecraft:fire'),
    '2,72,0': blockOf('minecraft:lava', 'empty')
  })
  assert.equal(inFireHazard(getBlock, { x: 0.5, y: 73, z: 0.5 }), true)
  const cells = findSafeEscapeCells(getBlock, { x: 0.5, y: 73, z: 0.5 }, { radius: 2, inFire: true })
  assert.ok(cells.length > 0)
  assert.ok(cells.every(p => !(Math.abs(p.x - 2) <= 1 && Math.abs(p.z - 0) <= 1)), 'never pick a cell adjacent to lava')

  const magmaWorld = makeWorld({ '0,72,0': solid('minecraft:magma') })
  assert.equal(inFireHazard(magmaWorld, { x: 0.5, y: 73, z: 0.5 }), true)
})

test('originFireEscape allows stepping out of origin fire only and never exempts lava', () => {
  const HAZARD = /(?:lava|fire|cactus|magma|campfire|sweet_berry_bush|powder_snow|cobweb|wither_rose|pointed_dripstone)/
  const makeGeo = map => ({ x, y, z }) => map[`${x},${y},${z}`] ?? { name: 'air', shapes: [], waterloggedSolid: false }
  const fireEsc = originFireEscape({
    roundedOrigin: { x: 0.5, y: 73, z: 0.5 },
    geometryBlockAt: makeGeo({ '0,73,0': { name: 'fire', shapes: [], waterloggedSolid: false } }),
    world: { getBlock: () => null },
    HALF_WIDTH: 0.3,
    HEIGHT: 1.8,
    EPSILON: 1e-4,
    HAZARD,
    wallSkin: () => 1e-4
  })
  assert.ok(fireEsc)
  assert.equal(fireEsc.stepFree({ x: 0.9, y: 73, z: 0.5 }), true)
  assert.equal(fireEsc.stepFree({ x: 1.5, y: 73, z: 0.5 }), true)

  const lavaEsc = originFireEscape({
    roundedOrigin: { x: 0.5, y: 73, z: 0.5 },
    geometryBlockAt: makeGeo({ '0,73,0': { name: 'lava', shapes: [], waterloggedSolid: false } }),
    world: { getBlock: () => null },
    HALF_WIDTH: 0.3,
    HEIGHT: 1.8,
    EPSILON: 1e-4,
    HAZARD,
    wallSkin: () => 1e-4
  })
  assert.equal(lavaEsc, null)
})

test('dragon-expedition guard does not abort an in-progress recovery step on repeated burn ticks', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'player-expedition-burn-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const raw = {
    profile: 'bot', realm: { id: 'test' }, connectionId: 'a', startedAt: 't', dimension: 'nether',
    health: 10.8, phase: 'spawned', lifecycle: { deathId: 0 }, inventory: { known: true, items: [] }
  }
  const state = createDragonState({ root, shared: {}, getState: () => raw })
  let begin, release
  const started = new Promise(resolve => { begin = resolve })
  const hold = new Promise(resolve => { release = resolve })
  const stops = []
  let aborted = false
  const job = createDragonExpedition({
    state,
    raw: () => raw,
    active: () => true,
    legacyNeeded: () => false,
    legacyBusy: () => false,
    legacyIdle: () => true,
    stopLegacy: (reason, why) => stops.push({ reason, why }),
    lifeKey: () => [raw.connectionId, raw.dimension, raw.lifecycle.deathId].join('/'),
    loading: () => false,
    run: async (_record, signal, recoverHealth) => {
      assert.equal(recoverHealth, true)
      begin()
      await hold
      aborted = signal.aborted
      return { phase: 'recovering', reason: 'escaped' }
    }
  })
  job.tick()
  await started
  // Burn tick drops health from 10.8 -> 9.8 while already running a recovery step.
  raw.health = 9.8
  job.guard()
  assert.equal(stops.length, 0)
  release()
  await job.settled()
  assert.equal(aborted, false)
})

// Live 2026-12-08 11:40-12:24 JST: the health wait stood inside the overworld gate (15462, 72, 11654); every meal's
// swap there timed out 「持ち替え結果を確認できませんでした」 for over half an hour, again after a rejoin.
test('in the overworld the health wait steps out of a portal before eating', async () => {
  const walked = [], calls = []
  const getBlock = (x, y, z) => {
    if (y <= 71) return solid('minecraft:grass_block')
    if (x === 15462 && z >= 11654 && z <= 11655 && y >= 72 && y <= 74) return blockOf('minecraft:portal')
    if ((x === 15462 && (z === 11653 || z === 11656)) && y >= 71 && y <= 75) return solid('minecraft:obsidian')
    return air()
  }
  const out = await heal({
    ctx: {
      getFeet: () => ({ x: 15462.5, y: 72, z: 11654.6 }),
      getBlock,
      hands: { walk: async p => { walked.push(p); return true } },
      operations: { food: { preview: () => ({ ready: true }), eat: async () => { calls.push('eat') }, snapshot: () => ({ hunger: 16 }) } }
    },
    record: { nether: { gate: { x: 1932, y: 73, z: 1456 } }, recovery: null },
    dim: 'overworld',
    shared: { playerWanted: true, botMode: 'player' },
    now: () => 1000000,
    runtime: {
      raw: () => ({ health: 10, dimension: 'overworld' }),
      inventory: () => ({ known: true, items: [{ slot: 11, name: 'minecraft:cooked_chicken', count: 1 }] }),
      hostiles: () => [],
      travel: () => ({ retreatFromHostiles: async () => { calls.push('retreat') } })
    },
    threatened: () => false,
    supplies: { acquire: async () => ({ done: false, reason: 'acquire' }) },
    nether: async () => { calls.push('nether'); return { phase: 'working', reason: 'nether' } },
    recover: async () => ({ done: false, reason: 'recover' })
  })
  assert.equal(walked.length, 1, out.reason)
  assert.ok(Math.hypot(Math.floor(walked[0].x) - 15462, Math.floor(walked[0].z) - 11654) >= 2, JSON.stringify(walked[0]))
  assert.deepEqual(calls, [], 'no meal inside the gate')
  assert.match(out.reason, /ゲートの外/)
})

// Live 2026-12-08 22:57:28 JST, nether (1938, 75, 1464): the body test saw fire at Y75 under feet read at 75.99999,
// this test rounded the feet up to Y76 and saw none, and the fire step was skipped (no_known_escape_origin).
test('inFireHazard counts a fire just under feet that touch its cell, and not one a block lower', () => {
  const getBlock = makeWorld({ '0,75,0': blockOf('minecraft:fire'), '0,74,0': solid() })
  assert.equal(inFireHazard(getBlock, { x: 0.5, y: 75.99999, z: 0.5 }), true)
  assert.equal(inFireHazard(getBlock, { x: 0.5, y: 76, z: 0.5 }), true)
  const lower = makeWorld({ '0,74,0': blockOf('minecraft:fire'), '0,73,0': solid() })
  assert.equal(inFireHazard(lower, { x: 0.5, y: 76, z: 0.5 }), false)
})
