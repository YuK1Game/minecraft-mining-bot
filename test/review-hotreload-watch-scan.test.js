'use strict'

// Isolated directory callbacks and byte reads let a test change a source
// between batches without depending on a platform's notification timing.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const fs = require('node:fs')
const { setTimeout: wait } = require('node:timers/promises')
const source = fs.readFileSync(path.resolve(__dirname, '../src/host/hotreload.js'), 'utf8')

async function until (test) {
  for (let i = 0; i < 500; i++) {
    if (test()) return
    await wait(2)
  }
  assert.fail('watch did not settle')
}

async function scene (t) {
  const files = Array.from({ length: 49 }, (_, i) => path.resolve('virtual-watch', 'part-' + i + '.js'))
  const state = { version: 1, batches: [], disposals: 0, gates: 0, failures: [], read: [], files }
  let watcher, batch, monitor = false
  const io = {
    realpathSync: { native: file => file === state.redirect ? path.resolve('virtual-watch/world.js') : file },
    existsSync: file => file !== state.missing,
    statSync: () => ({ isFile: () => true, mtimeMs: 1 }),
    readFileSync (file, encoding) {
      if (file === state.missing) throw new Error('missing')
      if (!encoding && monitor) {
        if (!batch) {
          batch = []
          state.batches.push(batch)
          setImmediate(() => {
            batch = null
            if (state.batches.length === 1) state.interleave?.()
          })
        }
        batch.push(file)
        state.read.push(file)
      }
      const text = 'module.exports=' + (file === files[0] ? state.version : 0)
      return encoding ? text : Buffer.from(text)
    },
    watch (dir, listener) { watcher = listener; return { on () {}, close () {} } }
  }
  const load = id => {
    if (id === 'node:fs') return io
    if (id === files[0]) return { createRuntime: () => ({ version: state.version, dispose () { state.disposals++ } }) }
    if (id.startsWith('node:')) return require(id)
    throw new Error('unexpected dependency')
  }
  load.cache = {}
  const entry = { exports: {} }
  new Function('module', 'require', source)(entry, load)
  const m = entry.exports.createHotReloader({
    entry: files[0], watchFiles: files.slice(1), autoDiscover: false, debounceMs: 1,
    createContext: () => ({}), canReload: () => { state.gates++; return true },
    onError: error => state.failures.push(error)
  })
  t.after(() => m.stop())
  await m.loadInitial()
  m.watch()
  monitor = true
  state.gates = 0
  state.notify = (file = files[0]) => watcher('change', path.basename(file))
  state.m = m
  return state
}

test('an unchanged notification verifies all bytes in bounded turns, without entering a physical swap gate', async t => {
  const s = await scene(t), first = s.m.current
  s.notify(); s.notify()
  await until(() => s.m.snapshot().lastIgnored && !s.m.snapshot().pending)
  assert.deepEqual(s.read, s.files)
  assert.ok(s.batches.length > 1 && s.batches.every(batch => batch.length <= 16))
  assert.equal(s.m.snapshot().generation, 1)
  assert.equal(s.m.current, first)
  assert.equal(s.gates, 0)
  assert.equal(s.disposals, 0)
  assert.deepEqual(s.failures, [])
})

test('a byte edit behind the cursor with identical metadata is still loaded once', async t => {
  const s = await scene(t)
  s.interleave = () => { s.version = 2; s.notify(); s.notify() }
  s.notify()
  await until(() => s.m.current.version === 2 && !s.m.snapshot().pending)
  assert.equal(s.m.snapshot().generation, 2)
  assert.equal(s.disposals, 1)
  assert.ok(s.gates >= 2)
  assert.deepEqual(s.failures, [])
})

test('a forced same-source reload during the scan still passes both gates', async t => {
  const s = await scene(t)
  s.interleave = () => { s.forced = s.m.reload({ reason: 'source_saved' }) }
  s.notify()
  await until(() => s.forced)
  await s.forced
  assert.equal(s.m.snapshot().generation, 2)
  assert.equal(s.disposals, 1)
  assert.ok(s.gates >= 2)
  assert.deepEqual(s.failures, [])
})

test('a protected real path cannot be read after a swap between scan batches', async t => {
  const s = await scene(t)
  s.interleave = () => { s.redirect = s.files.at(-1); s.notify(s.redirect) }
  s.notify()
  await until(() => s.failures.length && !s.m.snapshot().pending)
  assert.equal(s.read.includes(s.redirect), false)
  assert.equal(s.disposals, 0)
  assert.equal(s.m.snapshot().generation, 1)
})

test('stopping between batches stops reads and never reports a completed check', async t => {
  const s = await scene(t)
  s.interleave = () => s.m.stop()
  s.notify()
  await until(() => !s.m.snapshot().watching && !s.m.snapshot().pending)
  assert.ok(s.read.length > 0 && s.read.length <= 16)
  assert.equal(s.m.snapshot().lastIgnored, undefined)
  assert.equal(s.m.snapshot().phase, 'stopped')
  assert.equal(s.disposals, 0)
  assert.deepEqual(s.failures, [])
})

test('deletion behind the cursor follows the normal dependency update, including re-addition', async t => {
  const s = await scene(t)
  const removed = s.files[1]
  s.interleave = () => { s.missing = removed; s.notify(removed) }
  s.notify()
  await until(() => s.m.snapshot().generation === 2 && !s.m.snapshot().pending)
  assert.equal(s.m.snapshot().watchFiles.includes(removed), false)
  s.missing = null
  s.m.addWatchFile(removed)
  s.notify(removed)
  await until(() => s.m.snapshot().generation === 3 && !s.m.snapshot().pending)
  assert.equal(s.m.snapshot().watchFiles.includes(removed), true)
  assert.equal(s.disposals, 2)
  assert.deepEqual(s.failures, [])
})
