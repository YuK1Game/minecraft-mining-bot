'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { under } = require('../src/modes/dragon-tree')

// Live 2026-11-30 22:07 JST: oak logs at (15325, 74, 11537) and (15325, 78, 11537), air between them, leaves round
// the upper one. From beside the foot the leaves stood in the line of sight; the place to cut it from is on the lower log.
const world = cells => (x, y, z) => { const name = cells[`${x},${y},${z}`]; return { known: true, name: `minecraft:${name ?? 'air'}`, boundingBox: name ? 'block' : 'empty', extra: [] } }

test('an overhead log with the trunk under it gone is cut from the lower log right under it', () => {
  const getBlock = world({ '0,73,0': 'coarse_dirt', '0,74,0': 'oak_log', '0,78,0': 'oak_log', '1,77,0': 'oak_leaves', '-1,77,0': 'oak_leaves', '0,77,1': 'oak_leaves', '0,77,-1': 'oak_leaves' })
  assert.deepEqual(under(getBlock, { x: 0, y: 78, z: 0 }), { x: 0.5, y: 75, z: 0.5 })
})

test('a log with its own trunk right under it, or with nothing to stand on within reach, has no such place', () => {
  assert.equal(under(world({ '0,77,0': 'oak_log', '0,78,0': 'oak_log' }), { x: 0, y: 78, z: 0 }), null)
  assert.equal(under(world({ '0,78,0': 'oak_log' }), { x: 0, y: 78, z: 0 }), null)
})

// Live 2026-12-05 05:37-05:39 JST: the way into a trunk's column that was not there searched the walk's whole box
// (「NO_BUILD_ROUTE・調べたマス 23745」, 2-2.5 s each, 8 times on one tree). The burrow's search stays near the trunk.
test('the search for a way into the trunk column is bounded to the trunk\'s neighbourhood', async () => {
  const { BURROW_LIMITS } = require('../src/modes/dragon-tree')
  const { planBuildRouteAsync } = require('../src/movement/build-route')
  // Open ground everywhere, the target sealed in bedrock: no way exists.
  const getBlock = (x, y, z) => {
    if (Math.abs(x) <= 1 && Math.abs(z) <= 1 && y <= 71 && y >= 68) return { known: true, name: 'minecraft:bedrock', boundingBox: 'block', extra: [] }
    return y < 72 ? { known: true, name: 'minecraft:dirt', boundingBox: 'block', extra: [] } : { known: true, name: 'minecraft:air', boundingBox: 'empty', extra: [] }
  }
  const target = { x: 0, y: 70, z: 0 }
  const done = at => at.x === target.x && at.y === target.y && at.z === target.z
  const route = await planBuildRouteAsync({ getBlock, start: { x: 3, y: 72, z: 0 }, target, done, blocks: 0, refused: new Set(['0,70,0', '0,71,0']), ...BURROW_LIMITS })
  assert.equal(route.ok, false)
  assert.ok(route.expanded <= BURROW_LIMITS.maxNodes, String(route.expanded))
})
