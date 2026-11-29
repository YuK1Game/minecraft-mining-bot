'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { buildWalk, arrival } = require('../src/modes/player-build-walk')
const { planBuildRoute } = require('../src/movement/build-route')

// Stone up to y 77 with a 3×3 pit down to y 68: the pocket a cobblestone gathering leaves beside a building plot.
const getBlock = (x, y, z) => {
  const pit = x >= 0 && x <= 2 && z >= 0 && z <= 2 && y >= 68
  return y <= 77 && !pit ? { known: true, name: 'minecraft:stone', boundingBox: 'block', extra: [], natural: true } : { known: true, name: 'minecraft:air', boundingBox: 'empty', extra: [] }
}

test('a done that takes no cell is read as arrival at the target cell, so the plan can end', () => {
  const target = { x: 8.5, y: 78, z: 8.5 }
  let feet = { x: 1.5, y: 68, z: 1.5 }
  const here = () => Math.hypot(feet.x - target.x, feet.z - target.z) < 0.5 && Math.abs(feet.y - target.y) < 0.2
  const start = { x: 1, y: 68, z: 1 }
  // As it was asked before: false for every cell of the plan, and the search runs to its limit.
  assert.equal(planBuildRoute({ getBlock, start, target: { x: 8, y: 78, z: 8 }, done: here, maxNodes: 3000 }).code, 'BUILD_ROUTE_SEARCH_LIMIT')
  const done = arrival(here, target)
  const route = planBuildRoute({ getBlock, start, target: { x: 8, y: 78, z: 8 }, done })
  assert.equal(route.ok, true, route.code)
  assert.deepEqual(route.steps.at(-1).to, { x: 8, y: 78, z: 8 })
  // Where the Bot stands is still asked of the caller's own answer.
  assert.equal(done({ x: 1, y: 68, z: 1 }), false)
  feet = { x: 8.5, y: 78, z: 8.5 }
  assert.equal(done({ x: 1, y: 68, z: 1 }), true)
  // A done that takes the cell is left as it is.
  const own = at => at.y === 70
  assert.equal(arrival(own, target), own)
})

test('the walk plans with that arrival and reports the way it found', async () => {
  const target = { x: 8.5, y: 78, z: 8.5 }
  const feet = { x: 1.5, y: 68, z: 1.5 }
  const asked = []
  const out = await buildWalk({ ports: { feet: () => feet, block: getBlock, walk: async () => false, canMine: () => false, fill: () => 0 }, target,
    done: () => false, rounds: 1, plan: async options => { asked.push(options.done({ x: 8, y: 78, z: 8 })); return { ok: false, code: 'NO_BUILD_ROUTE', expanded: 1, steps: [] } } })
  assert.deepEqual(asked, [true])
  assert.equal(out.code, 'NO_BUILD_ROUTE')
})
