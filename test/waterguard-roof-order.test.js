'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { roofDistances, roofRank } = require('../src/modes/house/waterguard-roof-order')

// A 4×1 roof row beside one collar at x 0: the cell farthest from the collar is watered first (live 2026-12-03 23:28 JST,
// dry islands left between watered roof slabs).
test('roof watering goes farthest from the hatch collars first; unplaced or watered cells are no way', () => {
  const at = x => ({ x, y: 82, z: 0 })
  const roof = [1, 2, 3, 4].map(x => ({ id: `water:r${x}`, kind: 'waterlog', group: 'defensive_roof', position: at(x), dependencies: [`r${x}`] }))
  const prepared = { waterlogging: roof, placements: [{ id: 'c0', component: 'access.dry_shaft_collar', position: at(0) }] }
  const sight = { current: new Set(['c0', 'r1', 'r2', 'r3', 'r4']) }
  const rank = roofRank(roofDistances(prepared, sight))
  assert.deepEqual([...roof].sort((a, b) => rank(a) - rank(b)).map(s => s.id), ['water:r4', 'water:r3', 'water:r2', 'water:r1'])
  // r2 watered: r3 and r4 have no dry way to the collar and come after r1.
  sight.current.add('water:r2')
  const cut = roofRank(roofDistances(prepared, sight))
  assert.deepEqual(cut(roof[0]), -1)
  assert.equal(cut(roof[2]), 1)
  assert.equal(cut({ kind: 'place' }), 0)
})
