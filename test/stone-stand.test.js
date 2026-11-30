'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { hasStoneStand, stoneStands } = require('../src/modes/dragon-stone-cover')

// A world of named cells; everything else is received air.
function world (solid) {
  const cells = new Map()
  for (const [x, y, z, name = 'stone'] of solid) cells.set(`${x},${y},${z}`, name)
  const getBlock = (x, y, z) => { const name = cells.get(`${x},${y},${z}`); return { known: true, position: { x, y, z }, name: `minecraft:${name ?? 'air'}`, boundingBox: name ? 'block' : 'empty', extra: [] } }
  return { getBlock, getFeet: () => ({ x: 0.5, y: 65, z: 0.5 }) }
}
const floor = y => { const out = []; for (let x = -4; x <= 4; x++) for (let z = -4; z <= 4; z++) out.push([x, y, z]); return out }

// Live 2026-11-30 13:49 JST: six stones in a cliff face, none with a place to take it from, and a trip of 56 m.
test('a stone on the ground beside open floor has a place to take it from', () => {
  const ctx = world([...floor(64), [2, 65, 0]])
  assert.equal(hasStoneStand(ctx, { x: 2, y: 65, z: 0 }, [0, 1, 2, -1], { forPickup: true }), true)
  const first = stoneStands(ctx, { x: 2, y: 65, z: 0 }, [0, 1, 2, -1], { forPickup: true }).next().value
  assert.ok(Math.abs(first.x - 2.5) <= 1.01 && Math.abs(first.z - 0.5) <= 1.01 && first.y === 65, JSON.stringify(first))
})

test('a stone high in a cliff face, with nowhere to stand within reach of it, has none', () => {
  const cliff = []
  for (let y = 65; y <= 74; y++) for (let z = -4; z <= 4; z++) for (let x = 2; x <= 4; x++) cliff.push([x, y, z])
  const ctx = world([...floor(64), ...cliff])
  assert.equal(hasStoneStand(ctx, { x: 2, y: 70, z: 0 }, [0, 1, 2, -1], { forPickup: true }), false)
  assert.equal(hasStoneStand(ctx, { x: 2, y: 65, z: 0 }, [0, 1, 2, -1], { forPickup: true }), true, 'the foot of the same cliff has one')
})

// Live 2026-11-30 14:33 JST: six stones with a place each, no walk to any of the places, six refusals in 90 ms.
test('with the cells a walk leads to, a place across a gap is not one', () => {
  const { walkableCells } = require('../src/modes/player-drops')
  // Two floors at y 64: x -4..0 where the Bot stands, x 4..8 beyond a gap three wide; the stone stands on the far one.
  const cells = []
  for (let z = -2; z <= 2; z++) { for (let x = -4; x <= 0; x++) cells.push([x, 64, z]); for (let x = 4; x <= 8; x++) cells.push([x, 64, z]) }
  const ctx = world([...cells, [6, 65, 0]])
  const reach = walkableCells({ x: 0.5, y: 65 + 1.62, z: 0.5 }, ctx.getBlock)
  assert.ok(reach.size > 1)
  assert.equal(hasStoneStand(ctx, { x: 6, y: 65, z: 0 }, [0, 1, 2, -1], { forPickup: true }), true, 'a place there is')
  assert.equal(hasStoneStand(ctx, { x: 6, y: 65, z: 0 }, [0, 1, 2, -1], { forPickup: true, reach }), false, 'no walk leads to it')
})
