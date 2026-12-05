'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createTerrainObservers } = require('../src/host/terrain-observer')
const { findFishingSpots } = require('../src/modes/fishing/fishing-spot')
const { findFishingSpotsAsync } = require('../src/modes/fishing/fishing-search')

const AIR = { known: true, name: 'minecraft:air', boundingBox: 'empty' }
const GROUND = { known: true, name: 'minecraft:grass_block', boundingBox: 'block' }
const WATER = { known: true, name: 'minecraft:water', boundingBox: 'empty', properties: { liquid_depth: 0 } }
const LAVA = { known: true, name: 'minecraft:lava', boundingBox: 'empty' }
const section = p => [p.x, p.y, p.z].map(n => Math.floor(n / 16)).join(',')
const key = p => [p.x, p.y, p.z].join(',')

function fixture () {
  let revision = 1, epoch = 1, reads = 0
  const versions = new Map(), blocks = new Map(), perCell = new Map()
  const observers = createTerrainObservers({ epoch: () => epoch, version: id => versions.get(id) ?? 0 })
  const getBlock = (x, y, z) => {
    const p = { x, y, z }, id = key(p)
    reads++; perCell.set(id, (perCell.get(id) ?? 0) + 1)
    observers.read(Math.floor(x / 16), Math.floor(y / 16), Math.floor(z / 16))
    return blocks.get(id) ?? (y === 63 && x >= 3 && x <= 5 && z >= -1 && z <= 1 ? WATER : y <= 63 ? GROUND : AIR)
  }
  const world = { getBlock, revision: () => revision, observeTerrain: observers.observe }
  const options = { world, origin: { x: 0, y: 64, z: 0 }, feet: { x: 1.5, y: 64, z: 0.5 }, baseRadius: 8, localRadius: 8, height: 2 }
  const update = (p, block) => { blocks.set(key(p), block); revision++; versions.set(section(p), (versions.get(section(p)) ?? 0) + 1) }
  return { world, getBlock, options, perCell, update, reads: () => reads, reset: () => { epoch++; revision++ } }
}

test('cooperative fishing search keeps the full ranked result and reads each terrain cell only once', async () => {
  const f = fixture()
  let turns = 0, clock = 0
  const out = await findFishingSpotsAsync(f.getBlock, { ...f.options, clock: () => ++clock, sliceMs: 4, pause: async () => { turns++; await new Promise(resolve => setImmediate(resolve)) } })
  assert.ok(turns > 1, 'the event loop gets control before a complete search returns')
  assert.ok(out.length > 0)
  assert.equal(Math.max(...f.perCell.values()), 1, 'shared sight/stand/water probes reuse the same received cell')
  assert.ok(out[0].nearBase)
  assert.equal(out[0].area, 9)
  assert.deepEqual(out, findFishingSpots(f.getBlock, f.options), 'sync compatibility and async execution retain every candidate and tie-breaker')
})

test('cached fishing geometry rechecks enemies and failed stands without scanning terrain again', async () => {
  const f = fixture()
  const first = await findFishingSpotsAsync(f.getBlock, f.options)
  const before = f.reads(), skipped = new Set([key(first[0].stand)])
  const enemy = { hostile: true, alive: true, position: { x: first[0].stand.x - 7, y: first[0].stand.y, z: first[0].stand.z } }
  const next = await findFishingSpotsAsync(f.getBlock, { ...f.options, rested: { resting: p => skipped.has(key(p)) }, entities: () => [enemy] })
  assert.equal(f.reads(), before)
  assert.ok(next.length > 0)
  assert.ok(next.every(row => !skipped.has(key(row.stand))))
  assert.ok(next.every(row => Math.hypot(row.stand.x + 0.5 - enemy.position.x, row.stand.y - enemy.position.y, row.stand.z + 0.5 - enemy.position.z) > 8))
})

test('a relevant terrain receipt during a search discards the mixed observation and allows a fresh search', async () => {
  const f = fixture()
  let clock = 0, changed = false
  const out = await findFishingSpotsAsync(f.getBlock, { ...f.options, clock: () => ++clock, sliceMs: 1, pause: async () => {
    if (!changed) { changed = true; f.update({ x: -8, y: 63, z: -8 }, LAVA) }
  } })
  assert.equal(out, null)
  const fresh = await findFishingSpotsAsync(f.getBlock, f.options)
  assert.ok(fresh.length > 0, 'invalidation does not become a no-spot result or a cooldown')
})

test('cached fishing geometry expires after its shore changes and after a world reset', async () => {
  const f = fixture()
  const first = await findFishingSpotsAsync(f.getBlock, f.options)
  const stand = first[0].stand, before = f.reads()
  f.update({ ...stand, y: stand.y - 1 }, LAVA)
  const next = await findFishingSpotsAsync(f.getBlock, f.options)
  assert.ok(f.reads() > before)
  assert.ok(next.every(row => key(row.stand) !== key(stand)))
  const beforeReset = f.reads()
  f.reset()
  await findFishingSpotsAsync(f.getBlock, f.options)
  assert.ok(f.reads() > beforeReset)
})

test('unrelated terrain packets do not invalidate a witnessed fishing search', async () => {
  const f = fixture()
  const first = await findFishingSpotsAsync(f.getBlock, f.options), before = f.reads()
  f.update({ x: 1000, y: 63, z: 1000 }, LAVA)
  assert.deepEqual(await findFishingSpotsAsync(f.getBlock, f.options), first)
  assert.equal(f.reads(), before)
})

test('a previously unknown water cell is reconsidered when its section is received', async () => {
  const f = fixture(), water = { x: 4, y: 63, z: 0 }
  f.update(water, { known: false, name: null })
  const first = await findFishingSpotsAsync(f.getBlock, f.options), before = f.reads()
  assert.ok(first.every(row => row.area < 9))
  f.update(water, WATER)
  const next = await findFishingSpotsAsync(f.getBlock, f.options)
  assert.ok(f.reads() > before)
  assert.equal(next[0].area, 9)
})

test('cancellation stops a fishing search before more terrain reads and never caches the unfinished result', async () => {
  const f = fixture()
  let cancelled = false, atCancel = 0, clock = 0
  const out = await findFishingSpotsAsync(f.getBlock, { ...f.options, cancelled: () => cancelled, clock: () => ++clock, sliceMs: 1, pause: async () => { cancelled = true; atCancel = f.reads() } })
  assert.equal(out, null)
  assert.equal(f.reads(), atCancel)
  const before = f.reads()
  assert.ok((await findFishingSpotsAsync(f.getBlock, f.options)).length > 0)
  assert.ok(f.reads() > before)
})

test('enemies received while the search yields are applied before returning a fishing stand', async () => {
  const f = fixture()
  let enemies = [], clock = 0
  const enemy = { hostile: true, alive: true, position: { x: 0, y: 64, z: 0 } }
  const out = await findFishingSpotsAsync(f.getBlock, { ...f.options, entities: () => enemies, clock: () => ++clock, sliceMs: 4, pause: async () => { enemies = [enemy] } })
  assert.ok(out.every(row => Math.hypot(row.stand.x + 0.5, row.stand.y - 64, row.stand.z + 0.5) > 8))
})
