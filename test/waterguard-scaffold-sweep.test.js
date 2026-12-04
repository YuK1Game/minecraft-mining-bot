'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { waterguardWorld, received } = require('./helpers/waterguard-world')
const { scaffoldLeftovers, nextLeftover } = require('../src/modes/house/waterguard-scaffold-sweep')

// User 2026-12-05 01:26 JST: every temporary block of the build is taken down. Live leftovers: dirt in the chest aisle and
// by the roof ladder (15327,79,11511/11512/11514), (15338-15339,79-80,11512).
test('scaffold dirt in the finished plot is found, highest first; blueprint cells and the ground below the floor are not', () => {
  const origin = { x: 15325, y: 78, z: 11505, blueprint: 'waterguard-storage-rooftop', rotation: 0 }
  const f = waterguardWorld({ origin })
  const dirt = [[15327, 79, 11511], [15327, 79, 11512], [15338, 79, 11512], [15338, 80, 11512], [15324, 80, 11510], [15330, 86, 11510]]
  for (const [x, y, z] of dirt) f.set({ x, y, z }, received('dirt'))
  f.set({ x: 15330, y: 78, z: 11520 }, received('dirt')) // ground level: not scaffold
  f.set({ x: 15350, y: 80, z: 11510 }, received('dirt')) // outside the levelled plot: natural ground may stand there
  const found = scaffoldLeftovers(origin, f.getBlock)
  assert.deepEqual(found.map(s => [s.position.x, s.position.y, s.position.z]).sort(), dirt.map(p => [...p]).sort())
  assert.equal(found[0].position.y, 86)
  assert.ok(found.every(s => s.kind === 'cut' && s.id.startsWith('sweep:')))
})

test('a leftover tried three times rests while the others are taken', () => {
  const origin = { x: 0, y: 64, z: 0, blueprint: 'waterguard-storage-rooftop', rotation: 0 }
  const f = waterguardWorld({ origin })
  f.set({ x: 2, y: 65, z: 6 }, received('dirt')); f.set({ x: 3, y: 65, z: 6 }, received('coarse_dirt'))
  const failures = { 'sweep:2,65,6': { tries: 3, at: 1000 } }
  assert.equal(nextLeftover(origin, f.getBlock, { x: 2.5, y: 65, z: 7.5 }, failures, 2000).id, 'sweep:3,65,6')
  assert.equal(nextLeftover(origin, f.getBlock, { x: 2.5, y: 65, z: 7.5 }, failures, 1000 + 11 * 60000).id, 'sweep:2,65,6')
})
