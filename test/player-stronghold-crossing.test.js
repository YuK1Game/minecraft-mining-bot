'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { observedScope } = require('../src/movement/server-position-verifier')
const { createDragonStronghold } = require('../src/modes/dragon-stronghold')
const { crossWater, crossing } = require('../src/modes/stronghold/water-crossing')

const goal = { x: 250, z: 420 }
const key = (x, y, z) => [x, y, z].join(',')
function lake (width = 24, high = 0) {
  const raw = { phase: 'spawned', health: 20, dimension: 'overworld', profile: 'p', realm: { id: 'r' },
    connectionId: 's', startedAt: 'start', runtimeEntityId: '12', lifecycle: { deathId: 0 } }
  const edits = new Map(), placed = [], moves = [], trips = [], logs = []
  let feet = { x: 0.5, y: 63 + high, z: -1.5 }
  const rows = [{ name: 'minecraft:dirt', count: 55, slot: 1 }, { name: 'minecraft:cobblestone', count: 64, slot: 2 },
    { name: 'minecraft:ender_eye', count: 13, slot: 3 }]
  const block = name => ({ known: true, name: 'minecraft:' + name, boundingBox: /^(air|water)$/.test(name) ? 'empty' : 'block' })
  const getBlock = (x, y, z) => edits.get(key(x, y, z)) ?? block(y >= 63 + high ? 'air'
    : z >= 1 && z <= width ? (y > 62 ? 'air' : 'water') : 'stone')
  const memory = { stage: 'stronghold', stronghold: { kitReady: true, departed: true, triangulated: true, destination: goal } }
  const ctx = {
    memory, shared: { dragonSurfaceTrip: true }, cancelled: () => false, log: line => logs.push(line),
    getFeet: () => feet, where: () => ({ ...feet, y: feet.y + 1.62 }), getBlock,
    cells: () => new Map([['bank', { x: 0, y: 63 + high, z: 0 }]]),
    operations: { quarry: { travelStatus: () => ({ busy: false }) }, food: { snapshot: () => ({ hunger: 20 }) } },
    runtime: { raw: () => raw, mineState: () => raw, hostiles: () => [], inventory: () => ({ known: true, items: rows }),
      mineConfirmPosition: async (point, options) => ({ serverConfirmed: true, scope: observedScope(raw), kind: 'server_position_volume',
        radius: options.radius, feet: point, requestId: 'proof', receivedAt: Date.now() }) },
    hands: {
      fill: () => rows[0].count + rows[1].count,
      walk: async p => { moves.push(p); feet = { ...p }; return true },
      bridge: async (p, from) => {
        assert.equal(from.z, p.z - 1)
        assert.equal(from.y, p.y + 1)
        assert.equal(Math.floor(feet.z), from.z)
        assert.equal(getBlock(p.x, p.y, p.z).name, high ? 'minecraft:air' : 'minecraft:water')
        edits.set(key(p.x, p.y, p.z), block('dirt'))
        rows[0].count--
        placed.push(p)
        return true
      }
    },
    travelTo: async ({ destination }) => { trips.push(destination); return { ended: 'stalled', phase: 'stopped', busy: false } }
  }
  return { ctx, placed, moves, rows, raw, trips, logs, edits, block, scope: observedScope(raw) }
}

test('a verified stall on a lake uses normal placement, received material spend and walks to the dry far shore', async () => {
  for (const high of [0, 1]) {
    const w = lake(24, high)
    const dragon = createDragonStronghold(w.ctx)
    await dragon.step(w.ctx.memory)
    if (!w.placed.length) await dragon.step(w.ctx.memory)
    assert.equal(w.placed.length, 24, w.logs.join('\n'))
    assert.equal(w.moves.at(-1).z, 25.5)
    assert.equal(w.rows[0].count, 31)
    assert.equal(w.rows[1].count, 64)
    assert.deepEqual(w.ctx.memory.stronghold.destination, goal)
    assert.equal(w.ctx.memory.stronghold.surface, undefined)
  }
})

test('no crossing without a continuous received surface, headroom, an ordinary far shore and a reserved stack', () => {
  for (const reason of ['ok', 'unknown', 'lava', 'ceiling', 'protected', 'unsupported', 'reserved', 'tooWide', 'tooFew', 'wrongWay']) {
    const w = lake(reason === 'tooWide' ? 70 : 20)
    if (reason === 'unknown') w.edits.set('0,62,10', { known: false })
    if (reason === 'lava') w.edits.set('1,62,11', w.block('lava'))
    if (reason === 'ceiling') w.edits.set('0,64,14', w.block('stone'))
    if (reason === 'protected') w.edits.set('0,62,6', { ...w.block('water'), protected: true })
    if (reason === 'unsupported') w.edits.set('0,62,21', { known: false })
    if (reason === 'reserved') w.ctx.memory.early = { waterguard: { carry: { keep: { dirt: 2 } } } }
    if (reason === 'tooFew') w.rows[0].count = 19
    const path = crossing(w.ctx, reason === 'wrongWay' ? { x: 0, z: -200 } : goal)
    assert.equal(!!path, reason === 'ok', reason)
  }
})

