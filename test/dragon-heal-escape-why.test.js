'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { escapeHazard } = require('../src/modes/dragon-heal-escape')

// Live 2026-12-10 00:56 JST: three refused escape walks left no reason in the log.
test('a refused escape walk names each refusal', async () => {
  const getBlock = (x, y, z) => y === 70 ? { known: true, name: 'minecraft:netherrack', boundingBox: 'block' } : { known: true, name: 'minecraft:air', boundingBox: 'empty' }
  const lines = []
  const ctx = { getBlock, log: line => lines.push(line), hands: { walk: async () => false, why: () => 'Lava prediction unsupported' } }
  const out = await escapeHazard({ ctx, shared: {}, feet: { x: 0.5, y: 71, z: 0.5 }, inFire: true, onFire: false, losingHealth: false })
  assert.equal(out, null)
  assert.equal(lines.length, 1)
  assert.match(lines[0], /近い 3 マスへ歩けませんでした \[.+:Lava prediction unsupported \/ .+ \/ .+\]/)
})
