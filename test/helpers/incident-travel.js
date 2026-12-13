'use strict'

// Replay server observations, not a script of successful moves. The real trip
// loop decides when to stop, which legs count and what gets checkpointed.
// No timers, connections, user data or commands are needed for a replay.
const assert = require('node:assert/strict')
const { createLongTravel } = require('../../src/travel/long-travel')
const { createTravelDetour } = require('../../src/travel/travel-detour')
const { water } = require('../../src/movement/wet-cell')

async function replayTravel (scene, { destination, events }) {
  assert.ok(Array.isArray(events) && events.length > 0 && events.length <= 128, 'expected 1–128 travel events')
  const state = scene.getState()
  assert.ok(state.phase === 'spawned' && state.health > 0 && state.position, 'need a living starting position')
  let now = 0, index = 0, checkpoint, cancelled, travel, disconnected
  const inputs = []
  const feet = () => ({ ...state.position, y: state.position.y - 1.62 })
  const wet = () => {
    const { x, y, z } = feet()
    const cell = scene.getBlock(Math.floor(x), Math.floor(y + 0.001), Math.floor(z))
    return !cell.known || water(cell) // an unobserved cell cannot prove an exit
  }
  const observe = point => {
    state.position = { x: point.x, y: point.y + 1.62, z: point.z }
  }
  for (const e of events) {
    assert.ok(['walk', 'cancel', 'disconnect', 'reconnect', 'exitWater'].includes(e.type), 'unknown travel event')
    if (e.type !== 'disconnect') assert.ok(['x', 'y', 'z'].every(k => Number.isFinite(e.feet?.[k])), 'need observed feet')
  }
  const newDetour = () => createTravelDetour({
    getFeet: feet, getBlock: scene.getBlock, wet, now: () => now,
    dry: async () => {
      inputs.push('exitWater')
      observe(events[index++].feet)
      return { ok: !wet() }
    },
    build: async () => { inputs.push('build'); return { ok: false } }
  })
  const createTrip = detour => createLongTravel({
    getState: () => state, now: () => now, stopWhenBlocked: true, maxFailuresInRow: 1,
    save: async doc => { checkpoint = doc },
    // Isolate the point and detour decisions from chunk navigation.
    chunkTries: 0,
    chunkTravel: { start: async () => { inputs.push('chunk') }, status: () => ({ busy: false, phase: 'failed' }) },
    sleep: async ms => { now += ms },
    findPoint: async () => {
      const e = events[index]
      if (e?.type === 'disconnect') {
        index++
        // Simulate a process loss. Only the last committed moving checkpoint
        // survives, not the cancellation used to drain this in-memory loop.
        disconnected = structuredClone(checkpoint ?? {})
        cancelled = travel.cancel()
        return null
      }
      return ['walk', 'cancel'].includes(e?.type) ? e.feet : null
    },
    walkTo: async point => {
      inputs.push('walk')
      if (events[index++].type === 'cancel') cancelled = travel.cancel()
      // Late position receipt: cancellation must win even when the walk
      // returns success and this receipt is at the destination.
      observe(point)
      return { ok: true }
    },
    detour: async (goal, { signal }) => events[index]?.type === 'exitWater'
      ? detour(goal, { aborted: () => signal.aborted }) : { ok: false }
  })
  let resume = null
  for (;;) {
    disconnected = null
    checkpoint = null
    travel = createTrip(newDetour())
    travel.start({ destination: resume?.destination ?? destination, resume })
    for (let i = 0; i < 64 && travel.status().busy; i++) await new Promise(resolve => setImmediate(resolve))
    assert.equal(travel.status().busy, false, 'travel did not settle')
    await cancelled
    if (!disconnected) break
    assert.equal(disconnected.phase, 'moving', 'disconnect needs a saved moving checkpoint')
    assert.equal(events[index]?.type, 'reconnect', 'expected reconnect')
    observe(events[index++].feet)
    resume = disconnected
  }
  assert.equal(index, events.length, 'travel left observations unconsumed')
  const { phase, reason, legs } = travel.status()
  assert.equal(checkpoint?.phase, phase, 'final checkpoint must match the trip')
  assert.equal(checkpoint?.legs, legs, 'unconfirmed legs must not be saved')
  return { phase, reason, legs, inputs }
}
module.exports = { replayTravel }
