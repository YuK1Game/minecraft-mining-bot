'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { predictedStrongholds, makingProgress, travelGoal, TRIES, STILL_TRIES } = require('../src/modes/stronghold/stronghold-seed')

const { target, advance } = require('../src/modes/stronghold/frame-search')
const base = { x: 15325, y: 78, z: 11505 }

test('the prediction matches the seed tool for known seeds', () => {
  assert.deepEqual(predictedStrongholds(12345, base, 3), [{ x: 14856, z: 11336 }, { x: 16808, z: 14632 }, { x: 13704, z: 7384 }])
  assert.deepEqual(predictedStrongholds(424242, base, 1), [{ x: 16824, z: 8424 }])
})

const scene = (at, seed) => ({ getFeet: () => at, runtime: { host: () => ({ meta: { startGame: { seed } } }) } })

test('the first seed candidate is a travel goal even from spawn with surplus eyes or a legacy single ray', () => {
  const ctx = scene({ x: 10, z: 20 }, 424242)
  const s = { departed: true, kitReady: true, destination: { x: 80, z: 88 }, rays: [{ x: 0, z: 0, dx: 1, dz: 0 }] }
  const guess = target(ctx, s)
  assert.deepEqual(guess, predictedStrongholds(424242, ctx.getFeet(), 1)[0])
  assert.ok(travelGoal(s, guess))
  assert.equal(travelGoal(s, s.destination), false)
  assert.equal(s.portal, undefined)
})

test('no seed starts local surveys and walks the perimeter without repeating a point', () => {
  const ctx = scene(base, null)
  assert.deepEqual(predictedStrongholds(null, base), [])
  const s = {}, seen = new Set()
  for (let i = 0; i < 49; i++) {
    const point = target(ctx, s)
    const offset = [point.x - base.x, point.z - base.z]
    assert.ok(offset.every(v => v % 64 === 0 && Math.abs(v) <= 192))
    seen.add(offset.join(','))
    advance(ctx, s, point)
  }
  assert.equal(seen.size, 49)
  assert.equal(s.portal, undefined)
})

test('a saved estimate and eight adjacent scans precede the next seed candidate', () => {
  const ctx = scene(base, 12345)
  const fix = { x: 10, z: -12 }
  const s = { departed: true, kitReady: true, triangulated: true, destination: fix, rays: [{ dx: 1, dz: 0 }] }
  for (let i = 0; i < 9; i++) {
    const point = target(ctx, s)
    assert.equal(Math.max(Math.abs(point.x - fix.x), Math.abs(point.z - fix.z)), i ? 64 : 0)
    assert.ok(travelGoal(s, point))
    advance(ctx, s, point)
  }
  const guess = target(ctx, s)
  assert.deepEqual(guess, predictedStrongholds(12345, base, 1)[0])
  assert.ok(travelGoal(s, guess))
  assert.equal(travelGoal(s, fix), false)
  assert.equal(s.portal, undefined)
})

test('walks that circle, a long stall, and a changed goal have independent attempt budgets', () => {
  const s = {}, guess = predictedStrongholds(12345, base, 1)[0]
  const sway = i => ({ ...base, x: base.x + (i % 2) * 6 })
  for (let i = 0; i < TRIES; i++) assert.ok(makingProgress(s, sway(i), guess))
  assert.equal(makingProgress(s, sway(TRIES), guess), false)
  const next = { ...guess, z: guess.z + 64 }
  for (let i = 0; i < STILL_TRIES; i++) assert.ok(makingProgress(s, base, next), String(i))
  assert.equal(makingProgress(s, base, next), false)
})

test('short swim legs that cumulatively gain ground keep the seed route', () => {
  const s = {}, guess = { x: 1000, z: 0 }
  for (let n = 0; n < 20; n++) assert.ok(makingProgress(s, { x: 7 * n, z: 0 }, guess))
})

test('observed portal or saved surface stops outbound water travel', () => {
  const guess = { x: 42, z: 76 }
  const s = { departed: true, kitReady: true, seedGuess: guess }
  assert.ok(travelGoal(s, guess))
  assert.equal(travelGoal({ ...s, portal: base }, guess), false)
  assert.equal(travelGoal({ ...s, surface: base }, guess), false)
})
