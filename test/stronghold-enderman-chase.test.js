'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { chase, NEARER_MS, REST_MS } = require('../src/modes/stronghold/enderman-chase')

const mob = { runtimeId: '7', position: { x: 30.5, y: 57, z: 0.5 } }
const world = feet => { const lines = []; return { getFeet: () => feet, log: line => lines.push(line), lines } }

test('an enderman out of the lure\'s reach is walked to, and dug to when no nearer cell can be walked', async () => {
  const ctx = world({ x: 0.5, y: 57, z: 0.5 }), state = {}, calls = []
  const walk = async () => { calls.push('walk'); return calls.length === 1 }
  const dig = async (c, s, goal, down) => { calls.push(`dig:${down}`); return true }
  assert.equal(await chase(ctx, state, mob, { now: 0, walk, dig }), true)
  assert.equal(await chase(ctx, state, mob, { now: 1000, walk, dig }), true)
  assert.deepEqual(calls, ['walk', 'walk', 'dig:false'])
})

test('an enderman that comes no nearer is left alone for a while, and asked again after the rest', async () => {
  const ctx = world({ x: 0.5, y: 57, z: 0.5 }), state = {}
  const step = async () => true
  assert.equal(await chase(ctx, state, mob, { now: 0, walk: step, dig: step }), true)
  assert.equal(await chase(ctx, state, mob, { now: NEARER_MS + 1, walk: step, dig: step }), false)
  assert.match(ctx.lines[0], /近づけないため、5 分はこの個体を追わず/)
  assert.equal(await chase(ctx, state, mob, { now: NEARER_MS + 5000, walk: step, dig: step }), false)
  assert.equal(ctx.lines.length, 1)
  assert.equal(await chase(ctx, state, mob, { now: NEARER_MS + REST_MS + 2, walk: step, dig: step }), true)
})

test('coming nearer by a metre keeps the chase, and an enderman within the lure\'s reach is not walked to', async () => {
  const feet = { x: 0.5, y: 57, z: 0.5 }, ctx = world(feet), state = {}
  const step = async () => true
  assert.equal(await chase(ctx, state, mob, { now: 0, walk: step, dig: step }), true)
  feet.x = 5.5
  assert.equal(await chase(ctx, state, mob, { now: NEARER_MS - 1000, walk: step, dig: step }), true)
  assert.equal(await chase(ctx, state, mob, { now: NEARER_MS + 20000, walk: step, dig: step }), true)
  feet.x = 24.5
  assert.equal(await chase(ctx, state, mob, { now: NEARER_MS + 21000, walk: step, dig: step }), false)
  assert.equal(ctx.lines.length, 0)
})
