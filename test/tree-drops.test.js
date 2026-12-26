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
    runtime: { inventory: () => ({ known: true, items: logs ? [{ name: 'minecraft:oak_log', count: logs }] : [] }), host: () => ({ entities: { snapshot: () => drops.slice() } }) },
    hands: { walk: async at => { walks.push(at); feet = { ...at }; const i = drops.findIndex(d => Math.hypot(d.position.x - at.x, d.position.z - at.z) < 1); if (i >= 0) { drops.splice(i, 1); logs++ } return true } }
  }
  const tree = { logs: [{ x: 15322, y: 62, z: 11637 }, { x: 15322, y: 63, z: 11637 }] }
  assert.equal(await pickTreeDrops(ctx, tree), 2)
  assert.equal(walks.length, 2, 'the far drop is not gone to')
  assert.equal(logs, 2)
  assert.ok(lines.some(l => /原木 \+2/.test(l)), lines.join('\n'))
  assert.equal(await pickTreeDrops(ctx, tree), 0, 'nothing left near the foot')
})

// Live 2026-12-10 22:57-22:59 JST: eight logs of three trees lay 3-8 m off while the Bot asked 「log 0/1」.
test('logs lying near the Bot are gone to before another tree, each once', async () => {
  const { pickLooseLogs } = require('../src/modes/tree-drops')
  let feet = { x: 15308.6, y: 71, z: 11429.7 }
  const drops = [
    { runtimeId: 11, name: 'minecraft:acacia_log', position: { x: 15311.2, y: 71.1, z: 11432.8 } },
    { runtimeId: 12, name: null, position: { x: 15304.5, y: 71.1, z: 11432.7 } },
    { runtimeId: 13, name: 'minecraft:apple', position: { x: 15309, y: 71.1, z: 11430 } },
    { runtimeId: 14, name: 'minecraft:oak_log', position: { x: 15340, y: 71.1, z: 11430 } }
  ]
  const walks = []
  const ctx = { shared: {}, cancelled: () => false, getFeet: () => feet, log: () => {},
    runtime: { inventory: () => ({ items: [] }), host: () => ({ entities: { snapshot: () => drops.slice() } }) },
    hands: { walk: async at => { walks.push(at); feet = { ...at }; return true } } }
  assert.equal(await pickLooseLogs(ctx), true)
  assert.equal(walks.length, 2, 'the two logs within 16 m, not the apple nor the far log')
  assert.equal(await pickLooseLogs(ctx), false, 'each drop once')
})

test('a walk to a disappearing log does not announce a pickup without a received gain', async () => {
  for (const attempt of ['loose', 'tree']) for (const uncertain of [false, true]) {
    const lines = [], feet = { x: 0.5, y: 71, z: 0.5 }
    let drops = [{ runtimeId: 2, name: 'minecraft:oak_log', position: { ...feet } }]
    const ctx = { shared: {}, getFeet: () => feet, log: line => lines.push(line),
      runtime: { inventory: () => ({ known: !uncertain || !!drops.length, items: uncertain && !drops.length ? [{ name: 'minecraft:oak_log', count: 1 }] : [] }),
        host: () => ({ entities: { snapshot: () => drops } }) },
      hands: { walk: async () => { drops = []; return true } } }
    if (attempt === 'loose') await require('../src/modes/tree-drops').pickLooseLogs(ctx)
    else await pickTreeDrops(ctx, { logs: [{ x: 0, y: 71, z: 0 }] })
    assert.deepEqual(drops, [])
    assert.equal(lines.some(line => /拾いました|原木 \+/.test(line)), false, lines.join('\n'))
  }
})
