'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { safeBody } = require('../src/movement/ladder-geometry')

// The foot of the live shaft: the ladder's column (0, *, 0), the landing's cells south of it open two high, and the
// wall over the landing at head height (0, 34, 1). Live 2026-11-30 20:12-20:25 JST the feet were 0.22 south of the
// column's centre at Y32.51 after a correction, the footprint 0.02 into that wall's cell.
const solidAt = (x, y, z) => x === 0 && z === 1 && y === 34
const getBlock = (x, y, z) => solidAt(x, y, z) ? { known: true, name: 'minecraft:stone', boundingBox: 'block', extra: [] } : { known: true, name: 'minecraft:air', boundingBox: 'empty', extra: [] }
const physics = { blockAt: ({ x, y, z }) => ({ shapes: solidAt(x, y, z) ? [[0, 0, 0, 1, 1, 1]] : [] }) }
const plan = { column: { x: 0, z: 0 }, facing: 3 }

test('a body on the rung in the ladder\'s column may graze a wall at the top of its head, next to the column, by 0.03', () => {
  assert.equal(safeBody(getBlock, physics, { x: 0.5, y: 32.51, z: 0.7197 }, plan), true)
  assert.throws(() => safeBody(getBlock, physics, { x: 0.5, y: 32.51, z: 0.7197 }, null), /LADDER_BODY_OBSTRUCTED/, 'only with the ladder\'s plan')
  assert.throws(() => safeBody(getBlock, physics, { x: 0.5, y: 32.51, z: 0.76 }, plan), /LADDER_BODY_OBSTRUCTED/, '0.06 into the wall is inside it')
  assert.throws(() => safeBody(getBlock, physics, { x: 0.5, y: 32.51, z: 1.2 }, plan), /LADDER_BODY_OBSTRUCTED/, 'a body in another cell is not grazing')
  assert.throws(() => safeBody(getBlock, physics, { x: 0.5, y: 33.2, z: 0.7197 }, plan), /LADDER_BODY_OBSTRUCTED/, 'a wall beside the body, not at the top of its head, is an obstruction')
})
