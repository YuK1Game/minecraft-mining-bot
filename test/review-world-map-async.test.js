'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { setImmediate: turn } = require('node:timers/promises')
const { createWorldMapStore, decodeRegion, FILE_BYTES } = require('../src/host/world-map-store')
const { createWorldMapRecorder } = require('../src/host/world-map-recorder')

const cell = (height = 64) => ({ color: 1, height, depth: 0 })
function fixture (hooks = {}) {
  const writes = [], log = []
  let tick, terrain, cleared = 0, unsubscribed = 0
  const syncWrite = () => { throw new Error('unexpected synchronous save') }
  const fsImpl = {
    readFileSync: () => Buffer.alloc(0), mkdirSync: syncWrite, writeFileSync: syncWrite, renameSync: syncWrite,
    promises: {
      mkdir: async () => {},
      writeFile: async (file, bytes) => { writes.push({ file, bytes }) },
      rename: async () => {},
      ...hooks
    }
  }
  const store = createWorldMapStore({ root: 'fixture', fsImpl, maxRegions: 1 })
  const recorder = createWorldMapRecorder({
    store, realmId: () => 'fixture', schedule: () => {}, log: (message, options) => log.push([message, options.error.code]),
    world: {
      dimension: () => 'overworld',
      getBlock: (x, y, z) => ({ known: true, name: y === 64 ? 'minecraft:grass_block' : 'minecraft:air' }),
      onTerrain: callback => { terrain = callback; return () => { unsubscribed++ } }
    },
    timers: { setInterval: callback => { tick = callback; return 1 }, clearInterval: () => { cleared++ } }
  })
  return { store, recorder, writes, tick, log, terrain, stopped: () => [cleared, unsubscribed] }
}

test('map autosave yields while writing a received region and coalesces timer ticks', async () => {
  const gate = Promise.withResolvers(), events = []
  const f = fixture({
    async writeFile (file, bytes) {
      events.push(['write', decodeRegion(bytes).height[4 * 256 + 7]])
      await gate.promise
    },
    async rename () { events.push(['rename']) }
  })
  f.terrain({ kind: 'subchunk', x: 0, y: 4, z: 0, heightmapType: 'has_data', heightmap: Array.from({ length: 16 }, () => Array(16).fill(1)) })
  f.recorder.drain()
  assert.deepEqual(f.store.get('fixture', 'overworld', 7, 4), cell())
  f.tick()
  await turn()
  assert.deepEqual(events, [['write', 64]])
  f.tick()
  assert.equal(f.recorder.flush(), 0)
  assert.equal(f.store.set('fixture', 'overworld', 7, 4, cell()), false)
  const finished = f.recorder.stop()
  assert.equal(f.recorder.stop(), finished)
  f.tick()
  await turn()
  assert.deepEqual(f.stopped(), [1, 1])
  assert.deepEqual(events, [['write', 64]])
  gate.resolve()
  await finished
  assert.deepEqual(events, [['write', 64], ['rename']])
  assert.deepEqual(f.log, [])
})

test('map shutdown waits for the active rename and persists later edits before settling', async () => {
  const first = Promise.withResolvers(), last = Promise.withResolvers()
  let renames = 0, closed = false
  const f = fixture({ async rename () { await (++renames === 1 ? first.promise : last.promise) } })
  f.store.set('fixture', 'overworld', 0, 0, cell())
  f.tick()
  await turn()
  f.store.set('fixture', 'overworld', 0, 0, cell(73))
  const done = f.recorder.stop().then(() => { closed = true })
  await turn()
  assert.equal(renames, 1)
  assert.equal(closed, false)
  first.resolve()
  await turn()
  assert.deepEqual(f.writes.map(w => decodeRegion(w.bytes).height[0]), [64, 73])
  assert.equal(renames, 2)
  assert.equal(closed, false)
  last.resolve()
  await done
  assert.equal(closed, true)
  assert.equal(await f.store.flushAsync(), 0)
})

