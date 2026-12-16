'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createSurface, planCoarseRoute, planCoarseRouteAsync } = require('../src/travel/coarse-route')
const { findTravelPoint } = require('../src/runtime/travel-relay-planner')
const { createRequire } = require('node:module')
const nativeRequire = createRequire(require.resolve('../src/runtime'))

const block = (name, boundingBox = 'block') => ({ known: true, name: 'minecraft:' + name, boundingBox })
const stone = block('stone'), air = block('air', 'empty'), water = block('water', 'empty')
const leaves = block('oak_leaves'), unknown = { known: false }
const flat = (x, y, z) => y < 64 ? stone : y < 96 ? air : unknown

test('a column classifies each required height once and preserves unknown, leaf and water stands', () => {
  const stack = [stone, air, air, water, air, air, leaves, air, air, unknown, air, air]
  for (const leafFloor of [true, false]) {
    const reads = []
    const surface = createSurface((x, y, z) => { reads.push(y); return stack[y] }, { leafFloor })
    const result = surface.stands(-2, 3, 1, 10)
    assert.equal(result.unknown, true)
    assert.deepEqual(result.stands, [
      ...(leafFloor ? [{ y: 7, leaves: true, water: false }] : []),
      { y: 4, leaves: false, water: true }, { y: 1, leaves: false, water: false }
    ])
    assert.equal(new Set(reads).size, reads.length)
    assert.deepEqual(reads, Array.from({ length: 13 }, (_, i) => 12 - i), 'retain the original terrain witness including the upper margin')
    surface.clear()
    reads.length = 0
    assert.deepEqual(surface.stands(-2, 3, 1, 10), result)
    assert.equal(reads.length, 13)
  }
})

test('all successors of one expansion share the same support check without probing a blocked node', async () => {
  for (const blocked of [false, true]) {
    let supports = 0
    const options = {
      start: { x: 0.5, y: 64, z: 0.5 }, goal: { x: 100, z: 0 },
      getBlock (x, y, z) { if (x === 0 && z === 0 && y === 63) supports++; return flat(x, y, z) },
      maxNodes: 1, allowDig: true, blocked: { has: () => blocked }
    }
    const sync = planCoarseRoute(options)
    assert.equal(supports, blocked ? 0 : 1)
    supports = 0
    assert.deepEqual(await planCoarseRouteAsync(options), sync)
    assert.equal(supports, blocked ? 0 : 1)
  }
})

test('the long-trip relay still checks the first 12-step point through movement.previewAsync', async () => {
  const feet = { x: 0.5, y: 64, z: 0.5 }, goal = { x: 300, z: 0 }
  const previews = []
  const rt = {
    require: nativeRequire, allActors: () => [], working: () => ({ phase: 'spawned', position: { ...feet, y: 65.62 }, health: 20 }),
    host: { world: { getBlock: flat }, shared: {}, log () {} },
    movement: { async previewAsync (target, options) {
      options.check()
      previews.push(target)
      return { ready: true }
    } }
  }
  const relay = await findTravelPoint(rt, { travelDangerZones: () => [], travelClock: () => null, inDangerZone: () => false }, feet, goal)
  assert.deepEqual(relay, { x: 12.5, y: 64, z: 0.5 })
  assert.deepEqual(previews, [relay])
})

test('missing terrain discovered between slices invalidates the plan; a new plan sees the receipt', async () => {
  const { createWorld } = require('../src/host/world')
  const blocksByRuntimeId = ['air', 'stone'].map((name, stateId) => ({ name, stateId, boundingBox: stateId ? 'block' : 'empty' }))
  const world = createWorld({ registry: { blocksByRuntimeId, blockStates: blocksByRuntimeId.map(({ name }) => ({ name, states: {} })), handleStartGame () {} } })
  world.applyPacket('start_game', { dimension: 'overworld' })
  const section = (x, y) => world.applyPacket('subchunk', {
    dimension: 0, cache_enabled: false, origin: { x, y, z: 0 },
    entries: [{ dx: 0, dy: 0, dz: 0, result: 'success', payload: Buffer.from([9, 1, y, 1, y === 3 ? 2 : 0]) }]
  })
  section(0, 3); section(0, 4); section(1, 3)
  let queued = false
  const plan = () => planCoarseRouteAsync({
    start: { x: 12.5, y: 64, z: 8.5 }, goal: { x: 27, z: 8 }, arriveM: 1,
    terrainObserver: world.observeTerrain(), sliceMs: 0, maxNodes: 512,
    getBlock (x, y, z) {
      const block = world.getBlock(x, y, z)
      if (!queued && x === 16 && z === 8 && y === 64) {
        assert.equal(block.known, false)
        queued = true
        setImmediate(() => section(1, 4))
      }
      return block
    }
  })
  await assert.rejects(plan(), { code: 'COARSE_ROUTE_STALE' })
  assert.equal(queued, true)
  assert.equal((await plan()).reached, true)
})
