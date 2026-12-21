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
  assert.equal(out, null)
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

test('expedition confirms a ring from received terrain before throwing another eye or entering', async () => {
  const { ctx } = scene()
  const state = { departed: true, triangulated: true, destination: { x: -16, z: 15 } }
  const result = await createDragonStronghold(ctx).step({ stage: 'stronghold', stronghold: state })
  assert.deepEqual(state.portal, origin)
  assert.equal(result.ready, undefined)
  assert.equal(state.prepared, undefined)
  assert.equal(state.surface, undefined)
})
