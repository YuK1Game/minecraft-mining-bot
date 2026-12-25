'use strict'

// What a left mine site keeps from the next plan is what it dug (mine-kept.js). Live 2026-12-25 08:44 and 09:45 JST:
// the box of a site left at nightfall with nothing dug (8356c3a2c69617e610dd, planned bottom Y16) refused every height of
// the iron band under the mine in hand at (212, 123), at its storage rooms' solid floors.
const test = require('node:test'), assert = require('node:assert/strict')
const { createMineGeometry, point, segmentPoint } = require('../src/modes/mining/mine-geometry')
const { protectedByWorkings, keptBoxes, shaftDug, openedLayers, footprint } = require('../src/modes/mining/mine-kept')
const { protectedBySites } = require('../src/modes/mining/mine-sites')

const scope = { profile: 'p', realmId: 'r', dimension: 'overworld', worldSeed: 's' }
const plan = createMineGeometry({ scope, anchor: { x: 0, z: 0 }, direction: 'east', surfaceY: 80, upperY: 32, lowerY: 16, width: 32, length: 32 })
// A record as retirement saves it (mine-sites.js compactSite).
const site = ({ shaft = { depth: plan.shaft.topY, landings: {} }, progress = { upper: { cursor: 0, confirmedSteps: 0 }, lower: { cursor: 0, confirmedSteps: 0 } }, pairs = {} } = {}) =>
  ({ version: 1, plan, bounds: footprint(plan), shaft, storage: { pairs }, progress, retireReason: 'MINE_ENTRANCE_STALLED' })
// A cell of the main twelve blocks from its start, away from the shaft's margin.
const main = layer => segmentPoint(plan.segments.find(s => s.layer === layer && s.kind === 'main'), 12, 0, 0)
const chest = layer => plan.storage.find(room => room.layer === layer).pairs[0].positions[0]
const column = plan.shaft.columns[0]

test('a site left with nothing dug keeps nothing: not its box, its shaft, its rooms nor its corridors', () => {
  const left = site(), kept = protectedByWorkings([left], scope)
  assert.equal(shaftDug(left), null)
  assert.deepEqual([...openedLayers(left)], [])
  assert.deepEqual(keptBoxes(left), [])
  for (const p of [main('upper'), main('lower'), chest('upper'), { ...column, y: plan.shaft.topY }, { ...column, y: 20 }]) {
    assert.equal(protectedBySites([left], scope)(p), true, `the whole box kept ${JSON.stringify(p)} until 2026-12-25`)
    assert.equal(kept(p), false, JSON.stringify(p))
  }
})

test('a shaft dug part way keeps the shaft down to where it was dug, and no level', () => {
  // The site of 308,46: its entrance made and its shaft dug from Y115 to Y98 (live 2026-12-25 01:13 JST).
  const left = site({ shaft: { depth: plan.shaft.topY, dugDepth: 60, entry: true, landings: {} } }), kept = protectedByWorkings([left], scope)
  assert.equal(shaftDug(left), 60)
  for (const y of [57, 60, 70, plan.shaft.topY, plan.shaft.topY + 2]) assert.equal(kept({ ...column, y }), true, `y${y}`)
  for (const y of [56, 40, 33]) assert.equal(kept({ ...column, y }), false, `y${y}`)
  assert.equal(kept({ x: column.x + 3, y: 60, z: column.z }), true, 'the margin round the columns')
  assert.equal(kept({ x: column.x + 6, y: 60, z: column.z }), false)
  assert.equal(kept(main('upper')), false); assert.equal(kept(chest('upper')), false)
})

test('an entrance made with nothing dug under it keeps the entrance only', () => {
  const kept = protectedByWorkings([site({ shaft: { depth: plan.shaft.topY, entry: true, landings: {} } })], scope)
  assert.equal(kept({ ...column, y: plan.shaft.topY }), true)
  assert.equal(kept({ ...column, y: plan.shaft.topY - 3 }), true)
  assert.equal(kept({ ...column, y: plan.shaft.topY - 4 }), false)
})

test('a level the shaft reached keeps its corridors and rooms; a level never reached keeps none', () => {
  const left = site({ shaft: { depth: 32, landings: { upper: true }, entry: true } }), kept = protectedByWorkings([left], scope)
  assert.deepEqual([...openedLayers(left)], ['upper'])
  assert.equal(kept(main('upper')), true); assert.equal(kept(chest('upper')), true)
  const height = plan.segments.find(s => s.layer === 'upper' && s.kind === 'main').height
  assert.equal(kept({ ...main('upper'), y: main('upper').y + height }), true, 'the block over the corridor')
  assert.equal(kept({ ...main('upper'), y: main('upper').y + height + 2 }), false, 'the rock over that')
  assert.equal(kept(main('lower')), false); assert.equal(kept(chest('lower')), false)
  for (const y of [29, 32, 60, plan.shaft.topY]) assert.equal(kept({ ...column, y }), true, `shaft y${y}`)
  assert.equal(kept({ ...column, y: 20 }), false, 'the shaft under the level reached')
})

test('a chest pair set or a step taken opens its level too', () => {
  const pair = plan.storage.find(room => room.layer === 'lower').pairs[0].id
  assert.deepEqual([...openedLayers(site({ pairs: { [pair]: { slots: 54 } } }))], ['lower'])
  assert.deepEqual([...openedLayers(site({ progress: { upper: { cursor: 0, confirmedSteps: 0 }, lower: { cursor: 2, confirmedSteps: 1 } } }))], ['lower'])
  assert.equal(protectedByWorkings([site({ pairs: { [pair]: { slots: 54 } } })], scope)(main('lower')), true)
})

test('a site of another world, or a record without its corridors, keeps as before', () => {
  const other = { ...site({ shaft: { depth: 32, landings: { upper: true }, entry: true } }), plan: { ...plan, scope: { ...scope, realmId: 'other' } } }
  assert.equal(protectedByWorkings([other], scope)(main('upper')), false)
  const bare = { plan: { ...plan, segments: [] }, bounds: footprint(plan) }
  assert.equal(protectedByWorkings([bare], scope)(main('lower')), true, 'its whole box')
  assert.equal(protectedByWorkings([bare], scope)(point(plan, 40, 50, 40)), false)
})
