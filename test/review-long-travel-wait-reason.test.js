'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createLongTravel } = require('../src/travel/long-travel')

async function series (results) {
  const state = { phase: 'spawned', health: 20, position: { x: 0.5, y: 65.62, z: 0.5 } }
  const rows = [], pauses = []
  let index = 0, result, clock = 0
  const trip = createLongTravel({
    getState: () => structuredClone(state), now: () => clock,
    sleep: async ms => { clock += ms; pauses.push(ms); await new Promise(resolve => setImmediate(resolve)) },
    findPoint: async () => ({ x: 60, y: 64, z: 0.5 }),
    walkTo: async point => {
      if (index < results.length) return { ok: false, code: 'POINT_WALK_FAILED' }
      state.position.x = point.x
      return { ok: true }
    },
    chunkTries: 1,
    chunkTravel: {
      start: async () => {
        const { causeCode, code = 'CHUNK_TRAVEL_BUSY', phase = 'failed', missing, mismatch, rejected } = results[index++]
        if (rejected) throw Object.assign(new Error('refused'), { code, causeCode })
        const operationId = missing ? undefined : 'leg-' + index
        result = { phase, operationId: mismatch ? 'another' : operationId, busy: false, error: { code, causeCode } }
        return { operationId }
      },
      status: () => result
    },
    record: row => rows.push(row)
  })
  trip.start({ destination: { x: 60, z: 0.5 } })
  for (let i = 0; i < results.length + 5 && trip.status().busy; i++) await new Promise(resolve => setImmediate(resolve))
  if (trip.status().busy) { await trip.cancel(); assert.fail('trip did not finish') }
  assert.equal(trip.status().phase, 'arrived')
  assert.equal(trip.status().legs, 1)
  assert.equal(rows.length, results.length + 1)
  return { rows, pauses }
}

test('only the matching busy result adds a reason to a failed leg; legacy JSONL rows still mix', async () => {
  const causes = ['NEARBY_THREAT', 'THREAT_OBSERVATION_UNKNOWN', 'ACTION_BUSY']
  const { rows, pauses } = await series(causes.map(causeCode => ({ causeCode })))
  assert.deepEqual(pauses, [2000, 2000, 2000])
  assert.deepEqual(rows.map(r => r.causeCode), [...causes, undefined])
  assert.deepEqual(rows.map(r => r.code), [...causes.map(() => 'CHUNK_TRAVEL_BUSY'), null])
  assert.deepEqual(rows.map(r => r.moved), [false, false, false, true])
  const legacy = { ...rows[0] }
  delete legacy.causeCode
  const mixed = [legacy, ...rows].map(row => JSON.stringify(row)).join('\n').split('\n').map(line => JSON.parse(line))
  assert.deepEqual(mixed, [legacy, ...rows])
  assert.deepEqual(mixed.filter(r => r.code === 'CHUNK_TRAVEL_BUSY').map(r => r.causeCode), [undefined, ...causes])
  assert.equal(Object.hasOwn(mixed.at(-1), 'causeCode'), false)
})

test('an unowned, cancelled, unrelated, missing or free-form reason is not recorded', async () => {
  const refused = { causeCode: 'NEARBY_THREAT' }
  const { rows, pauses } = await series([
    { ...refused, missing: true }, { ...refused, mismatch: true }, { ...refused, rejected: true },
    { ...refused, phase: 'cancelled' }, {}, { causeCode: 'unexpected detail' }, { causeCode: 'CHUNK_TRAVEL_BUSY' },
    { ...refused, code: 'CHUNK_TRAVEL_NO_ROUTE' }
  ])
  assert.equal(rows.some(row => Object.hasOwn(row, 'causeCode')), false)
  assert.deepEqual(pauses, [...Array(7).fill(2000), 1500])
})
