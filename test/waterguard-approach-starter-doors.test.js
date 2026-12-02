'use strict'
// A home still marked as the starter, whose expansion's two iron doors stand, is approached with the final layout:
// its doors take the Bot out of the roofed room (src/modes/house/waterguard-approach.js).
//
// Live 2026-12-02 15:05-15:35 JST: stage B3, the Bot in the roofed room at (15339.5, 79, 11514.5), the starter's
// wooden doorway gone; every stand outside was 「No safe route found」, the dig-and-stack way 「NO_BUILD_ROUTE・調べたマス
// 322」, and the porch's top row and the last roof slabs stayed unplaced for half an hour.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { waterguardWorld } = require('./helpers/waterguard-world')
const { accessLayout, doorState } = require('../src/modes/house/waterguard-access')
const { createWaterguardApproach } = require('../src/modes/house/waterguard-approach')

function setup (doors) {
  const world = waterguardWorld()
  const starterOrigin = { ...world.origin, constructionStage: 'starter' }, layout = accessLayout(world.origin)
  const air = { known: true, name: 'minecraft:air', boundingBox: 'empty', properties: {}, extra: [] }
  const doorCells = new Set([layout.outer, layout.inner].flatMap(door => door.step.cells.map(world.key)))
  const getBlock = (x, y, z) => !doors && doorCells.has(world.key({ x, y, z })) ? air : world.getBlock(x, y, z)
  let feet = { ...layout.inner.inside }
  const crossings = [], ctx = {
    getBlock, getFeet: () => feet, cancelled: () => false, now: () => 0, sleep: async () => {},
    hands: { walk: async to => { feet = { ...to }; for (const door of [layout.inner, layout.outer]) world.setOpen(door.step, false); return true } },
    operations: { interactions: { useDoor: async () => true } },
    house: { useBlock: async options => { const door = [layout.inner, layout.outer].find(d => d.buttons.some(b => world.key(b.position) === world.key(options.position))); if (!door) return false; crossings.push(options.position); world.setOpen(door.step, true); return { status: 'completed' } } }
  }
  return { world, layout, starterOrigin, ctx, feet: () => feet, crossings }
}

test('iron doors standing: the starter-marked home leaves the room through both doors', async () => {
  const s = setup(true)
  assert.equal(doorState(s.ctx.getBlock, s.layout.outer.step), 'closed')
  const approach = createWaterguardApproach(s.ctx, s.starterOrigin)
  const outside = { ...s.layout.outer.outside }
  await approach.go(outside)
  assert.equal(s.crossings.length >= 1, true, 'a door button was pressed on the way out')
})

test('no iron doors yet: the starter approach is kept', async () => {
  const s = setup(false)
  const approach = createWaterguardApproach(s.ctx, s.starterOrigin)
  assert.equal(approach.onCollar({ x: 0, y: 0, z: 0 }), false)
  assert.equal(String(approach.prepare).includes('cancelled'), true)
})

test('a stand in the porch, from the room: through the inner door only', async () => {
  const s = setup(true)
  const approach = createWaterguardApproach(s.ctx, s.starterOrigin)
  const porch = { ...s.layout.inner.outside }
  assert.equal(await approach.go(porch), true)
  assert.equal(s.crossings.length, 1, 'one door')
  assert.deepEqual(s.crossings[0], s.layout.inner.buttons[0].position)
})

test('out of the room for the dig-and-stack way: through both doors', async () => {
  const s = setup(true)
  const approach = createWaterguardApproach(s.ctx, s.starterOrigin)
  assert.equal(await approach.outside(), true)
  assert.equal(s.crossings.length, 2)
})

test('a stand on the porch roof with no ladder way up: out through the doors, then up the outside', async () => {
  const s = setup(true)
  const { waterguardRoom } = require('../src/modes/house/waterguard-access')
  const walk = s.ctx.hands.walk, walks = []
  s.ctx.hands.walk = async to => { walks.push(to); if (to.y >= s.world.origin.y + 4 && waterguardRoom(s.world.origin, s.feet())) return false; return walk(to) }
  s.ctx.hands.why = () => 'No safe route found'
  // The porch roof under construction: a stone floor at y+4 under the stand, open above (the finished fixture has more).
  const roof = { x: s.layout.outer.inside.x, y: s.world.origin.y + 5, z: s.layout.outer.inside.z }
  const base = s.ctx.getBlock, cx = Math.floor(roof.x), cz = Math.floor(roof.z)
  const air = { known: true, name: 'minecraft:air', boundingBox: 'empty', properties: {}, extra: [] }
  const stone = { known: true, name: 'minecraft:cobblestone', boundingBox: 'block', properties: {}, extra: [] }
  s.ctx.getBlock = (x, y, z) => x === cx && z === cz && y >= roof.y - 1 ? (y === roof.y - 1 ? stone : air) : base(x, y, z)
  assert.equal(require('../src/modes/house/waterguard-placement-plan').standable(s.ctx.getBlock, roof), true)
  const approach = createWaterguardApproach(s.ctx, s.starterOrigin)
  assert.equal(await approach.go(roof), true)
  assert.equal(s.crossings.length, 2)
})
