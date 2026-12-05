'use strict'

// Live 2026-12-05 10:29-10:42 JST: a layer of gravel under the dirt north of the house (no face in sight) was tried 80
// times for flint and the long trip elsewhere was cancelled at once as found.
const test = require('node:test')
const assert = require('node:assert/strict')
const { inView } = require('../src/modes/dragon-supply-gather')

function ctxWith (blocks) {
  const get = (x, y, z) => blocks.get(`${x},${y},${z}`) ?? { known: true, name: y >= 65 ? 'minecraft:air' : 'minecraft:stone', boundingBox: y >= 65 ? 'empty' : 'block' }
  return { shared: {}, now: () => 0, getFeet: () => ({ x: 0.5, y: 65, z: 0.5 }), getBlock: get, runtime: { raw: () => ({ dimension: 'overworld' }) }, memory: {} }
}

test('gravel buried on every side is not flint in view; gravel with a face in sight is', () => {
  const blocks = new Map(), gravel = { known: true, name: 'minecraft:gravel', boundingBox: 'block' }
  blocks.set('4,62,0', gravel)
  assert.deepEqual(inView(ctxWith(blocks), 'flint').map(p => [p.x, p.y, p.z]), [])
  blocks.set('4,64,0', gravel)
  assert.deepEqual(inView(ctxWith(blocks), 'flint').map(p => [p.x, p.y, p.z]), [[4, 64, 0]])
})
