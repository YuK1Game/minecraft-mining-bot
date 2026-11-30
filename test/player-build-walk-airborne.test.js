'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { buildWalk } = require('../src/modes/player-build-walk')

// Live 2026-12-01 07:52 JST: after a pillar step whose block was refused, the next plan was made while the Bot was still
// in the air one cell up, and asked for a pillar step from a place with nothing under it.
test('a round plans from where the Bot has landed, not from the top of a jump', async () => {
  const solid = { known: true, name: 'minecraft:stone', boundingBox: 'block' }, air = { known: true, name: 'minecraft:air', boundingBox: 'empty' }
  let y = 80.2, reads = 0
  const ports = { feet: () => ({ x: 0.5, y, z: 0.5 }), block: (bx, by) => by < 79 ? solid : air, walk: async () => true, fill: () => 4 }
  const starts = []
  const plan = async options => { starts.push({ ...options.start }); return { ok: false, code: 'NO_BUILD_ROUTE', expanded: 1 } }
  const sleep = async () => { reads++; y = Math.max(79, y - 0.6) }
  await buildWalk({ ports, target: { x: 5, y: 79, z: 0 }, plan, sleep, rounds: 1 })
  assert.deepEqual(starts[0], { x: 0, y: 79, z: 0 })
  assert.ok(reads >= 2, 'it waited for the landing')
})
