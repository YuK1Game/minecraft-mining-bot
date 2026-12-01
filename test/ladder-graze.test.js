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

// Live 2026-12-01 16:53-17:19 JST, the same wall: the server held the body on the rung 0.12 into it with 0.66 of its
// height (feet 0.32 south of the centre at Y32.86). Before: no origin for the ladder, and the Bot hung for 25 minutes.
test('from the pose the server holds the body at, a frame may be in that wall as deep as the origin, never deeper', () => {
  const origin = { x: 0.5586, y: 32.8596, z: 0.8193 }, held = { ...plan, held: origin }
  assert.throws(() => safeBody(getBlock, physics, origin, plan), /LADDER_BODY_OBSTRUCTED/, 'not a graze')
  assert.equal(safeBody(getBlock, physics, origin, held), true, 'the origin itself')
  assert.equal(safeBody(getBlock, physics, { ...origin, y: 32.6 }, held), true, 'sliding down beside it')
  assert.equal(safeBody(getBlock, physics, { ...origin, z: 0.75 }, held), true, 'towards the column')
  assert.equal(safeBody(getBlock, physics, { ...origin, y: 32.1, z: 0.9 }, held), true, 'under the wall the doorway is open')
  assert.throws(() => safeBody(getBlock, physics, { ...origin, z: 0.83 }, held), /LADDER_BODY_OBSTRUCTED/, 'deeper than the origin')
  assert.throws(() => safeBody(getBlock, physics, { ...origin, z: 1.05 }, held), /LADDER_BODY_OBSTRUCTED/, 'out of the column while still in the wall')
  // A wall the origin was not in stays a wall.
  assert.throws(() => safeBody(getBlock, physics, { x: 0.5, y: 32.51, z: 0.76 }, { ...plan, held: { x: 0.5, y: 32.0, z: 0.5 } }), /LADDER_BODY_OBSTRUCTED/)
})
