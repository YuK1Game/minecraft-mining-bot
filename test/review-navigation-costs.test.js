'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createNavigator } = require('../src/movement/navigation')
const { planCoarseRoute } = require('../src/travel/coarse-route')

// A descent can pay the horizontal and vertical progress on the same edge.
// The old Manhattan-plus-height heuristic selected cost 13.7 here, while the
// cheapest collision-valid route has cost 13.1. The table is received terrain.
const tops = [
  [64, 64, 65, 63, 63, 63, 64],
  [64, 63, 65, 65, 65, 66, 63],
  [65, 66, 63, 63, 65, 66, 63],
  [65, 64, 66, 63, 65, 65, 64],
  [64, 66, 64, 66, 66, 66, 63],
  [64, 64, 65, 65, 64, 66, 65],
  [64, 63, 63, 63, 63, 63, 64]
]
const cell = solid => ({ known: true, name: solid ? 'minecraft:stone' : 'minecraft:air', boundingBox: solid ? 'block' : 'empty', properties: {}, extra: [] })
const edgeCost = dy => 1 + Math.abs(dy) * 0.3 + (dy > 0 ? 0.8 : 0)

// Independent exhaustive shortest-path reference on this full-cube heightmap.
// No heuristic, collision adapter or production search helper is reused.
function cheapest (start, goal) {
  const distance = new Map([[start.join(','), 0]]), pending = [[0, ...start]]
  while (pending.length) {
    pending.sort((a, b) => a[0] - b[0])
    const [cost, x, z] = pending.shift()
    if (cost !== distance.get(`${x},${z}`)) continue
    if (x === goal[0] && z === goal[1]) return cost
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = x + dx, nz = z + dz, height = tops[nz]?.[nx]
      if (height == null || Math.abs(height - tops[z][x]) > 1) continue
      const next = cost + edgeCost(height - tops[z][x]), key = `${nx},${nz}`
      if (next < (distance.get(key) ?? Infinity)) { distance.set(key, next); pending.push([next, nx, nz]) }
    }
  }
  return Infinity
}

test('real local plans match the cheapest walk/jump/drop route including goal-height tolerance', async () => {
  const world = { revision: () => 1, getBlock: (x, y, z) => tops[z]?.[x] == null ? { known: false } : cell(y <= tops[z][x]) }
  const navigator = createNavigator({ world })
  const initial = navigator.physics.fromServer({ position: { x: 0.5, y: 67.62, z: 3.5 }, rotation: { yaw: -90, pitch: 0 }, gameMode: 'survival' })
  const optimum = cheapest([0, 3], [6, 3])
  assert.ok(Math.abs(optimum - 13.1) < 1e-9)
  for (const y of [65, 65.25, 64.75, undefined]) {
    const target = { x: 6.5, z: 3.5, ...(y == null ? {} : { y }) }
    const route = await navigator.planAsync(initial, target, { maxDistance: 12, maxExpanded: 1500 })
    assert.equal(route.ready, true, route.reason)
    let previous = initial.position, cost = 0
    for (const point of route.waypoints) {
      cost += edgeCost(point.position.y - previous.y)
      previous = point.position
    }
    assert.ok(Math.abs(cost - optimum) < 1e-9, `goal y=${y}: route cost ${cost}, optimum ${optimum}`)
    assert.equal(route.target.y, 65)
    assert.equal(route.serverConfirmed, false)
  }
})

test('coarse search spends its node limit on current records and reaches a weighted goal', () => {
  const getBlock = (x, y, z) => x < 0 || z < 0 || x >= 20 || z >= 20 ? { known: false } : cell(y < 65)
  const costPolicy = {
    stepCost: ({ diagonal, x, z }) => (diagonal ? Math.SQRT2 : 1) * (1 + (x * 613 + z * 1193 + x * z * 389) % 17),
    digStepCost: () => 100
  }
  const options = { getBlock, start: { x: 0.5, y: 65, z: 0.5 }, goal: { x: 19.5, z: 19.5 }, arriveM: 0, costPolicy }
  const reference = planCoarseRoute({ ...options, maxNodes: 10000 })
  const bounded = planCoarseRoute({ ...options, maxNodes: 400 })
  assert.equal(reference.reached, true)
  assert.equal(bounded.reached, true, 'obsolete heap entries must not exhaust the 400-cell budget')
  assert.ok(bounded.staleDiscarded > 0)
  assert.ok(bounded.expanded <= 400)
  assert.deepEqual(bounded.path, reference.path)
})
