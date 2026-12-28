'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { createCombatExposure } = require('../src/combat/combat-exposure')

const air = { known: true, name: 'minecraft:air', boundingBox: 'empty' }
const stone = { known: true, name: 'minecraft:stone', boundingBox: 'block' }
function scene (solid) {
  const world = { getBlock: (x, y, z) => solid(x, y, z) ? stone : air, revision: () => 1 }
  const exposure = createCombatExposure({ world, entities: { motion: () => null }, scopeOf: () => 'scope' })
  const state = { phase: 'spawned', health: 20, dimension: 'overworld', runtimeEntityId: 1, position: { x: 0.5, y: 65.62, z: 0.5 } }
  const skeleton = { kind: 'mob', entityType: 'minecraft:skeleton', hostile: true, alive: true, positionKnown: true, dimension: 'overworld', runtimeId: 7, uniqueId: -7, position: { x: 9.5, y: 64, z: 0.5 } }
  return { exposure, state, skeleton }
}

test('an archer shooting over a one-block rise in front of it has attack sight', () => {
  // The block at the archer's feet level right in front of it hides its body
  // centre from the bot's eye, but not its eye.
  const { exposure, state, skeleton } = scene((x, y, z) => y < 64 || x === 8 && y === 64 && z === 0)
  const result = exposure.evaluate(skeleton, state)
  assert.equal(result.evidence.sight, true)
  assert.equal(result.intercept, true)
})

test('an archer behind a full wall has no attack sight', () => {
  const { exposure, state, skeleton } = scene((x, y, z) => y < 64 || x === 5 && y < 70)
  const result = exposure.evaluate(skeleton, state)
  assert.equal(result.evidence.sight, false)
  assert.equal(result.intercept, false)
})

test('one sight ray reads each sampled cell once and observes changes on its next call', () => {
  const blocks = new Map(), reads = []
  const world = { getBlock: (x, y, z) => { const key = `${x},${y},${z}`; reads.push(key); return blocks.get(key) ?? air } }
  const exposure = createCombatExposure({ world, entities: {}, scopeOf: () => 'scope' })
  const from = { x: 0.5, y: 65.62, z: 0.5 }, to = { x: 8.5, y: 65.62, z: 0.5 }
  assert.equal(exposure.sight(from, to), true)
  assert.ok(reads.length <= 9, `Eight-block ray did ${reads.length} terrain reads`)
  assert.equal(reads.length, new Set(reads).size)
  // A cache must not outlive this synchronous ray, even without a world revision.
  blocks.set('4,65,0', { known: false })
  assert.equal(exposure.sight(from, to), null)
  blocks.set('2,65,0', stone)
  assert.equal(exposure.sight(from, to), false)
  blocks.clear()
  assert.equal(exposure.sight(from, to), true)
})

test('a drowned swimming just beyond contact remains engageable only with a real sword ray in reach', () => {
  const state = { phase: 'spawned', health: 19, dimension: 'overworld', runtimeEntityId: 1, position: { x: 0.5, y: 63.62, z: 0.5 } }
  const target = { kind: 'mob', entityType: 'minecraft:drowned', hostile: true, alive: true, positionKnown: true,
    dimension: 'overworld', runtimeId: 2, uniqueId: -2, position: { x: 3.1, y: 62, z: 0.5 } }
  const water = { known: true, name: 'minecraft:water', boundingBox: 'empty' }
  let obstacle = water
  const check = createCombatExposure({ world: { getBlock: x => x === 1 ? obstacle : water }, entities: {}, scopeOf: () => 'same' })
  assert.equal(check.evaluate(target, state).intercept, true)
  for (obstacle of [stone, { known: false }, { ...water, name: 'minecraft:lava' }, { ...water, extra: [stone] }]) {
    assert.equal(check.evaluate(target, state).intercept, false)
  }
  obstacle = water
  target.position.x = 3.6
  assert.equal(check.evaluate(target, state).intercept, false)
})

test('a drowned at the body under water is a current threat; behind a wall it is not (live 2026-11-19 11:00 JST)', () => {
  const water = { known: true, name: 'minecraft:water', boundingBox: 'empty' }
  const pond = wall => ({ getBlock: (x, y, z) => y < 58 ? stone : wall && x === 1 ? stone : y <= 62 ? water : air, revision: () => 1 })
  const state = { phase: 'spawned', health: 19.2, dimension: 'overworld', runtimeEntityId: 1, position: { x: 0.5, y: 60.1 + 1.62, z: 0.5 } }
  const drowned = { kind: 'mob', entityType: 'minecraft:drowned', hostile: true, alive: true, positionKnown: true, dimension: 'overworld', runtimeId: 9, uniqueId: -9, position: { x: 1.6, y: 60, z: 0.5 } }
  const wet = createCombatExposure({ world: pond(false), entities: { motion: () => null }, scopeOf: () => 'scope' }).evaluate(drowned, state)
  assert.equal(wet.evidence.sight, false)
  assert.equal(wet.intercept, true)
  assert.equal(wet.awareness, 'observed_contact')
  const walled = createCombatExposure({ world: pond(true), entities: { motion: () => null }, scopeOf: () => 'scope' }).evaluate(drowned, state)
  assert.equal(walled.intercept, false)
})

test('a neutral mob that just hit the Bot is a current threat, even from a body floating off its floor', () => {
  // Live 2026-11-19 11:36 JST: an enderman 2.6 m away, 1.2 below, hit three times; the feet cell and the one below were air.
  const world = { getBlock: (x, y, z) => y < 60 ? stone : air, revision: () => 1 }
  let at = null
  const exposure = createCombatExposure({ world, entities: { motion: () => null }, scopeOf: () => 'scope', recentDamageAt: () => at })
  const state = { phase: 'spawned', health: 13, dimension: 'overworld', runtimeEntityId: 1, position: { x: 0.5, y: 67.62, z: 0.5 } }
  const enderman = { kind: 'mob', entityType: 'minecraft:enderman', hostile: false, alive: true, positionKnown: true, dimension: 'overworld', runtimeId: 9, uniqueId: -9, position: { x: 2.8, y: 64.8, z: 0.5 } }
  assert.equal(exposure.evaluate(enderman, state).intercept, false)
  at = Date.now() - 1000
  const hit = exposure.evaluate(enderman, state)
  assert.equal(hit.intercept, true)
  assert.equal(hit.awareness, 'observed_attack')
  // Old damage, a far one, and one behind a wall stay declined.
  at = Date.now() - 6000
  assert.equal(exposure.evaluate(enderman, state).intercept, false)
  at = Date.now() - 1000
  assert.equal(exposure.evaluate({ ...enderman, position: { x: 6.5, y: 66, z: 0.5 } }, state).intercept, false)
  const walled = createCombatExposure({ world: { getBlock: (x, y, z) => y < 60 || x === 1 ? stone : air, revision: () => 1 }, entities: {}, scopeOf: () => 'scope', recentDamageAt: () => at })
  assert.equal(walled.evaluate(enderman, state).intercept, false)
})
