'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { createDragonStronghold } = require('../src/modes/dragon-stronghold')
const { frames, active, cell, center, distance } = require('../src/modes/dragon-stronghold-navigation')
const { observedScope } = require('../src/movement/server-position-verifier')
const { outpost, atSite } = require('../src/modes/stronghold/trip-room')

function arena () {
  const p = { x: 1000, y: -37, z: 600 }
  const s = { kitReady: true, departed: true, portal: p, stair: { entered: true }, bed: { x: p.x - 7, y: p.y - 2, z: p.z + 2 }, spawnAt: Date.now() }
  const memory = { stage: 'stronghold', stronghold: s, end: {} }
  const base = { x: 0, y: 60, z: 0 }, shared = { playerHouse: { origin: base }, dragonSurfaceTrip: true }
  const state = { profile: 'test', realm: { id: 'realm' }, connectionId: 'c', startedAt: 'a', runtimeEntityId: '5', dimension: 'overworld',
    phase: 'spawned', health: 20, lifecycle: { deathId: 0 }, gameRules: { keepinventory: true } }
  let feet = { x: p.x + 3.5, y: p.y - 2, z: p.z + 0.5 }, stopped = false
  const key = p => [p.x, p.y, p.z].join()
  const block = name => ({ known: true, name: 'minecraft:' + name, boundingBox: name === 'air' ? 'empty' : 'block', extra: [], runtimeId: 42 })
  const set = new Map(frames(p).map(q => [key(q), { ...block('end_portal_frame'), properties: { end_portal_eye_bit: 0 } }]))
  set.set(key(s.bed), block('bed'))
  const get = (x, y, z) => {
    const b = set.get(key({ x, y, z }))
    if (b) return b
    const r = Math.max(Math.abs(x - p.x), Math.abs(z - p.z))
    if (y === p.y - 3 || y === p.y - 2 && r === 2) return block('stone_bricks')
    if (y === p.y - 2 && r < 2) return block('lava')
    return block('air')
  }
  const items = [{ name: 'minecraft:ender_eye', slot: 0, count: 13 }, { name: 'minecraft:cobblestone', slot: 1, count: 128 }]
  const placements = [], enters = [], insertions = []
  const interactions = {
    previewHouseBlock: () => ({ ready: true }),
    placeHouseBlock: async ({ position, slot }) => {
      assert.equal(slot, 1)
      assert.equal(get(position.x, position.y, position.z).name, 'minecraft:air')
      assert.ok(Math.max(Math.abs(position.x - p.x), Math.abs(position.z - p.z)) >= 2)
      assert.ok(!frames(p).some(f => f.x === position.x && f.z === position.z))
      placements.push(position)
      set.set(key(position), block('cobblestone'))
      items[1].count--
    },
    useDragonItem: async ({ position, slot }) => {
      assert.equal(slot, 0)
      const f = set.get(key(position))
      assert.equal(f.properties.end_portal_eye_bit, 0)
      assert.ok(feet.y + 1.62 > p.y + 13 / 16)
      insertions.push(position)
      f.properties.end_portal_eye_bit = 1
      items[0].count--
      if (frames(p).every(q => set.get(key(q))?.properties?.end_portal_eye_bit === 1)) for (let x = -1; x <= 1; x++) for (let z = -1; z <= 1; z++) {
        set.set(key({ x: p.x + x, y: p.y, z: p.z + z }), block('end_portal'))
      }
    }
  }
  const ctx = {
    getFeet: () => feet, where: () => ({ ...feet, y: feet.y + 1.62 }), getBlock: get, shared, memory, cancelled: () => stopped,
    supplies: { prepare: async () => ({ done: true }) },
    operations: { quarry: { travelStatus: () => ({ busy: false }) }, food: { snapshot: () => ({ hunger: 20 }) }, interactions },
    runtime: { raw: () => state, inventory: () => ({ known: true, items }), mineState: () => state,
      mineConfirmPosition: async (at, opts) => ({ kind: 'server_position_volume', radius: opts.radius, scope: observedScope(state),
        feet: at, serverConfirmed: true, requestId: 'proof', receivedAt: Date.now() }),
      enterEndPortal: q => { assert.ok(active(get, p)); assert.ok(distance(center(q), feet) <= 2.5); enters.push(q) } },
    hands: { walk: async at => {
      const q = cell(at)
      if (get(q.x, q.y, q.z).name !== 'minecraft:air' || !/stone_bricks|cobblestone/.test(get(q.x, q.y - 1, q.z).name)) return false
      feet = at
      return true
    } }
  }
  const stronghold = createDragonStronghold(ctx)
  return { ctx, p, s, memory, state, set, get, items, placements, enters, insertions, key,
    move: at => { feet = at }, stop: () => { stopped = true }, step: () => stronghold.step(memory), enter: () => stronghold.enter(memory) }
}

test('raised frames use confirmed exterior steps, twelve real uses and nine open cells before entry and a bed-side retry', async () => {
  const f = arena()
  for (let n = 0; n < 40 && !active(f.get, f.p); n++) await f.step()
  assert.equal(f.insertions.length, 12)
  assert.equal(f.items[0].count, 1)
  assert.ok(f.placements.length > 0)
  assert.equal(f.placements.length + f.items[1].count, 128)
  assert.ok(outpost(f.ctx))
  assert.ok((await f.step()).ready)
  f.s.prepared = true
  f.memory.stage = 'end'
  for (let n = 0; n < 12 && !f.enters.length; n++) await f.enter()
  assert.equal(f.enters.length, 1)
  f.move({ x: f.p.x - 7.5, y: f.p.y - 2, z: f.p.z + 2.5 })
  await f.enter()
  assert.equal(f.enters.length, 2)
  assert.equal(f.s.returned, undefined)
  assert.ok(atSite(f.memory, f.ctx.getFeet(), f.ctx.shared.playerHouse.origin))
  f.memory.end.returnAttempt = { sequence: 7 }
  assert.equal(atSite(f.memory, f.ctx.getFeet(), f.ctx.shared.playerHouse.origin), false)
})

test('the twelve-eye travel budget supplies only unfilled frames and keeps every surplus eye', async () => {
  for (const filled of [0, 1, 5, 11]) {
    const f = arena()
    f.items[0].count = 12
    const ready = frames(f.p).slice(0, filled)
    for (const q of ready) f.set.get(f.key(q)).properties.end_portal_eye_bit = 1
    for (let n = 0; n < 45 && !active(f.get, f.p); n++) await f.step()
    assert.ok(active(f.get, f.p))
    assert.equal(f.insertions.length, 12 - filled)
    assert.deepEqual(f.insertions.map(f.key).sort(), frames(f.p).slice(filled).map(f.key).sort())
    assert.equal(f.items[0].count, filled)
    assert.equal((await f.step()).ready, true)
    assert.equal(f.items[0].count, filled)
  }
})

test('unknown ring, missing position receipt, or missing spawn confirmation prevents building the exterior steps', async () => {
  for (const problem of ['ring', 'receipt', 'spawn']) {
    const f = arena()
    if (problem === 'ring') f.set.set(f.key(frames(f.p)[0]), { known: false })
    if (problem === 'receipt') f.ctx.runtime.mineConfirmPosition = async () => null
    if (problem === 'spawn') { f.s.spawnAt = 0; f.ctx.operations.interactions.previewUseBed = () => ({ ready: true }); f.ctx.operations.interactions.useBed = f.stop }
    await f.step()
    assert.equal(f.placements.length, 0)
    assert.equal(f.insertions.length, 0)
    assert.equal(outpost(f.ctx), false)
  }
})
