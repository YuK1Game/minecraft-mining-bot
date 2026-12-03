'use strict'

// Live 2026-12-02 06:21-06:25 JST: the Bot's scaffold dirt on the watered floor (cut:15335..15337,79,11518) was
// refused as beside a liquid; the plot's levelling comes before everything else, so the build stood.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { wateredFloorBelow, wateredCeilingAbove } = require('../src/actions/waterguard-owned-removal')

const WATER = { name: 'minecraft:water', properties: { liquid_depth: 0 } }
const slab = (half, extra = [WATER]) => ({ known: true, name: 'minecraft:cobblestone_slab', boundingBox: 'block', properties: { 'minecraft:vertical_half': half }, extra })
const below = { x: 0, y: -1, z: 0 }

test('a watered upper slab straight below is sealed toward the cell over it', () => {
  assert.equal(wateredFloorBelow(below, slab('top')), true)
  // Water never rises: the Bot's dirt on a watered roof lower slab is cut too (live 2026-12-04 03:06-03:27 JST).
  assert.equal(wateredFloorBelow(below, slab('bottom')), true)
  assert.equal(wateredFloorBelow(below, slab('bottom', [{ name: 'minecraft:flowing_water', properties: { liquid_depth: 3 } }])), false, 'running water is not a held source')
  assert.equal(wateredFloorBelow({ x: 1, y: 0, z: 0 }, slab('bottom')), false, 'beside the cell its water is open')
  assert.equal(wateredFloorBelow({ x: 1, y: 0, z: 0 }, slab('top')), false, 'beside the cell the water is open')
  assert.equal(wateredFloorBelow({ x: 0, y: 1, z: 0 }, slab('top')), false)
  assert.equal(wateredFloorBelow(below, { known: true, name: 'minecraft:water', properties: { liquid_depth: 0 }, extra: [] }), false, 'water itself is a liquid')
  assert.equal(wateredFloorBelow(below, slab('top', [])), false, 'a dry slab needs no exception')
  assert.equal(wateredFloorBelow(below, { known: false }), false)
})

test('a watered lower slab straight above is sealed toward the cell under it (live 2026-12-04 07:00-07:12 JST)', () => {
  const above = { x: 0, y: 1, z: 0 }
  assert.equal(wateredCeilingAbove(above, slab('bottom')), true)
  assert.equal(wateredCeilingAbove(above, slab('top')), false, 'an upper slab above is open on its underside')
  assert.equal(wateredCeilingAbove(above, slab('bottom', [{ name: 'minecraft:flowing_water', properties: { liquid_depth: 3 } }])), false, 'running water is not a held source')
  assert.equal(wateredCeilingAbove({ x: 1, y: 0, z: 0 }, slab('bottom')), false, 'beside the cell its water is open')
  assert.equal(wateredCeilingAbove(below, slab('bottom')), false)
  assert.equal(wateredCeilingAbove(above, { known: true, name: 'minecraft:water', properties: { liquid_depth: 0 }, extra: [] }), false, 'water itself is a liquid')
  assert.equal(wateredCeilingAbove(above, slab('bottom', [])), false, 'a dry slab needs no exception')
  assert.equal(wateredCeilingAbove(above, { known: false }), false)
})

test('only the levelling of a plot uses it', () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/actions/mining.js'), 'utf8')
  assert.match(source, /if \(levelling && temporaryRemoval\.wateredFloorBelow\(offset, neighbour\)\) continue/)
  assert.equal(source.split('wateredFloorBelow').length, 2, 'one use')
})
