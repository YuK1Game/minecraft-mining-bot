'use strict'
// Offline only. Compare on two revisions with the same Node version:
// node --expose-gc scripts/benchmark-runtime-throughput.js
// Timings are diagnostic. Stable results and counts matter more than one run.
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { createState } = require('../src/host/state')
const { createEntities } = require('../src/host/entities')
const { createWorkingStateReader } = require('../src/runtime/working-state')
const { createWorld } = require('../src/host/world')
const { planCoarseRouteAsync } = require('../src/travel/coarse-route')
const { createHouseProtection } = require('../src/safety/house-protection')
const { createWorldMapRecorder } = require('../src/host/world-map-recorder')

const median = values => values.sort((a, b) => a - b)[Math.floor(values.length / 2)]
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 16)
async function measure (name, run) {
  const expected = await run()
  const times = [], cpus = [], memory = []
  for (let i = 0; i < 7; i++) {
    global.gc?.()
    const heap = process.memoryUsage().heapUsed, cpu = process.cpuUsage(), started = performance.now()
    const result = await run()
    times.push(performance.now() - started)
    const usage = process.cpuUsage(cpu)
    cpus.push((usage.user + usage.system) / 1000)
    memory.push((process.memoryUsage().heapUsed - heap) / 1024)
    assert.deepEqual(result, expected)
  }
  console.log(JSON.stringify({ name, ...expected, medianMs: +median(times).toFixed(2), medianCpuMs: +median(cpus).toFixed(2), heapDeltaKiB: Math.round(median(memory)) }))
}

function stateReader (actors) {
  const entities = createEntities()
  const state = createState('offline')
  Object.assign(state.state, { phase: 'spawned', position: { x: 0.5, y: 65.62, z: 0.5 }, health: 20 })
  for (let i = 1; i <= actors; i++) {
    entities.applyPacket('add_entity', { entity_type: 'minecraft:zombie', runtime_id: i, unique_id: i, position: { x: i, y: 64, z: 0 } })
  }
  assert.equal(entities.stats().size, actors)
  const stats = entities.stats
  let scans = 0, builds = 0
  const read = createWorkingStateReader({ host: {
    getServerFields: state.snapshotFields, getState () { builds++; return state.snapshot() },
    shared: { inventoryStore: { revision: 1 } }, entities: { ...entities, stats () { scans++; return stats() } }
  } })
  return () => {
    builds = scans = 0
    let sum = 0
    for (let i = 0; i < 5000; i++) sum += read().health
    assert.equal(sum, 100000)
    return { actors, calls: 5000, builds, scans }
  }
}

function receivedTerrain () {
  const blocksByRuntimeId = ['air', 'stone'].map((name, stateId) => ({ stateId, name, boundingBox: stateId ? 'block' : 'empty' }))
  const world = createWorld({ registry: { blocksByRuntimeId, blockStates: blocksByRuntimeId.map(({ name }) => ({ name, states: {} })), handleStartGame () {} } })
  world.applyPacket('start_game', { dimension: 'overworld' })
  const section = (x, y, z, heightmap) => world.applyPacket('subchunk', {
    dimension: 0, cache_enabled: false, origin: { x, y, z },
    entries: [{ dx: 0, dy: 0, dz: 0, result: 'success', payload: Buffer.from([9, 1, y, 1, y === 3 ? 2 : 0]), heightmap_type: 'has_data', heightmap }]
  })
  for (let x = -4; x < 4; x++) for (let z = -4; z < 4; z++) {
    section(x, 3, z); section(x, 4, z); section(x, 5, z)
  }
  assert.equal(world.getBlock(0, 63, 0).name, 'minecraft:stone')
  return { world, section }
}

function route (surfaceOnly) {
  const { world } = receivedTerrain()
  const protect = createHouseProtection(() => null, { includeYardRing: true })
  return async () => {
    let reads = 0
    const start = { x: 0.5, y: 64, z: 0.5 }
    const result = await planCoarseRouteAsync({
      start, goal: { x: 300, z: 100 }, surfaceOnly,
      getBlock (x, y, z) { reads++; return protect(world.getBlock(x, y, z), x, y, z) },
      maxDrop: 1, allowDig: true, maxNodes: 3000, maxRadius: 50, terrainObserver: world.observeTerrain()
    })
    assert.equal(result.expanded, 3000)
    return { reads, expanded: result.expanded, routeDigest: digest(result) }
  }
}

function mapBatch () {
  const { world, section } = receivedTerrain()
  const heightmap = Array.from({ length: 16 }, () => Array(16).fill(16))
  const read = world.getBlock
  let reads = 0, columns = 0
  const recorder = createWorldMapRecorder({
    world: { ...world, getBlock (...xyz) { reads++; return read(...xyz) } },
    store: { set () { columns++; return true } }, realmId: () => 'offline', flushMs: 0, schedule () {}
  })
  return () => {
    reads = columns = 0
    for (let i = 0; i < 24; i++) section(i % 6 - 3, 3, Math.floor(i / 6) - 2, heightmap)
    recorder.drain()
    assert.equal(columns, 24 * 256)
    return { reads, columns }
  }
}

async function main () {
  console.log(process.version)
  for (const count of [0, 128, 512]) await measure('working', stateReader(count))
  await measure('route', route(false))
  await measure('surface-route', route(true))
  await measure('map', mapBatch())
}
main().catch(error => { console.error(error); process.exitCode = 1 })
