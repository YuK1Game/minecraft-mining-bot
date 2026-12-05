'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { setTimeout: delay } = require('node:timers/promises')
const { createHotReloader } = require('../src/host/hotreload')

function scene (t, { initiallyLazy = false } = {}) {
  const directory = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'bot-lazy-activation-')))
  const entry = path.join(directory, 'behavior.js'), late = path.join(directory, 'late.js')
  const activation = require.resolve('../src/runtime/runtime-activation')
  const context = { events: [], changed: false, loaded (value) {
    if (value === 1 && !this.changed) { this.changed = true; fs.writeFileSync(late, 'exports.value = 2\n') }
  } }
  const source = lazy => `const { prepareRuntime } = require(${JSON.stringify(activation)})
function construct (ctx) {
  const value = ${lazy ? "require('./late').value" : '0'}
  ctx.loaded(value)
  return { value, dispose (reason) { ctx.events.push('dispose:' + value + ':' + reason) } }
}
exports.createRuntime = construct
exports.prepareRuntime = ctx => prepareRuntime(() => construct(ctx))\n`
  fs.writeFileSync(late, 'exports.value = 1\n')
  fs.writeFileSync(entry, source(initiallyLazy))
  const manager = createHotReloader({ entry, createContext: () => context, onSwap: next => context.events.push(`swap:${next.value}`), debounceMs: 10, pollMs: 5, maxWaitMs: 500 })
  t.after(async () => {
    manager.stop()
    await manager.current?.dispose('test_cleanup')
    for (const file of [entry, late]) { delete require.cache[file]; fs.unlinkSync(file) }
    fs.rmdirSync(directory)
  })
  return { manager, context, introduceLazy: () => fs.writeFileSync(entry, source(true)) }
}

async function latest (manager) {
  const deadline = Date.now() + 2000
  while (Date.now() < deadline && (manager.current?.value !== 2 || manager.snapshot().pending)) await delay(5)
  assert.equal(manager.current?.value, 2, 'a new lazy dependency saved after require must not be fingerprinted as already loaded')
  const generation = manager.snapshot().generation
  await delay(60)
  assert.equal(manager.snapshot().generation, generation, 'the follow-up converges once the dependency is watched')
}

test('a dependency first loaded in initial activation receives its real update when watching starts afterward', async t => {
  const f = scene(t, { initiallyLazy: true })
  await f.manager.loadInitial()
  assert.equal(f.manager.current.value, 1)
  f.manager.watch()
  await latest(f.manager)
  assert.deepEqual(f.context.events.filter(event => event.startsWith('swap:')), ['swap:1', 'swap:2'])
})

test('a watched reload follows a new lazy dependency saved after activation required its earlier version', async t => {
  const f = scene(t)
  await f.manager.loadInitial()
  f.manager.watch()
  f.introduceLazy()
  await latest(f.manager)
  assert.deepEqual(f.context.events.filter(event => event.startsWith('swap:')), ['swap:0', 'swap:1', 'swap:2'])
})
