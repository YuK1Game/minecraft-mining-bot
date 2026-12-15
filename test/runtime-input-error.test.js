'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const source = fs.readFileSync(path.resolve(__dirname, '../src/runtime.js'), 'utf8')
const start = source.indexOf('    function onInputError (error) {')
const end = source.indexOf('    const generationStream =', start)
const diagnosticStart = source.indexOf('  const idlePreparationErrors = new WeakMap()')
const diagnosticEnd = source.indexOf('  function neutralFrame (', diagnosticStart)
assert.ok(start >= 0 && end > start && diagnosticStart >= 0 && diagnosticEnd > diagnosticStart)

function fixture (owner, phase, activeTarget) {
  const stopped = [], invalidated = [], pillarCancelled = [], ladderCancelled = []
  let cursor = { tick: '7001', queuedAt: Date.now() - 235 }
  const context = { currentGeneration: () => true, inputOwner: owner, idleFailureAt: 0,
    generationPillar: { cancel: reason => pillarCancelled.push(reason) }, queuedForageLandingFrames: [],
    generationLadder: { cancel: reason => ladderCancelled.push(reason) },
    generationHistory: { snapshot: () => ({ cursor }), invalidate: reason => { invalidated.push(reason); cursor = null } },
    raw: () => ({ phase: 'spawned', dead: false, positionSource: 'server_post_move' }),
    movement: { snapshot: () => ({ phase: 'stopped' }) },
    mining: { snapshot: () => ({ phase, activeTarget }), stop: (...args) => stopped.push(args) },
    host: { shared: { motionSource: 'idle_physics', deathRespawn: { deathId: 1 } } }, Date }
  const diagnostics = source.slice(diagnosticStart, diagnosticEnd)
  const { onInputError: handler, idlePreparation } = vm.runInNewContext(
    diagnostics + source.slice(start, end) + '\n({ onInputError, idlePreparation })', context)
  return { context, stopped, invalidated, pillarCancelled, ladderCancelled, handler, idlePreparation }
}

test('idle input error captures the real cursor before reset without inventing a mining failure', () => {
  const f = fixture('idle', 'idle', null)
  f.handler(new Error('Queued input handoff timer stalled'))
  assert.equal(f.stopped.length, 0)
  assert.deepEqual(f.invalidated, ['input_failed'])
  const detail = f.context.host.shared.lastInputFailure
  assert.equal(detail.owner, 'idle')
  assert.equal(detail.cursorTick, '7001')
  assert.ok(detail.cursorAgeMs >= 235)
  assert.equal(detail.deathId, 1)
  assert.equal(detail.rawPhase, 'spawned')
  assert.equal(detail.rawSource, 'server_post_move')
  assert.equal(detail.movementPhase, 'stopped')
  assert.equal(detail.lastSource, 'idle_physics')
  assert.equal(f.context.inputOwner, 'none')
  assert.equal(f.context.host.shared.idleError, detail.error)
  assert.ok(JSON.stringify(detail).length < 1024)
  assert.deepEqual(f.pillarCancelled, ['Queued input handoff timer stalled'])
  assert.deepEqual(f.ladderCancelled, ['Queued input handoff timer stalled'])
})

test('cancelling an active pillar or ladder preserves the original input failure owner and queued cursor', () => {
  for (const owner of ['generationPillar', 'generationLadder']) {
    const f = fixture('task', 'idle', null)
    f.context[owner].cancel = () => { f.context.inputOwner = 'idle' }
    f.handler(new Error('vertical input failed'))
    assert.equal(f.context.host.shared.lastInputFailure.owner, 'task', owner)
    assert.equal(f.context.host.shared.lastInputFailure.cursorTick, '7001', owner)
    assert.equal(f.context.inputOwner, 'none', owner)
    assert.equal(f.stopped.length, 0, owner)
  }
})

test('only active mining owned by the task fails; confirmation and inactive targets retain their state', () => {
  for (const [owner, phase, target, expected] of [['task', 'mining', { x: 1, y: 2, z: 3 }, 1], ['task', 'confirming', { x: 1, y: 2, z: 3 }, 0], ['idle', 'mining', { x: 1, y: 2, z: 3 }, 0], ['task', 'mining', null, 0]]) {
    const f = fixture(owner, phase, target)
    f.handler(new Error('input failed'))
    assert.equal(f.stopped.length, expected, `${owner}:${phase}`)
    if (expected) assert.deepEqual(f.stopped[0], ['input failed', 'failed'])
  }
})

test('idle secondary-layer diagnostics preserve the original error and consume its stage once', () => {
  const f = fixture('idle', 'idle', null)
  const error = new Error('Waterlogged/secondary collision layers are unsupported')
  assert.throws(() => f.idlePreparation('seed', () => { throw error }), caught => caught === error)
  f.handler(error)
  assert.equal(f.context.host.shared.lastInputFailure.idlePreparationStage, 'seed')
  assert.equal(f.context.host.shared.lastInputFailure.error, error.message)
  f.context.inputOwner = 'idle'
  f.handler(error)
  assert.equal(f.context.host.shared.lastInputFailure.idlePreparationStage, undefined)
})

test('real input provider wrapping retains the idle diagnostic cause without queueing', () => {
  const { createInput } = require('../src/movement/input')
  for (const [message, stage] of [
    ['Waterlogged/secondary collision layers are unsupported', 'seed'],
    ['Unknown terrain: secondary collision layer not received', undefined],
    ['Unrelated fixture error', undefined]
  ]) {
    const f = fixture('idle', 'idle', null)
    const error = new Error(message)
    const queued = [], observed = []
    const raw = { phase: 'spawned', health: 20, position: { x: 0.5, y: 66.62, z: 0.5 }, rotation: { yaw: 0, pitch: 0 } }
    const stream = createInput({
      client: { queue: (...args) => queued.push(args) },
      getState: () => raw, version: '1.26.60', clock: () => 0, startGameReceivedAt: 0,
      startGame: { current_tick: 1000n, player_gamemode: 'survival', server_authoritative_block_breaking: true },
      frameProvider: () => f.idlePreparation('seed', () => { throw error }),
      onError: wrapped => { observed.push(wrapped); f.handler(wrapped) }
    })
    assert.throws(() => stream.start(), wrapped => wrapped !== error && wrapped.cause === error && wrapped.message === message && wrapped.frameProviderFailure === true)
    assert.equal(observed.length, 1)
    assert.equal(Object.prototype.propertyIsEnumerable.call(observed[0], 'cause'), false)
    assert.deepEqual(queued, [])
    assert.equal(stream.stats().sent, 0)
    const detail = f.context.host.shared.lastInputFailure
    assert.equal(detail.idlePreparationStage, stage)
    assert.equal(detail.error, message)
    assert.equal(Object.hasOwn(detail, 'cause'), false)
  }
})
