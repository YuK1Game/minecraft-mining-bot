'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { inspect, survey } = require('../src/modes/stronghold/portal-survey')
const { frames } = require('../src/modes/dragon-stronghold-navigation')
const { createDragonStronghold } = require('../src/modes/dragon-stronghold')
const block = { name: 'minecraft:stone', known: true, boundingBox: 'block' }
const unknown = { known: false }
const frame = { name: 'minecraft:end_portal_frame', known: true, boundingBox: 'block' }
const key = p => [p.x, p.y, p.z].join(',')
const origin = { x: -16, y: -31, z: 15 }

function scene () {
  const cells = new Set(frames(origin).map(key))
  const raw = { phase: 'spawned', health: 20, dimension: 'overworld', profile: 'p', realm: { id: 'r' },
    connectionId: 's', startedAt: 'start', runtimeEntityId: '12', lifecycle: { deathId: 0 } }
  const read = (x, y, z) => y === origin.y && cells.has(key({ x, y, z })) ? frame : block
  const ctx = { shared: {}, getBlock: read, getFeet: () => ({ x: -14, y: 72, z: 14 }), cancelled: () => false,
    runtime: { raw: () => raw, mineState: () => raw, mineObserve: async () => {}, inventory: () => ({ known: true,
      items: [{ name: 'minecraft:ender_eye', slot: 0, count: 13 }] }) },
    operations: { quarry: { travelStatus: () => ({ busy: false }) } }, hands: {} }
  return { cells, ctx, raw, read }
}

test('cross-section frame detection needs all twelve received frames and survives negative chunk offsets', () => {
  const { read, cells } = scene()
  const section = { x: -16, y: -32, z: 0 }
  assert.deepEqual(inspect(read, section), origin)
  cells.delete(key(frames(origin)[0]))
  assert.equal(inspect(read, section), null)
  assert.equal(inspect(() => ({ ...frame, known: false }), section), null)
})

test('requests and cancelled reads alone never confirm a ring, and missing terrain has a bounded retry', async () => {
  const { ctx } = scene()
  ctx.getBlock = () => unknown
  let requests = 0
  ctx.runtime.mineObserve = async ({ cells }) => {
    assert.ok(cells.length <= 24)
    requests++
    return { serverConfirmed: true }
  }
  let out
  for (let i = 0; i < 50; i++) { out = await survey(ctx, origin); if (!out?.pending) break }
  assert.deepEqual(out, { exhausted: true })
  assert.ok(requests > 0 && requests <= 21)
  ctx.runtime.mineObserve = () => assert.fail()
  assert.equal(await survey(ctx, { x: 128, z: -80 }), null)
  ctx.cancelled = () => true
  assert.equal(await survey(ctx, origin), null)
})

test('an interrupted observation is dropped even if the next life already sees the portal', async () => {
  const { ctx, raw, read } = scene()
  ctx.getBlock = () => unknown
  ctx.runtime.mineObserve = async () => { raw.lifecycle.deathId++; ctx.getBlock = read }
  assert.equal(await survey(ctx, origin), null)
  assert.deepEqual((await survey(ctx, origin)).portal, origin)
})

test('expedition confirms a ring from received terrain without throwing an eye or entering', async () => {
  const { ctx } = scene()
  const state = { departed: true, triangulated: true, destination: { x: -16, z: 15 } }
  const result = await createDragonStronghold(ctx).step({ stage: 'stronghold', stronghold: state })
  assert.deepEqual(state.portal, origin)
  assert.equal(result.ready, undefined)
  assert.equal(state.prepared, undefined)
  assert.equal(state.surface, undefined)
})

test('a missing observation without receipts expands the search, then a received ring stops it with no eye use', async () => {
  const { ctx, read } = scene()
  const s = { departed: true, kitReady: true, seedGuess: { x: origin.x, z: origin.z } }
  const record = { stage: 'stronghold', stronghold: s }
  ctx.operations.interactions = { useDragonItem: () => assert.fail('navigation must never use an eye') }
  ctx.getBlock = () => unknown
  for (let i = 0; i < 50 && !s.frameSearch; i++) await createDragonStronghold(ctx).step(record)
  const next = s.frameSearch.point
  assert.deepEqual(next, { x: origin.x + 64, z: origin.z - 64 })
  assert.equal(s.portal, undefined)
  ctx.getFeet = () => ({ ...next, y: 72 })
  ctx.getBlock = (x, y, z) => read(x - 64, y, z + 64)
  for (let i = 0; i < 8 && !s.portal; i++) await createDragonStronghold(ctx).step(record)
  assert.deepEqual(s.portal, { ...next, y: origin.y })
  assert.equal(s.frameSearch, undefined)
  assert.equal(s.rays, undefined)
})

test('a change of life during observation cannot advance the saved search point', async () => {
  const { ctx, raw } = scene()
  ctx.getBlock = () => unknown
  ctx.runtime.mineObserve = async () => { raw.lifecycle.deathId++ }
  const s = { departed: true, kitReady: true, seedGuess: { x: origin.x, z: origin.z } }
  await createDragonStronghold(ctx).step({ stage: 'stronghold', stronghold: s })
  assert.equal(s.frameSearch, undefined)
  assert.equal(s.portal, undefined)
})

test('a distant survey that missed unreceived sections retries once after approaching the same candidate', async () => {
  const { ctx, read } = scene()
  const close = ctx.getFeet
  ctx.getFeet = () => ({ x: origin.x + 45, y: 66, z: origin.z })
  ctx.getBlock = () => unknown
  let out
  for (let i = 0; i < 50; i++) {
    out = await survey(ctx, origin, 48)
    if (!out?.pending) break
  }
  assert.deepEqual(out, { exhausted: true })
  ctx.getBlock = read
  assert.deepEqual(await survey(ctx, origin, 48), { exhausted: true })
  ctx.getFeet = close
  assert.deepEqual(await survey(ctx, origin, 48), { portal: origin })
})
