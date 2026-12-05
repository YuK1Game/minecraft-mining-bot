'use strict'

// Reproducible, connection-free comparison of the complete ranked fishing
// results before and after R5. Run: node scripts/benchmark-fishing.js
// Requires the baseline Git commit and the installed project dependencies.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const Module = require('node:module')
const { execFileSync } = require('node:child_process')
const { createHash } = require('node:crypto')
const { performance } = require('node:perf_hooks')

const root = path.resolve(__dirname, '..')
const base = '7da885159bcdb491c2d7a50ecc8f2363049acd02'
const sourcePath = 'src/modes/fishing/fishing-spot.js'
const baseline = new Module(path.join(root, sourcePath), module)
baseline.filename = path.join(root, sourcePath)
baseline.paths = Module._nodeModulePaths(path.dirname(baseline.filename))
baseline._compile(execFileSync('git', ['show', `${base}:${sourcePath}`], { cwd: root, encoding: 'utf8' }), baseline.filename)
const { findFishingSpotsAsync } = require(path.join(root, 'src/modes/fishing/fishing-search'))
const { createTerrainObservers } = require(path.join(root, 'src/host/terrain-observer'))

const AIR = { known: true, name: 'minecraft:air', boundingBox: 'empty' }
const GROUND = { known: true, name: 'minecraft:grass_block', boundingBox: 'block' }
const WATER = { known: true, name: 'minecraft:water', boundingBox: 'empty', properties: { liquid_depth: 0 } }
const options = { origin: { x: 0, y: 64, z: 0 }, feet: { x: 1.5, y: 64, z: 0.5 } }
const rounded = value => Number(value.toFixed(3))
const median = rows => [...rows].sort((a, b) => a - b)[Math.floor(rows.length / 2)]
const cpuMs = before => { const usage = process.cpuUsage(before); return rounded((usage.user + usage.system) / 1000) }

async function measure (scene, run) {
  let reads = 0
  const observer = createTerrainObservers({ epoch: () => 1, version: () => 1 })
  const getBlock = (x, y, z) => {
    reads++
    observer.read(Math.floor(x / 16), Math.floor(y / 16), Math.floor(z / 16))
    const wet = scene === 'shore' ? x >= 4 : scene === 'lake' ? x >= -19 && x <= 19 && z >= -19 && z <= 19 : Math.abs(x - 4) <= 1 && Math.abs(z) <= 1
    return y === 63 && wet ? WATER : y <= 63 ? GROUND : AIR
  }
  const world = { getBlock, revision: () => 1, observeTerrain: observer.observe }
  let cpu = process.cpuUsage(), start = performance.now()
  const before = baseline.exports.findFishingSpots(getBlock, options)
  const old = { blockReads: reads, elapsedMs: rounded(performance.now() - start), cpuMs: cpuMs(cpu), spots: before.length }

  reads = 0
  let pauses = 0, sliceStart = performance.now()
  const slices = []
  const pause = async () => {
    slices.push(performance.now() - sliceStart)
    pauses++
    await new Promise(resolve => setImmediate(resolve))
    sliceStart = performance.now()
  }
  cpu = process.cpuUsage(); start = performance.now(); sliceStart = start
  const after = await findFishingSpotsAsync(getBlock, { ...options, world, pause })
  const ended = performance.now()
  slices.push(ended - sliceStart)
  const cold = { blockReads: reads, elapsedMs: rounded(ended - start), cpuMs: cpuMs(cpu), spots: after?.length, pauses, maxActiveSliceMs: rounded(Math.max(...slices)) }
  assert.deepEqual(after, before, `${scene} run ${run}: every ordered candidate must match the original search`)

  reads = 0; cpu = process.cpuUsage(); start = performance.now()
  const cached = await findFishingSpotsAsync(getBlock, { ...options, world })
  const hit = { blockReads: reads, elapsedMs: rounded(performance.now() - start), cpuMs: cpuMs(cpu), spots: cached?.length }
  assert.deepEqual(cached, before, `${scene} run ${run}: cached ranking must match the original search`)
  assert.equal(hit.blockReads, 0)
  return { scene, run, old, cold, cached: hit, allRankedCandidatesEqual: true }
}

;(async () => {
  const runs = []
  for (const scene of ['pond', 'shore', 'lake']) for (let run = 1; run <= 3; run++) runs.push(await measure(scene, run))
  const summaries = ['pond', 'shore', 'lake'].map(scene => {
    const rows = runs.filter(row => row.scene === scene)
    return { scene, allRankedCandidatesEqual: rows.every(row => row.allRankedCandidatesEqual), oldReads: rows[0].old.blockReads, coldReads: rows[0].cold.blockReads, cachedReads: rows[0].cached.blockReads, oldMedianMs: median(rows.map(row => row.old.elapsedMs)), coldMedianMs: median(rows.map(row => row.cold.elapsedMs)), cachedMedianMs: median(rows.map(row => row.cached.elapsedMs)), maxActiveSliceMs: Math.max(...rows.map(row => row.cold.maxActiveSliceMs)) }
  })
  const result = {
    measuredAt: new Date().toISOString(), baselineCommit: base, node: process.version, platform: `${os.platform()} ${os.arch()}`, cpu: os.cpus()[0]?.model,
    methodology: 'Three serial runs per synthetic received-world shape. Production old synchronous search is loaded from git; production new asynchronous search and terrain observer are used unchanged. Complete ordered arrays are compared with deepStrictEqual. Default radii (base 20, local 16), height 6. Each cold run uses a fresh world object, then one cache hit. No Realm connection or Windows measurement. Timings can include GC and other host load; 4ms is a cooperative target, not a hard deadline. Active slices exclude setImmediate waiting.',
    shapes: { pond: '3x3 water at x=3..5,z=-1..1,y=63', shore: 'water for x>=4,y=63', lake: '39x39 water at x=-19..19,z=-19..19,y=63' },
    modifiedSources: Object.fromEntries(['src/modes/fishing/fishing-spot.js', 'src/modes/fishing/fishing-search.js'].map(file => [file, createHash('sha256').update(fs.readFileSync(path.join(root, file))).digest('hex')])),
    summaries, runs
  }
  const destination = path.join(root, '.local', 'benchmarks', 'fishing.json')
  fs.mkdirSync(path.dirname(destination), { recursive: true })
  fs.writeFileSync(destination, `${JSON.stringify(result, null, 2)}\n`)
  console.log(JSON.stringify({ destination, summaries }, null, 2))
})().catch(error => { console.error(error); process.exitCode = 1 })
