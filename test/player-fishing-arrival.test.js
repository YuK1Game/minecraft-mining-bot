'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { tryFishing } = require('../src/modes/fishing/fishing-step')

function fixture () {
  let feet = { x: -50.5, y: 64, z: 0.5 }, cancelled = false
  let items = [{ slot: 0, name: 'minecraft:fishing_rod', count: 1 }], entities = []
  const calls = { trips: 0, walks: 0, approaches: 0, casts: 0, reels: 0 }
  const origin = { x: 0, y: 64, z: 0 }
  const ctx = {
    shared: { playerChestMemory: { seen: new Map() } }, memory: {}, cancelled: () => cancelled,
    getFeet: () => feet,
    getBlock: (x, y, z) => y === 63 && Math.abs(x - 4) <= 1 && Math.abs(z) <= 1
      ? { known: true, name: 'minecraft:water', boundingBox: 'empty', properties: { liquid_depth: 0 } }
      : { known: true, name: y <= 63 ? 'minecraft:grass_block' : 'minecraft:air', boundingBox: y <= 63 ? 'block' : 'empty' },
    runtime: { raw: () => ({ dimension: 'overworld' }), inventory: () => ({ known: true, items }) },
    hands: {
      walk: async target => { calls.walks++; feet = target; return true },
      approach: async () => { calls.approaches++; return false }
    },
    travelTo: async ({ destination }) => { calls.trips++; feet = { x: destination.x - 19.5, y: 64, z: destination.z + 0.5 }; return { phase: 'arrived' } },
    operations: {
      inventory: { equip: async slot => ({ phase: 'completed', slot }) },
      interactions: { useDragonItem: async ({ position }) => {
        if (position) {
          calls.casts++
          entities = [{ runtimeId: 'hook', entityType: 'minecraft:fishing_hook', alive: true, position: { x: position.x + 0.5, y: position.y + 0.9, z: position.z + 0.5 }, lastEvent: { event: 'fish_hook_hook', data: 0, time: 'bite' } }]
        } else { calls.reels++; entities = []; items = [...items, { slot: 1, name: 'minecraft:cod', count: 1 }] }
      } },
      perception: { entities: () => entities }, quarry: { travelStatus: () => ({ busy: false }) }
    }
  }
  return { ctx, calls, run: () => tryFishing(ctx, { origin, items }), cancel: () => { cancelled = true } }
}

test('fishing finishes a 20m coarse arrival with a local walk and confirms its catch', async () => {
  const f = fixture()
  const out = await f.run()
  assert.equal(f.calls.trips, 1)
  assert.equal(f.calls.walks, 1)
  assert.equal(f.calls.casts, 1)
  assert.equal(out.result.code, 'FISHING_CAUGHT')
  assert.equal(out.result.progress.fish, 1)
  assert.equal(Object.keys(f.ctx.shared.cellFailures ?? {}).length > 0, false)
})

test('the stronghold food trip tries a nearby shore without another wide trip out of the doorway', async () => {
  const f = fixture()
  await f.ctx.travelTo({ destination: { x: -7, z: 0 } })
  f.calls.trips = 0
  f.ctx.shared.dragonSurfaceTrip = true
  f.ctx.hands.block = f.ctx.getBlock
  const result = await f.run()
  assert.equal(f.calls.trips, 0)
  assert.equal(f.calls.walks, 1)
  assert.equal(result.result.code, 'FISHING_CAUGHT')
})

test('a shore under cover hands off within ten blocks and verifies the catch after the final walk', async () => {
  const f = fixture()
  const trip = f.ctx.travelTo
  f.ctx.travelTo = async (args, options) => {
    assert.equal(options.until(), false)
    await trip({ destination: { ...args.destination, x: args.destination.x + 12 } })
    assert.equal(options.until(), true)
    assert.equal(f.calls.casts, 0)
    return { phase: 'cancelled', ended: 'found' }
  }
  const result = await f.run()
  assert.equal(f.calls.walks, 1)
  assert.equal(result.result.code, 'FISHING_CAUGHT')
})

test('fishing does not continue or blacklist its stand when cancelled during the long trip', async () => {
  const f = fixture()
  const trip = f.ctx.travelTo
  f.ctx.travelTo = async args => { await trip(args); f.cancel() }
  await f.run()
  assert.equal(f.calls.walks + f.calls.approaches + f.calls.casts, 0)
  assert.equal(Object.keys(f.ctx.shared.cellFailures ?? {}).length > 0, false)
})

test('fishing still refuses a local movement success without actually reaching casting position', async () => {
  const f = fixture()
  f.ctx.hands.walk = async () => { f.calls.walks++; return true }
  const out = await f.run()
  assert.equal(f.calls.walks, 1)
  assert.equal(f.calls.approaches, 1)
  assert.equal(f.calls.casts, 0)
  assert.equal(out.result.code, 'FISHING_SPOT_UNREACHABLE')
})

test('a shore changed during the approach is rechecked before casting without blacklisting it', async () => {
  const f = fixture(), read = f.ctx.getBlock, walk = f.ctx.hands.walk
  let damaged = null
  f.ctx.getBlock = (x, y, z) => damaged && x === damaged.x && y === damaged.y && z === damaged.z
    ? { known: true, name: 'minecraft:lava', boundingBox: 'empty' } : read(x, y, z)
  f.ctx.hands.walk = async target => {
    await walk(target)
    damaged = { x: Math.floor(target.x), y: target.y - 1, z: Math.floor(target.z) }
    return true
  }
  const out = await f.run()
  assert.equal(out.result.code, 'FISHING_SPOT_CHANGED')
  assert.equal(f.calls.casts, 0)
  assert.equal(Object.keys(f.ctx.shared.cellFailures ?? {}).length > 0, false)
})

test('2026-12-31 16:03 JST: no string is spent on a rod where no water can be fished', async () => {
  for (const pond of [false, true]) {
    const f = fixture(), asked = [], block = f.ctx.getBlock
    const items = [{ slot: 0, name: 'minecraft:string', count: 2 }, { slot: 1, name: 'minecraft:stick', count: 3 }]
    if (!pond) {
      f.ctx.getBlock = (x, y, z) => {
        const b = block(x, y, z)
        return b.name === 'minecraft:water' ? { known: true, name: 'minecraft:grass_block', boundingBox: 'block' } : b
      }
    }
    f.ctx.runtime.inventory = () => ({ known: true, items })
    f.ctx.supplies = { acquire: async name => { asked.push(name); return { done: false, reason: 'craft' } } }
    const out = await tryFishing(f.ctx, { origin: { x: 0, y: 64, z: 0 }, items })
    assert.deepEqual(asked, pond ? ['fishing_rod'] : [])
    assert.equal(out === null, !pond)
  }
})
