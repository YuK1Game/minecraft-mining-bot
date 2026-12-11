'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { toMouth, mouthOf, TRIES, REST_MS } = require('../src/modes/nether/gate-mouth')

const gate = { x: 1932, y: 73, z: 1456 }
const pending = reason => ({ done: false, reason })
// Stairs from (1934,73,1459) up to Y90 southward, and a stub of old stairs beside them that leads nowhere.
function record () {
  const dug = new Set()
  for (let i = 0; i <= 17; i++) for (const h of [0, 1, 2]) dug.add(`1934,${73 + i + h},${1459 + i}`)
  for (let z = 1477; z <= 1600; z++) for (const h of [0, 1]) dug.add(`1934,90,${z}`.replace('90', String(90 + h)))
  for (const h of [0, 1]) { dug.add(`1933,${73 + h},1458`); dug.add(`1933,${73 + h},1457`) }
  return dug
}
const left = p => Math.abs(1960 - p.x) + Math.abs(1832 - p.z) + Math.abs(114 - p.y)

test('the mouth is the dug cell nearest the gate that leads on, and it is kept', () => {
  const nether = { gate }, dug = record()
  assert.deepEqual(mouthOf(nether, dug, left), { x: 1934, y: 73, z: 1459 })
  assert.deepEqual(nether.gateMouth, { x: 1934, y: 73, z: 1459 })
  // Kept while its cells are on record, also when a nearer cell that leads on is dug later.
  dug.add('1933,73,1459'); dug.add('1933,74,1459')
  assert.deepEqual(mouthOf(nether, dug, left), { x: 1934, y: 73, z: 1459 })
})

test('by the gate the Bot walks to the mouth with the fight stood down, wherever it was knocked to', async () => {
  for (const at of [{ x: 1932, y: 73, z: 1456 }, { x: 1933, y: 73, z: 1455 }, { x: 1930, y: 73, z: 1458 }, { x: 1933, y: 73, z: 1457 }]) {
    const nether = { gate }, shared = {}, walked = []
    const out = await toMouth({ shared }, nether, at, record(), left, { pending, now: 1000, walk: async p => { walked.push([p, shared.gateRetreat?.until]); return true } })
    assert.match(out.reason, /ゲートから地下通路の入口（1934, 73, 1459）へ入ります/)
    assert.deepEqual(walked, [[{ x: 1934, y: 73, z: 1459 }, 4000]])
  }
})

test('on the dug way, at the mouth, or away from the gate nothing is asked', async () => {
  const walk = async () => { throw new Error('no walk') }
  const nether = { gate }
  assert.equal(await toMouth({ shared: {} }, nether, { x: 1934, y: 73, z: 1459 }, record(), left, { pending, walk }), null)
  assert.equal(await toMouth({ shared: {} }, nether, { x: 1934, y: 75, z: 1461 }, record(), left, { pending, walk }), null)
  assert.equal(await toMouth({ shared: {} }, nether, { x: 1934, y: 90, z: 1500 }, record(), left, { pending, walk }), null)
  assert.equal(await toMouth({ shared: {} }, nether, { x: 1950, y: 73, z: 1456 }, record(), left, { pending, walk }), null)
})

test('a refused walk gives the fight its turn back, and three in a row rest the rule', async () => {
  const nether = { gate }, shared = {}, lines = []
  const ctx = { shared, log: line => lines.push(line) }
  const at = { x: 1932, y: 73, z: 1456 }
  for (let i = 0; i < TRIES - 1; i++) {
    assert.notEqual(await toMouth(ctx, nether, at, record(), left, { pending, now: 1000 + i, walk: async () => false }), null)
    assert.equal(shared.gateRetreat, undefined)
  }
  assert.equal(await toMouth(ctx, nether, at, record(), left, { pending, now: 2000, walk: async () => false }), null)
  assert.match(lines[0], /入口（1934, 73, 1459）へ 3 回歩けなかったため、60 秒はこれまでの決まりで道を選びます/)
  assert.equal(await toMouth(ctx, nether, at, record(), left, { pending, now: 3000, walk: async () => true }), null, 'resting')
  assert.notEqual(await toMouth(ctx, nether, at, record(), left, { pending, now: 2000 + REST_MS + 1, walk: async () => true }), null)
})

test('brought back to the mouth again and again in a short time, the rule rests', async () => {
  const { LOOP_WALKS } = require('../src/modes/nether/gate-mouth')
  const nether = { gate }, shared = {}, said = []
  const ctx = { shared, log: line => said.push(line) }
  const walk = async () => true
  for (let i = 0; i < LOOP_WALKS; i++) assert.match((await toMouth(ctx, nether, { x: 1933, y: 73, z: 1455 }, record(), left, { pending, now: 1000 + i * 1600, walk })).reason, /入ります/)
  assert.equal(await toMouth(ctx, nether, { x: 1933, y: 73, z: 1455 }, record(), left, { pending, now: 1000 + LOOP_WALKS * 1600, walk }), null)
  assert.match(said.join('\n'), /戻されたため/)
  assert.equal(await toMouth(ctx, nether, { x: 1933, y: 73, z: 1455 }, record(), left, { pending, now: 1000 + LOOP_WALKS * 1600 + 1000, walk }), null)
  assert.ok(await toMouth(ctx, nether, { x: 1933, y: 73, z: 1455 }, record(), left, { pending, now: 1000 + LOOP_WALKS * 1600 + REST_MS + 1, walk }))
})