test('a missing receipt, cancellation, new life, new hazard or nearby threat cannot advance onto the water', async () => {
  for (const reason of ['noProof', 'staleWalk', 'noSpend', 'noBlock', 'uncertain', 'threat', 'cancelled', 'changed', 'busy', 'otherMode', 'noThreatData', 'unobservedEnemy', 'lavaAfterWalk']) {
    const w = lake(12), { ctx, raw, rows } = w
    const bridge = ctx.hands.bridge
    ctx.sleep = async () => {}
    if (reason === 'noProof') ctx.runtime.mineConfirmPosition = async () => null
    if (reason === 'staleWalk') ctx.hands.walk = async () => true
    if (reason === 'noSpend') ctx.hands.bridge = async (...args) => { await bridge(...args); rows[0].count++; return true }
    if (reason === 'noBlock') ctx.hands.bridge = async () => { rows[0].count--; return true }
    if (reason === 'uncertain') ctx.shared.inventoryUncertain = true
    if (reason === 'threat') ctx.runtime.hostiles = () => [{ position: { x: 1, y: 63, z: 2 } }]
    if (reason === 'noThreatData') ctx.runtime.hostiles = () => null
    if (reason === 'unobservedEnemy') ctx.runtime.hostiles = () => [{ positionKnown: false }]
    if (reason === 'lavaAfterWalk') {
      const walk = ctx.hands.walk
      ctx.hands.walk = async p => { w.edits.set('0,62,1', w.block('lava')); return walk(p) }
    }
    if (reason === 'cancelled') ctx.cancelled = () => true
    if (reason === 'changed') ctx.hands.bridge = async (...args) => { await bridge(...args); raw.lifecycle.deathId++; return true }
    if (reason === 'busy') ctx.operations.quarry.travelStatus = () => ({ busy: true })
    if (reason === 'otherMode') ctx.shared.dragonSurfaceTrip = false
    await crossWater(ctx, goal, w.scope)
    assert.equal(w.moves.some(p => p.z > 1), false, reason)
    assert.ok(w.placed.length <= 1)
    if (!['changed', 'noSpend'].includes(reason)) assert.equal(w.placed.length, 0, reason)
  }
})

test('a later slot receipt allows walking only after the new block and exact debit agree', async () => {
  const w = lake(12)
  const { ctx, rows } = w
  let pending = false, receipts = 0
  const bridge = ctx.hands.bridge, walk = ctx.hands.walk
  ctx.hands.bridge = async (...args) => {
    await bridge(...args)
    rows[0].count++
    pending = true
    return true
  }
  ctx.hands.walk = async p => { assert.equal(pending, false); return walk(p) }
  ctx.sleep = async () => { if (pending) { pending = false; rows[0].count--; receipts++ } }
  assert.equal(await crossWater(ctx, goal, w.scope), true)
  assert.equal(receipts, 12)
})

test('a cobblestone reservation leaves an earlier dirt stack available for the crossing but is never breached', async () => {
  const w = lake(18)
  w.rows[1].count = 112
  w.ctx.memory.early = { waterguard: { carry: { keep: { cobblestone: 95 } } } }
  w.rows[0].count = 17
  assert.equal(crossing(w.ctx, goal), null)
  w.rows[0].count = 55
  assert.equal(await crossWater(w.ctx, goal, w.scope), true)
  assert.equal(w.rows[0].count, 37)
  assert.equal(w.rows[1].count, 112)
})

test('received packed ice shelves two blocks above the water can be connected without breaking the ice', async () => {
  const w = lake(27, 2)
  for (const z of [0, 28]) w.edits.set(key(0, 64, z), w.block('packed_ice'))
  w.ctx.memory.early = { waterguard: { carry: { keep: { cobblestone: 95 } } } }
  w.rows[0].count = 34
  w.rows[1].count = 114
  const destination = { x: 660, z: 280 }
  assert.equal(await crossWater(w.ctx, destination, w.scope), true, w.logs.join('\n'))
  assert.equal(w.placed.length, 27)
  assert.equal(w.rows[0].count, 7)
  assert.equal(w.rows[1].count, 114)
  for (const z of [0, 28]) assert.equal(w.ctx.getBlock(0, 64, z).name, 'minecraft:packed_ice')
})

test('no ice shelf route over unknown, lava, a dry drop, an unstable bank or an excessive fall', () => {
  for (const reason of ['unknown', 'lava', 'air', 'frosted', 'height']) {
    const w = lake(15, reason === 'height' ? 3 : 2)
    if (reason === 'unknown') w.edits.set('0,62,8', { known: false })
    if (reason === 'lava' || reason === 'air') w.edits.set('0,62,8', w.block(reason))
    if (reason === 'frosted') w.edits.set('0,64,16', w.block('frosted_ice'))
    assert.equal(crossing(w.ctx, goal), null, reason)
  }
})

test('a one-cell inlet near the walk does not divert the approach from the actual crossing', () => {
  const w = lake(1)
  w.ctx.getFeet = () => ({ x: 0.5, y: 63, z: -12.5 })
  assert.equal(crossing(w.ctx, goal), null)
})

test('a long search can hand off at the bank after losing ground, never during sustained forward progress', async () => {
  const w = lake(), { ctx } = w
  let now = 1000
  ctx.now = () => now
  ctx.travelTo = async (input, { until }) => {
    assert.equal(typeof until, 'function')
    await ctx.hands.walk({ x: 0.5, y: 63, z: -14.5 })
    assert.equal(until(), false)
    now += 70000
    await ctx.hands.walk({ x: 0.5, y: 63, z: -1.5 })
    assert.equal(until(), false)
    now += 30000
    assert.equal(until(), false)
    now += 55000
    assert.equal(until(), true)
    return { ended: 'found', phase: 'stopped', busy: false }
  }
  await createDragonStronghold(ctx).step(ctx.memory)
  assert.equal(w.placed.length, 24)
  assert.equal(w.moves.at(-1).z, 25.5)
})