test('map pass is finite, keeps dirty regions under eviction pressure and serializes writes', async () => {
  const gate = Promise.withResolvers()
  let active = 0, peak = 0
  const f = fixture({ async rename () { peak = Math.max(peak, ++active); await gate.promise; active-- } })
  f.store.set('one', 'overworld', 0, 0, cell())
  const a = f.store.flushAsync()
  assert.equal(f.store.flushAsync(), a)
  await turn()
  f.store.set('one', 'overworld', 0, 0, cell(77))
  f.store.set('one', 'nether', 0, 0, cell(22))
  f.store.set('two', 'overworld', -256, 256, cell(-15))
  assert.deepEqual(f.store.get('one', 'overworld', 0, 0), cell(77))
  gate.resolve()
  assert.equal(await a, 1)
  assert.equal(await f.store.flushAsync(), 3)
  assert.equal(peak, 1)
  assert.deepEqual(f.writes.map(w => decodeRegion(w.bytes).height[0]), [64, 77, 22, -15])
  assert.equal(new Set(f.writes.map(w => w.file)).size, 3)
  await f.recorder.stop()
  assert.equal(f.writes.length, 4)
})

for (const operation of ['mkdir', 'writeFile', 'rename']) {
  test(`map ${operation} failure retains the previous complete file and retries dirty data`, async t => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'map-save-'))
    t.after(() => fs.rm(root, { force: true, recursive: true }))
    let fail = false
    const fsImpl = {
      readFileSync: require('node:fs').readFileSync,
      promises: { ...fs, [operation]: async (...args) => {
        if (fail) throw Object.assign(new Error('storage unavailable'), { code: 'EBUSY' })
        return fs[operation](...args)
      } }
    }
    const store = createWorldMapStore({ root, fsImpl })
    const file = path.join(root, 'realm-example', 'overworld', 'r.-1.1.bin')
    const set = height => store.set('example', 'overworld', -256, 256, cell(height))
    set(-4)
    assert.equal(await store.flushAsync(), 1)
    assert.equal((await fs.stat(file)).size, FILE_BYTES)
    fail = true
    set(125)
    await assert.rejects(store.flushAsync(), { code: 'EBUSY' })
    assert.equal(decodeRegion(await fs.readFile(file)).height[0], -4)
    fail = false
    assert.equal(await store.flushAsync(), 1)
    assert.equal(decodeRegion(await fs.readFile(file)).height[0], 125)
    assert.deepEqual(await fs.readdir(path.dirname(file)), ['r.-1.1.bin'])
    assert.equal(await store.flushAsync(), 0)
  })
}

test('map shutdown retries a failed periodic write and logs failure without an unhandled rejection', async () => {
  const f = fixture({ async rename () { throw Object.assign(new Error('busy'), { code: 'EBUSY' }) } })
  f.store.set('fixture', 'overworld', 0, 0, cell())
  f.tick()
  await f.recorder.stop()
  assert.deepEqual(f.log, [['[地図] 保存できませんでした。', 'EBUSY'], ['[地図] 終了時に保存できませんでした。', 'EBUSY']])
  assert.equal(f.writes.length, 2)
})

test('a failed region retries on the next timer without rewriting successful regions', async () => {
  let renames = 0
  const f = fixture({ async rename () { if (++renames === 2) throw Object.assign(new Error('busy'), { code: 'EBUSY' }) } })
  f.store.set('example', 'overworld', 0, 0, cell(12))
  f.store.set('example', 'overworld', 256, 0, cell(13))
  f.tick()
  await turn()
  assert.deepEqual(f.log, [['[地図] 保存できませんでした。', 'EBUSY']])
  f.tick()
  await turn()
  assert.equal(renames, 3)
  assert.deepEqual(f.writes.map(w => decodeRegion(w.bytes).height[0]), [12, 13, 13])
  await f.recorder.stop()
  assert.equal(renames, 3)
})
