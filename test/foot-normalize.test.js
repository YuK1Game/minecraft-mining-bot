'use strict'

// src/modes/foot-normalize.js: which refusals lead to securing the footing before the walk is tried again.
const test = require('node:test')
const assert = require('node:assert/strict')
const { normalizeFootOrigin } = require('../src/modes/foot-normalize')

function run ({ refusals, footed = true }) {
  let starts = 0, footings = 0, why = ''
  const out = normalizeFootOrigin({
    target: { x: 0.5, y: 70, z: 0.5 },
    startWalk: async () => { const next = refusals[starts++]; if (next == null) return true; why = next; return false },
    readFailure: () => ({ said: '', why }),
    getFeet: () => ({ x: 0.31, y: 70, z: 0.25 }),
    offGrid: () => false,
    freeBody: async () => false,
    footing: async () => { footings++; return footed },
    stepOff: async () => false,
    land: async () => false
  })
  return out.then(started => ({ started, starts, footings }))
}

// Live 2026-12-10 08:05:19 JST: an arrow pushed the Bot off a cobblestone onto the air over a fire pit, (1933.31, 70,
// 1807.25); every walk was refused 「No safe route found」 and the rim was never secured.
test('a refusal no rule names still secures a rim footing once, then walks', async () => {
  assert.deepEqual(await run({ refusals: ['No safe route found'] }), { started: true, starts: 2, footings: 1 })
  assert.deepEqual(await run({ refusals: ['No safe route found', 'No safe route found'], footed: false }), { started: false, starts: 1, footings: 1 })
})
test('a rim refusal secures the footing once, not twice', async () => {
  assert.deepEqual(await run({ refusals: ['The starting footprint has no known safe support', 'No safe route found'] }), { started: false, starts: 2, footings: 1 })
})
