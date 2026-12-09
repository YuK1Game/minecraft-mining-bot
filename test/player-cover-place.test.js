'use strict'

// Live 2026-12-09 14:57:49-14:59:03 JST: 「間にブロックを 0 個置きました」 three times with 133 cobblestone carried.
const test = require('node:test'), assert = require('node:assert/strict')
const { placeCover } = require('../src/modes/cover-place')

function ports ({ solid = [], plain = false, bridgeNeedsUnder = true } = {}) {
  const blocks = new Set(solid), calls = []
  const key = p => `${p.x},${p.y},${p.z}`
  return {
    calls, blocks,
    block: (x, y, z) => ({ known: true, name: blocks.has(`${x},${y},${z}`) ? 'minecraft:stone' : 'minecraft:air', boundingBox: blocks.has(`${x},${y},${z}`) ? 'block' : 'empty' }),
    place: async cell => { calls.push(['place', key(cell)]); if (plain) { blocks.add(key(cell)); return true } return false },
    bridge: async cell => {
      calls.push(['bridge', key(cell)])
      const supported = [[0, -1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]].some(([dx, dy, dz]) => blocks.has(`${cell.x + dx},${cell.y + dy},${cell.z + dz}`))
      if (!supported && bridgeNeedsUnder) return false
      blocks.add(key(cell)); return true
    }
  }
}

test('a cell that already holds a block is wall already', async () => {
  const p = ports({ solid: ['1,64,0'] })
  assert.equal(await placeCover(p, { x: 1, y: 64, z: 0 }), true)
  assert.deepEqual(p.calls, [])
})

test('a refused plain placement is tried against the block under it or a side', async () => {
  const p = ports({ solid: ['1,63,0'] })
  assert.equal(await placeCover(p, { x: 1, y: 64, z: 0 }), true)
  assert.deepEqual(p.calls, [['place', '1,64,0'], ['bridge', '1,64,0']])
})

test('over air with nothing beside, a block goes under it first', async () => {
  const p = ports({ solid: ['1,62,0'] })
  assert.equal(await placeCover(p, { x: 1, y: 64, z: 0 }), true)
  assert.deepEqual(p.calls.map(c => c.join(' ')), ['place 1,64,0', 'bridge 1,64,0', 'bridge 1,63,0', 'bridge 1,64,0'])
})

test('a stop between tries ends it', async () => {
  const p = ports({ solid: ['1,62,0'] })
  assert.equal(await placeCover(p, { x: 1, y: 64, z: 0 }, { stop: () => true }), false)
  assert.deepEqual(p.calls, [['place', '1,64,0']])
})
