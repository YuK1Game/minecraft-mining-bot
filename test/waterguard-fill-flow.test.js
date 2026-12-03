'use strict'

// The plot's fill into running water (waterguard-site.js `flowing`, house-placement.js `intoFlow`).
// Live 2026-12-02 04:12-04:17 JST: the rim cells (15324, 75..77, 11505..11509) held the outer wall's running water;
// their fills were planned, and every one was WATERGUARD_PLACEMENT_UNREACHED: the aim at a face beside the cell passed
// through the cell's own water, and water was a wall to the ray.
const test = require('node:test')
const assert = require('node:assert/strict')
const { interactionSightFailure } = require('../src/actions/interaction-sight')

const block = (name, properties = {}, extra = []) => ({ known: true, name: `minecraft:${name}`, boundingBox: /air|water/.test(name) ? 'empty' : 'block', properties, extra })

function world (cells) {
  const map = new Map(Object.entries(cells))
  return p => map.get(`${p.x},${p.y},${p.z}`) ?? block('air')
}

// The eye two cells west of a stone block at (2, 0, 0), the aim at the middle of its west face, the cell (1, 0, 0) between.
const eye = { x: -0.5, y: 0.5, z: 0.5 }, point = { x: 2, y: 0.5, z: 0.5 }, clicked = { x: 2, y: 0, z: 0 }

test('a placement is aimed through running water only when the fill asks for it', () => {
  const running = world({ '2,0,0': block('stone'), '1,0,0': block('water', { liquid_depth: 3 }) })
  assert.equal(interactionSightFailure(running, eye, point, clicked)?.code, 'SIGHT_BLOCKED', 'every other click: water is in the way')
  assert.equal(interactionSightFailure(running, eye, point, clicked, { throughRunningWater: true }), null)
})

test('a source, a waterlogged block and anything solid still block the aim', () => {
  const source = world({ '2,0,0': block('stone'), '1,0,0': block('water', { liquid_depth: 0 }) })
  assert.equal(interactionSightFailure(source, eye, point, clicked, { throughRunningWater: true })?.code, 'SIGHT_BLOCKED')
  const logged = world({ '2,0,0': block('stone'), '1,0,0': block('cobblestone_slab', {}, [block('water', { liquid_depth: 0 })]) })
  assert.equal(interactionSightFailure(logged, eye, point, clicked, { throughRunningWater: true })?.code, 'SIGHT_BLOCKED')
  const wall = world({ '2,0,0': block('stone'), '1,0,0': block('dirt') })
  assert.equal(interactionSightFailure(wall, eye, point, clicked, { throughRunningWater: true })?.code, 'SIGHT_BLOCKED')
  const unknown = p => p.x === 1 ? { known: false } : block('air')
  assert.equal(interactionSightFailure(unknown, eye, point, clicked, { throughRunningWater: true })?.code, 'SIGHT_BLOCKED')
})

test('throughWater passes plain source and running water for resealing flooded cells, while solid/waterlogged/unknown still block', () => {
  const source = world({ '2,0,0': block('stone'), '1,0,0': block('water', { liquid_depth: 0 }) })
  assert.equal(interactionSightFailure(source, eye, point, clicked, { throughWater: true }), null)
  const running = world({ '2,0,0': block('stone'), '1,0,0': block('flowing_water', { liquid_depth: 2 }) })
  assert.equal(interactionSightFailure(running, eye, point, clicked, { throughWater: true }), null)
  const logged = world({ '2,0,0': block('stone'), '1,0,0': block('cobblestone_slab', {}, [block('water', { liquid_depth: 0 })]) })
  assert.equal(interactionSightFailure(logged, eye, point, clicked, { throughWater: true })?.code, 'SIGHT_BLOCKED')
  const wall = world({ '2,0,0': block('stone'), '1,0,0': block('dirt') })
  assert.equal(interactionSightFailure(wall, eye, point, clicked, { throughWater: true })?.code, 'SIGHT_BLOCKED')
  const unknown = p => p.x === 1 ? { known: false } : block('air')
  assert.equal(interactionSightFailure(unknown, eye, point, clicked, { throughWater: true })?.code, 'SIGHT_BLOCKED')
})
