'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { buildGate } = require('../src/modes/dragon-nether-portal')

function scene () {
  const edits = new Map([['14,65,0', 'leaf_litter'], ['15,65,0', 'short_grass']]), mined = []
  const getBlock = (x, y, z) => {
    const support = x >= 11 && x <= 18 && z >= -2 && z <= 1
    const name = edits.get([x, y, z].join()) ?? (y < 65 ? support ? 'grass_block' : 'water' : 'air')
    if (name === '?') return { known: false }
    return { known: true, name: 'minecraft:' + name, boundingBox: ['air', 'short_grass', 'leaf_litter', 'water'].includes(name) ? 'empty' : 'block', extra: [] }
  }
  const feet = { x: 13.5, y: 65, z: 0.5 }
  const ctx = { shared: { expeditionStarterOnly: true, playerHouse: { origin: { x: 0, y: 64, z: 0 } } },
    memory: { early: { reserveReady: true }, stage: 'nether' }, getFeet: () => feet, where: () => ({ ...feet, y: feet.y + 1.62 }),
    getBlock, cancelled: () => false, runtime: { raw: () => ({ dimension: 'overworld' }) },
    hands: { canMine: () => true, mine: async p => { mined.push(p); return true }, walk: async () => false } }
  return { ctx, mined, edits }
}

test('gate construction clears only received ground plants and waits for real air before selecting the pad', async () => {
  const { ctx, mined, edits } = scene(), n = {}
  const step = () => buildGate(ctx, n)
  await step()
  assert.equal(mined.length, 1)
  assert.equal(mined[0].expectedName, 'minecraft:leaf_litter')
  assert.equal(n.site, undefined, 'the mining call alone proves nothing')
  edits.set('14,65,0', 'air')
  await step()
  assert.equal(mined.length, 2)
  assert.equal(mined[1].expectedName, 'minecraft:short_grass')
  assert.equal(n.site, undefined)
  edits.set('15,65,0', 'air')
  await step()
  assert.deepEqual(n.site, { x: 14, y: 65, z: 0 })
})

test('unknown cells, liquid, a protected plant and existing structures rule out an optional gate pad', async () => {
  for (const obstruction of ['?', 'water', 'chest', 'oak_log', 'torch', 'protected']) {
    const { ctx, edits, mined } = scene(), n = {}
    if (obstruction === 'protected') {
      const get = ctx.getBlock
      ctx.getBlock = (x, y, z) => ({ ...get(x, y, z), protected: x === 14 && y === 65 && z === 0 })
    } else edits.set('15,65,0', obstruction)
    await buildGate(ctx, n)
    assert.equal(n.site, undefined)
    assert.equal(mined.length, 0)
  }
})
