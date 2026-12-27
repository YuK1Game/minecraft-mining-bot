'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { createHotReloader } = require('../src/host/hotreload')
const { fixture } = require('./helpers/runtime-local-work-scene')
const { prepareRuntime, constructRuntime } = require('../src/runtime/runtime-activation')

function managerScene (t, context, options = {}) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'bot-activation-')))
  const entry = path.join(root, 'behavior.js')
  fs.writeFileSync(entry, 'exports.createRuntime = ctx => ctx.eager(); exports.prepareRuntime = ctx => ctx.prepare()\n')
  const manager = createHotReloader({ entry, autoDiscover: false, createContext: () => context, maxWaitMs: 80, pollMs: 5, ...options })
  t.after(() => { manager.stop(); delete require.cache[entry]; fs.unlinkSync(entry); fs.rmdirSync(root) })
  return manager
}

function runtimeScene (t) {
  const capture = {}
  const f = fixture(t, { capture, transforms: { 'runtime.js': source => source + "\nrequire('runtime-fixture:capture')('exports', module.exports)\n" } })
  return { ...f, prepare: () => capture.exports.prepareRuntime(f.host) }
}

const callbackNames = ['travelDetour', 'onAutonomyProgress', 'dragonOwnsWork', 'persistDragonBoundary', 'flushDragonCheckpoints']

test('real Runtime candidate leaves shared callbacks, generation and actors untouched if the second safe point fails', async t => {
  const f = runtimeScene(t)
  let candidates = 0
  const manager = managerScene(t, { eager: () => { throw new Error('Eager construction is forbidden') }, prepare: () => { candidates++; return candidates === 1 ? prepareRuntime(() => f.runtime) : f.prepare() } }, { canReload: () => candidates < 2 })
  await manager.loadInitial()
  const before = callbackNames.map(name => f.host.shared[name])
  const generation = f.host.shared.loadoutGeneration
  const actors = f.movements.length
  await assert.rejects(manager.reload(), /制限時間|終了しない/)
  assert.equal(manager.current, f.runtime)
  assert.equal(f.runtime.canReload(), true)
  assert.equal(manager.snapshot().generation, 1)
  assert.equal(f.host.shared.loadoutGeneration, generation)
  assert.deepEqual(callbackNames.map(name => f.host.shared[name]), before)
  assert.equal(f.movements.length, actors)
})

test('successful reload disposes the old owner before activating the new Runtime exactly once', async t => {
  const events = []
  let number = 0
  const manager = managerScene(t, { eager: () => assert.fail('must prepare'), prepare: () => {
    const id = ++number
    events.push(`prepare:${id}`)
    return prepareRuntime(() => { events.push(`activate:${id}`); return { id, dispose: reason => events.push(`dispose:${id}:${reason}`) } })
  } }, { onSwap: runtime => events.push(`swap:${runtime.id}`) })
  await manager.loadInitial()
  await manager.reload()
  assert.deepEqual(events, ['prepare:1', 'activate:1', 'swap:1', 'prepare:2', 'dispose:1:hot_reload', 'activate:2', 'swap:2'])
  assert.equal(manager.current.id, 2)
})

test('activation failure closes partial resources and activates a recovered factory', async t => {
  const events = []
  let number = 0
  const manager = managerScene(t, { eager: () => assert.fail('must prepare'), prepare: () => {
    const id = ++number
    return prepareRuntime(() => constructRuntime((host, lifetime) => {
      lifetime.onFailure(() => events.push(`cleanup:${id}`))
      if (id === 2) throw new Error('bad actor')
      return { id, dispose: () => events.push(`dispose:${id}`) }
    }, {}))
  } })
  await manager.loadInitial()
  await assert.rejects(manager.reload(), /bad actor/)
  assert.deepEqual(events, ['dispose:1', 'cleanup:2'])
  assert.equal(manager.current.id, 3)
  assert.equal(manager.snapshot().recoveryFailed, false)
})

test('the runtime promptly releases every generation-owned periodic job on swap or failure', async t => {
  const events = []
  let id = 0
  const manager = managerScene(t, { prepare: () => {
    const n = ++id
    return prepareRuntime(() => constructRuntime((host, lifetime) => {
      lifetime.onDispose(() => { events.push('stop-' + n); throw new Error('individual cleanup') })
      lifetime.onDispose(() => events.push('all-' + n))
      lifetime.onFailure(() => events.push('failure-' + n))
      if (n === 3) throw new Error('activation')
      return { dispose (why) { events.push('dispose-' + n + '-' + why) } }
    }, {}))
  } })
  await manager.loadInitial()
  await manager.reload()
  assert.deepEqual(events, ['stop-1', 'all-1', 'dispose-1-hot_reload'])
  await assert.rejects(manager.reload(), /activation/)
  assert.deepEqual(events.slice(3), ['stop-2', 'all-2', 'dispose-2-hot_reload', 'stop-3', 'all-3', 'failure-3'])
  assert.equal(manager.snapshot().recoveryFailed, false)
})

test('discarded preparation cannot later become active', async () => {
  let called = false
  const candidate = prepareRuntime(() => { called = true })
  await candidate.dispose('cancelled')
  assert.throws(() => candidate.activate(), /Discarded/)
  assert.equal(called, false)
})
