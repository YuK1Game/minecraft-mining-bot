'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createChunkFailureLogFilter } = require('../src/travel/chunk-failure-log-filter')
const state = { connectionId: 'a', realm: { id: 'test' }, dimension: 'overworld', rawServerPositionUpdatedAt: 'first', rawServerPosition: { x: 1, y: 70, z: 2 } }
const event = (at, overrides = {}) => ({ state, at, phase: 'failed', code: 'CHUNK_TRAVEL_FAILED', cause: 'Waterlogged/secondary collision layers are unsupported', line: 'candidate A', ...overrides })

test('emits new lines and uses a fixed one-minute window', () => {
  const keep = createChunkFailureLogFilter()
  assert.equal(keep(event(0)), true)
  for (const at of [50, 400, 3200, 25600, 59999]) assert.equal(keep(event(at)), false)
  assert.equal(keep(event(59999, { line: 'candidate B' })), true)
  assert.equal(keep(event(59999, { line: 'candidate B' })), false)
  assert.equal(keep(event(60000)), true)
  assert.equal(keep(event(60001)), false)
  assert.equal(keep(event(1)), true)
})

test('keeps all other causes and cancellations without throwing away the confirmation window', () => {
  const keep = createChunkFailureLogFilter()
  assert.equal(keep(event(0)), true)
  for (const change of [{ cause: 'Unknown terrain' }, { code: 'CHUNK_TRAVEL_NO_KNOWN_STAND' }, { phase: 'cancelled' }]) {
    assert.equal(keep(event(1, change)), true)
    assert.equal(keep(event(2, change)), true)
    assert.equal(keep(event(3)), false)
  }
})

test('new trusted connection, received position or receive timestamp resets the window even on another cause', () => {
  for (const next of [{ ...state, connectionId: 'b' }, { ...state, rawServerPositionUpdatedAt: 'second' }, { ...state, rawServerPosition: { ...state.rawServerPosition, x: 1.001 } }]) {
    const keep = createChunkFailureLogFilter()
    assert.equal(keep(event(0)), true)
    assert.equal(keep(event(1)), false)
    assert.equal(keep(event(2, { state: next, cause: 'new cause' })), true)
    assert.equal(keep(event(3, { state: next })), true)
    assert.equal(keep(event(4, { state: next })), false)
  }
})

test('uncertain raw provenance and a full cache fail open', () => {
  const keep = createChunkFailureLogFilter()
  assert.equal(keep(event(0)), true)
  for (const bad of [{ ...state, connectionId: undefined }, { ...state, rawServerPosition: undefined, position: state.rawServerPosition, positionSource: 'client_prediction' }, { ...state, rawServerPositionUpdatedAt: undefined }]) {
    assert.equal(keep(event(1, { state: bad })), true)
    assert.equal(keep(event(2, { state: bad })), true)
    assert.equal(keep(event(3)), false)
  }
  for (let i = 0; i < 23; i++) assert.equal(keep(event(10, { line: 'candidate-' + i })), true)
  assert.equal(keep(event(11, { line: 'candidate-5' })), false)
  assert.equal(keep(event(12, { line: 'over limit' })), true)
  assert.equal(keep(event(13, { line: 'over limit' })), true)
})
