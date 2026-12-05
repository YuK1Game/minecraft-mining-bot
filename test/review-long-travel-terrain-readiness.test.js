'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { setImmediate: turn } = require('node:timers/promises')
const { createLongTravel } = require('../src/travel/long-travel')

for (const updates of [false, true]) test(`fallback starts from requested terrain without waiting for global quiet (updates=${updates})`, async () => {
  let time = 0, reads = 0, requested = false
  let position = { x: 0.5, y: 66.62, z: 0.5 }
  const starts = []
  const travel = createLongTravel({
    getState: () => ({ phase: 'spawned', health: 20, position }),
    requestTerrain: async () => { requested = true },
    // Kept as a compatibility input: unrelated receipts are never a readiness
    // dependency. The actual chunk planner still owns unknown/changed terrain.
    terrainRevision: () => { reads++; return updates ? time : 1 },
    chunkTravel: {
      start: async () => { assert.equal(requested, true); starts.push(time); position = { x: 90, y: 66.62, z: 0 } },
      status: () => ({ busy: false, phase: 'arrived', serverConfirmed: true })
    },
    now: () => time, sleep: async ms => { time += ms }
  })
  travel.start({ destination: { x: 100, z: 0 } })
  while (travel.status().busy) await turn()
  assert.deepEqual(starts, [0]); assert.equal(reads, 0)
  assert.equal(travel.status().phase, 'arrived')
})
