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

// Live 2026-12-04 05:49-06:03 JST: pure-walk routes of 26-53 steps took 4 steps per walk call (14 stop-and-go walks),
// and uphill approach from the mine entrance (Y71 -> Y78) failed because standY searched only +4 vertically.
test('buildWalk batches up to 12 plain walk steps into one walk call and advances on partial landing without backtracking', async () => {
  let feet = { x: 0.5, y: 1, z: 0.5 }
  const walks = []
  const steps = Array.from({ length: 15 }, (_, i) => ({ kind: 'walk', dig: [], to: { x: i + 1, y: 1, z: 0 } }))
  const out = await buildWalk({
    ports: {
      feet: () => feet,
      block: (x, y) => ({ known: true, name: y <= 0 ? 'minecraft:stone' : 'minecraft:air', boundingBox: y <= 0 ? 'block' : 'empty' }),
      walk: async at => {
        walks.push(Math.floor(at.x))
        // Simulate server correction stopping partway at x=6 on the first long run.
        feet = walks.length === 1 ? { x: 6.5, y: 1, z: 0.5 } : { ...at }
        return Math.floor(feet.x) === Math.floor(at.x)
      },
      canMine: () => false, fill: () => 0
    },
    target: { x: 15.5, y: 1, z: 0.5 },
    done: at => at.x === 15 && at.y === 1 && at.z === 0,
    rounds: 1,
    plan: async () => ({ ok: true, steps, dig: 0, shaft: 0, stack: 0, bridge: 0, hurt: 0, expanded: 16 })
  })
  assert.equal(out.ok, true)
  assert.deepEqual(walks, [12, 15], 'first run aimed 12 steps ahead, landed at 6, then continued forward to 15 without backtracking')
})

test('scaffold approach climbs slopes up to +8 vertically instead of failing with no walk attempted', async () => {
  const { createScaffoldPorts } = require('../src/modes/player-scaffold-ports')
  let feet = { x: 0.5, y: 71, z: 0.5 }
  const walks = []
  const surface = x => x <= 2 ? 70 : Math.min(77, 70 + Math.floor((x - 1) * 0.8))
  const ports = createScaffoldPorts({
    getBlock: (x, y) => ({ known: true, name: y <= surface(x) ? 'minecraft:stone' : 'minecraft:air', boundingBox: y <= surface(x) ? 'block' : 'empty' }),
    getFeet: () => feet,
    getMotion: () => ({ phase: 'idle' }),
    operations: { movement: { start: target => { walks.push({ ...target }); feet = { ...target }; return true } } },
    pillarStep: async () => ({}),
    sleep: async () => {}
  })
  const ok = await ports.approach({ x: 20.5, y: 82, z: 0.5 }, 8)
  assert.equal(ok, true)
  assert.ok(walks.length >= 1 && walks[0].y >= 76, `expected uphill hop above +4, got ${JSON.stringify(walks)}`)
})
