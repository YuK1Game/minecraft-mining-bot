'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { fixture } = require('./helpers/runtime-local-work-scene')
const { replaceOnce } = require('./helpers/runtime-fixture')

function trackIntervals (t) {
  const schedule = global.setInterval, unschedule = global.clearInterval
  const pending = new Map()
  t.mock.method(global, 'setInterval', (fn, delay, ...args) => {
    const timer = schedule(fn, delay, ...args)
    pending.set(timer, delay)
    return timer
  })
  t.mock.method(global, 'clearInterval', timer => { pending.delete(timer); return unschedule(timer) })
  t.after(() => { for (const timer of pending.keys()) unschedule(timer) })
  return pending
}

for (const stage of ['cache replay', 'completed actor graph']) {
  test(`failed Runtime construction during ${stage} closes its intervals immediately and fences its actors`, async t => {
    const f = fixture(t, { transforms: { 'runtime.js': source => replaceOnce(source,
      '  return {\n    operations: runtimeOperations.operations,',
      "  if (host.failRuntimeConstruction) throw new Error('construction interrupted')\n  return {\n    operations: runtimeOperations.operations,") } })
    await f.runtime.dispose('test_reload')
    const timers = trackIntervals(t)
    const replay = f.host.cache.replay
    if (stage === 'cache replay') f.host.cache.replay = () => { throw new Error('construction interrupted') }
    else f.host.failRuntimeConstruction = true
    const actorsBefore = f.movements.length
    assert.throws(() => f.create(), /construction interrupted/)
    const failedActors = f.movements.slice(actorsBefore)
    assert.deepEqual([...timers.values()], [], 'no failed generation timer may survive until a later self-stop tick')
    f.host.cache.replay = replay
    delete f.host.failRuntimeConstruction
    const failedCallbacks = ['travelDetour', 'onAutonomyProgress', 'dragonOwnsWork', 'persistDragonBoundary', 'flushDragonCheckpoints', 'battleKit'].map(key => [key, f.host.shared[key]])
    const recovered = f.create()
    for (const [key, callback] of failedCallbacks) if (callback) assert.notEqual(f.host.shared[key], callback, `${key} belongs to the recovered graph`)
    const prediction = structuredClone(f.host.shared.prediction)
    for (const actor of failedActors) actor.options.onPrediction({ position: { x: 100, y: 100, z: 100 } })
    assert.deepEqual(f.host.shared.prediction, prediction, 'late failed-actor callbacks cannot write into the recovered generation')
    assert.equal(recovered.canReload(), true)
  })
}
