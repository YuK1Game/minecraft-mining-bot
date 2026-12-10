'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { pickTreeDrops } = require('../src/modes/tree-drops')

// Live 2026-12-10 22:39 JST: 7 logs felled at the water's edge, two floated beside the trunk, none in the bag.
test('the drops round a felled trunk are walked to once and the gain in logs is said', async () => {
  let feet = { x: 15327.2, y: 65, z: 11634.5 }, logs = 0
  const drops = [
    { runtimeId: 1, position: { x: 15322.39, y: 62.55, z: 11636.6 } },
    { runtimeId: 2, position: { x: 15322.02, y: 62.58, z: 11638.66 } },
    { runtimeId: 3, position: { x: 15360, y: 62.5, z: 11636 } }
  ]
  const lines = [], walks = []
  const ctx = {
    cancelled: () => false,
    getFeet: () => feet,
    log: line => lines.push(line),
    runtime: { inventory: () => ({ items: logs ? [{ name: 'minecraft:oak_log', count: logs }] : [] }), host: () => ({ entities: { snapshot: () => drops.slice() } }) },
    hands: { walk: async at => { walks.push(at); feet = { ...at }; const i = drops.findIndex(d => Math.hypot(d.position.x - at.x, d.position.z - at.z) < 1); if (i >= 0) { drops.splice(i, 1); logs++ } return true } }
  }
  const tree = { logs: [{ x: 15322, y: 62, z: 11637 }, { x: 15322, y: 63, z: 11637 }] }
  assert.equal(await pickTreeDrops(ctx, tree), 2)
  assert.equal(walks.length, 2, 'the far drop is not gone to')
  assert.equal(logs, 2)
  assert.ok(lines.some(l => /原木 \+2/.test(l)), lines.join('\n'))
  assert.equal(await pickTreeDrops(ctx, tree), 0, 'nothing left near the foot')
})
