'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { snowStance, deepSnow } = require('../src/movement/snow-stance')

const world = cells => (x, y, z) => cells[`${x},${y},${z}`] ?? { name: 'air', known: true, boundingBox: 'empty' }
const grass = { name: 'minecraft:grass_block', known: true, boundingBox: 'block' }
const snow = { name: 'minecraft:snow_layer', known: true, boundingBox: 'empty', properties: { height: 1 } }
const snowOf = height => ({ ...snow, properties: { height } })

// Live 2026-12-12 02:11:45 JST on: feet 65.125 on two snow layers over grass, every plan and dig refused.
test('feet held 1/8 to 1/4 up by snow layers stand on the cell floor', () => {
  const get = world({ '16771,64,12742': grass, '16771,65,12742': snow })
  assert.equal(snowStance(get, 65.125, 16771.36, 12742.70), 65)
  assert.equal(snowStance(get, 65.25, 16771.36, 12742.70), null, 'height 1 is 1/8 thick, not 1/4')
  const thick = world({ '0,64,0': grass, '0,65,0': snowOf(4) })
  assert.equal(snowStance(thick, 65.5, 0.5, 0.5), 65, 'height 4 holds the feet half a block up')
})

test('snow of height 1 or more is deep; height 0 has no collision', () => {
  assert.equal(deepSnow(snowOf(0)), false)
  assert.equal(deepSnow(snowOf(1)), true)
  assert.equal(deepSnow(grass), false)
})

// Live 2026-12-12 02:55 JST: centre over air on dirt, the body's edge on height-1 snow, feet 71.125.
test('the body edge on a snow cell beside an open one is a snow stance', () => {
  const dirt = { name: 'minecraft:dirt', known: true, boundingBox: 'block' }
  const get = world({ '16894,70,12924': dirt, '16894,70,12925': dirt, '16894,71,12925': snow })
  assert.equal(snowStance(get, 71.125, 16894.49, 12924.97), 71)
  assert.equal(snowStance(get, 71.125, 16894.49, 12924.5), null, 'the body clear of the snow cell')
})

test('anything else is not a snow stance', () => {
  const get = world({ '0,64,0': grass, '0,65,0': snow, '1,65,1': snow, '2,64,2': grass })
  assert.equal(snowStance(get, 65, 0.5, 0.5), 65, 'sunk into height-1 snow at the floor')
  assert.equal(snowStance(world({ '0,64,0': grass, '0,65,0': snowOf(0) }), 65, 0.5, 0.5), null, 'height 0 snow has no body')
  assert.equal(snowStance(get, 65.5, 0.5, 0.5), null, 'above the top of height-1 snow')
  assert.equal(snowStance(get, 65.125, 1.5, 1.5), null, 'nothing solid under the snow')
  assert.equal(snowStance(get, 65.125, 2.5, 2.5), null, 'no snow in the cell: airborne')
  assert.equal(snowStance(world({ '0,64,0': grass, '0,65,0': { ...snow, known: false } }), 65.125, 0.5, 0.5), null, 'unreceived')
})
