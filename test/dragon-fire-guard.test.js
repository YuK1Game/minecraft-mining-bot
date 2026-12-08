'use strict'
// Live 2026-12-09 01:21:41-51 JST (nether (1946, 85, 1496)): a ghast's fire under the Bot burned it from 19.6 to 0 in ten
// seconds while the fortress tunnel step, then the walk back to the gate, held the work. Any expedition step now steps
// out of fire first.
const test = require('node:test')
const assert = require('node:assert/strict')
const { fireGuard } = require('../src/modes/dragon-fire-guard')

const solid = () => ({ known: true, name: 'minecraft:netherrack', boundingBox: 'block', extra: [] })
const air = () => ({ known: true, name: 'minecraft:air', boundingBox: 'empty', extra: [] })
const fire = () => ({ known: true, name: 'minecraft:fire', boundingBox: 'empty', extra: [] })
const world = overrides => (x, y, z) => overrides[`${x},${y},${z}`] ?? (y <= 83 ? solid() : air())

function ctxAt (feet, getBlock, walked, logs = []) {
  return { getFeet: () => feet, getBlock, hands: { walk: async p => { walked.push(p); return true } }, log: line => logs.push(line) }
}

test('a body in fire steps out at full health, before the work', async () => {
  const walked = []
  const out = await fireGuard({ ctx: ctxAt({ x: 1946.5, y: 84, z: 1496.5 }, world({ '1946,84,1496': fire() }), walked), shared: {}, raw: { health: 18.4 } })
  assert.equal(out?.phase, 'recovering')
  assert.equal(walked.length, 1)
  assert.notDeepEqual([Math.floor(walked[0].x), Math.floor(walked[0].z)], [1946, 1496])
})

test('burning beside a fire steps away; burning in the open, or no fire at all, leaves the work alone', async () => {
  const walked = []
  const shared = {}
  const near = await fireGuard({ ctx: ctxAt({ x: 1946.5, y: 84, z: 1496.5 }, world({ '1947,84,1496': fire() }), walked), shared, raw: { health: 15, onFire: true } })
  assert.equal(near?.phase, 'recovering')
  const open = await fireGuard({ ctx: ctxAt({ x: 1946.5, y: 84, z: 1496.5 }, world({}), walked), shared, raw: { health: 15, onFire: true } })
  assert.equal(open, null)
  const none = await fireGuard({ ctx: ctxAt({ x: 1946.5, y: 84, z: 1496.5 }, world({}), walked), shared, raw: { health: 15 } })
  assert.equal(none, null)
  assert.equal(walked.length, 1)
})

test('in fire with every cell by lava it says why no step was taken', async () => {
  const walked = [], logs = []
  const lava = { known: true, name: 'minecraft:lava', boundingBox: 'empty', extra: [] }
  const getBlock = (x, y, z) => x === 1946 && y === 84 && z === 1496 ? fire() : y === 84 && (x + z) % 2 === 0 ? lava : y <= 83 ? solid() : air()
  const out = await fireGuard({ ctx: ctxAt({ x: 1946.5, y: 84, z: 1496.5 }, getBlock, walked, logs), shared: {}, raw: { health: 18 } })
  assert.equal(out, null)
  assert.equal(walked.length, 0)
  assert.match(logs[0], /6m 以内にありません/)
})
