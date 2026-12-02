'use strict'
// A waterlogged corner wall runs out sideways (src/modes/house/waterguard-blueprint.js `spillCells`). Live 2026-12-02
// 19:35-19:57 JST: the corner wall (15325, 79, 11505) was watered with the plot's rim open beside it at y +1, its water
// ran down the slope west of the plot, and the Bot stood in the stream for twenty-five minutes unable to walk.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const model = require('../src/modes/house/waterguard-blueprint')
const site = require('../src/modes/house/waterguard-site')

const origin = { x: 0, y: 64, z: 0, blueprint: model.ID, rotation: 0 }
const key = p => `${p.x},${p.y},${p.z}`
function world () {
  const p = model.plan(origin), cells = new Map()
  for (const c of p.cells) cells.set(key(c.position), { known: true, name: c.nativeItem, boundingBox: 'block', properties: {}, extra: [] })
  const getBlock = (x, y, z) => cells.get(`${x},${y},${z}`) ?? { known: true, name: y <= 64 ? 'minecraft:stone' : 'minecraft:air', boundingBox: y <= 64 ? 'block' : 'empty', properties: {}, extra: [] }
  return { p, cells, getBlock, put: (at, name) => cells.set(key(at), { known: true, name, boundingBox: 'block', properties: {}, extra: [] }) }
}

test('where a watered corner wall\'s water runs out of the plot, the plot\'s preparation curbs it before any other step', () => {
  const w = world(), step = w.p.byId.get('water:wall-0-1-0')
  assert.deepEqual(model.spillCells(step, w.getBlock, w.p).map(s => key(s.position)), ['-1,65,0', '0,65,-1'])
  // Before it is watered (user 2026-12-02 21:09 JST: 「外側をふさいでから入れる」).
  assert.deepEqual(site.preparationSteps(origin, w.getBlock).steps.filter(s => s.curb && s.position.y === 65 && s.position.x <= 0 && s.position.z <= 0).map(s => key(s.position)).sort(), ['-1,65,0', '0,65,-1'])
  // Watered, its water runs out on both sides.
  const run = { known: true, name: 'minecraft:flowing_water', boundingBox: 'empty', properties: { liquid_depth: 1 }, extra: [] }
  const wet = { ...w.getBlock(0, 65, 0), extra: [{ known: true, name: 'minecraft:water', properties: { liquid_depth: 0 } }] }
  w.cells.set('0,65,0', wet); w.cells.set('-1,65,0', run); w.cells.set('0,65,-1', run)
  assert.equal(model.standing(step, w.getBlock), true)
  const curbs = site.preparationSteps(origin, w.getBlock).steps.filter(s => s.curb)
  assert.ok(['-1,65,0', '0,65,-1'].every(k => curbs.some(s => key(s.position) === k)), JSON.stringify(curbs.map(s => s.id)))
  assert.ok(curbs.every(s => s.kind === 'ground' && s.nativeItem === 'minecraft:cobblestone'))
  w.put({ x: -1, y: 65, z: 0 }, 'minecraft:cobblestone'); w.put({ x: 0, y: 65, z: -1 }, 'minecraft:cobblestone')
  assert.deepEqual(model.spillCells(step, w.getBlock, w.p), [])
  // A stair of the outer armour shows its full back to the outside: never curbed.
  assert.deepEqual(model.spillCells(w.p.byId.get('water:stairs-1-1-0'), w.getBlock, w.p), [])
})


// Live 2026-12-02 22:33-22:43 JST: the Bot's scaffold dirt in a curb cell was levelled away as high ground, and the curb was
// placed into the air again (cut:15335,81,11522, then ground:15335,81,11522 PLACEMENT_UNREACHED).
test('a block standing in a curb cell holds the wall\'s water: levelling leaves it, and no curb is asked for there', () => {
  const w = world()
  w.put({ x: -1, y: 67, z: 0 }, 'minecraft:dirt'); w.put({ x: -1, y: 66, z: 0 }, 'minecraft:dirt'); w.put({ x: -1, y: 65, z: 0 }, 'minecraft:dirt')
  // A rim cell that is not a curb is still levelled.
  w.put({ x: -1, y: 65, z: 5 }, 'minecraft:dirt')
  const steps = site.preparationSteps(origin, w.getBlock).steps
  const cuts = steps.filter(s => s.kind === 'cut').map(s => key(s.position))
  assert.ok(!['-1,65,0', '-1,66,0', '-1,67,0'].some(k => cuts.includes(k)), JSON.stringify(cuts))
  assert.ok(cuts.includes('-1,65,5'))
  w.cells.delete('-1,65,5')
  assert.ok(!site.preparationSteps(origin, w.getBlock).steps.some(s => s.curb && ['-1,65,0', '-1,66,0', '-1,67,0'].includes(key(s.position))))
})
