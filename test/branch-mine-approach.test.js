'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { exhausted, LIMIT, INTERRUPT_MS } = require('../src/modes/mining/mine-approach')

function scene () {
  const branch = {}, foes = []
  let time = 0, feet = { x: 0, y: -10.5, z: 0 }
  const target = { ...feet, x: 48 }
  const ctx = { now: () => time, getFeet: () => feet, runtime: { hostiles: () => foes } }
  const miss = (x, detail = 'No safe route found', code = 'MINE_WALK_REFUSED') => {
    const from = feet
    feet = { ...feet, x }
    return exhausted(ctx, branch, 'B', target, from, { code, detail })
  }
  return { branch, foes, miss, tick: n => { time += n } }
}

test('a slime at the junction and a combat handoff do not abandon the whole unopened branch', () => {
  const { branch, foes, miss, tick } = scene()
  assert.equal(miss(20), false)
  foes.push({ position: { x: 25, y: -10.5, z: 0 }, alive: true })
  for (let i = 0; i < 5; i++) { assert.equal(miss(20), false); tick(10000) }
  foes.pop()
  assert.equal(miss(20, 'WALK_SHORT:user_behavior'), false)
  assert.equal(miss(32), false)
  assert.equal(branch.approachMiss.count, 0)
  assert.equal(branch.progress, undefined)
  assert.equal(miss(32), false)
  assert.equal(miss(32), false)
  assert.equal(miss(32), true)
})

test('a repeated interruption is bounded and retreating and returning does not renew progress', () => {
  const { branch, miss, tick } = scene()
  const cut = x => miss(x, 'Movement input timer stalled')
  assert.equal(cut(16), false)
  assert.equal(cut(10), false)
  tick(INTERRUPT_MS)
  assert.equal(cut(16), false)
  assert.equal(cut(10), false)
  assert.equal(cut(16), true)
  assert.equal(branch.approachMiss.count, LIMIT)
  assert.equal(cut(32), true)
})

test('a blocked or unknown corridor keeps the existing three-strike rule even in combat', () => {
  for (const code of ['MINE_ROUTE_UNKNOWN', 'MINE_ROUTE_BLOCKED']) {
    const { foes, miss } = scene()
    foes.push({ alive: true, positionKnown: false })
    for (let i = 1; i <= LIMIT; i++) assert.equal(miss(i, 'combat', code), i === LIMIT)
  }
})
