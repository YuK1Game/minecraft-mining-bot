'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { mapWater, sourceNear, TRIED_M } = require('../src/modes/house/waterguard-water-map')
const { encodeRegion, REGION } = require('../src/host/world-map-store')
const { WATER } = require('../src/common/map-colors')
const { renewableWaterSource } = require('../src/modes/house/waterguard-place')

const GRASS = 1
// A recorded region (host/world-map-store.js): per column the colour, the surface height and the water depth.
function region (fill) {
  const r = { color: new Uint8Array(REGION * REGION), height: new Int16Array(REGION * REGION), depth: new Uint8Array(REGION * REGION) }
  for (let x = 0; x < REGION; x++) for (let z = 0; z < REGION; z++) {
    const cell = fill(x, z)
    if (!cell) continue
    const i = (z << 8) | x
    r.color[i] = cell.color; r.height[i] = cell.height; r.depth[i] = cell.depth ?? 0
  }
  return r
}
// Live 2026-12-25 JST: the base on a hill at y 117 (plot centre 228, 128); the sea at y 62 from x 212 westward, 15
// deep; a lone spring on the hill (one column, no water beside it at its height).
const hill = (x, z) => x <= 212 ? { color: WATER, height: 62, depth: 15 } : x === 240 && z === 128 ? { color: WATER, height: 116, depth: 1 } : { color: GRASS, height: 111 }
const centre = { x: 228, y: 117, z: 128 }

test('the water the map holds round a hill base is found, far under the hill, and a lone spring is not', () => {
  const r = region(hill)
  const places = mapWater({ realm: 1, centre, read: () => r })
  assert.ok(places.length >= 2)
  assert.deepEqual({ x: places[0].x, y: places[0].y, z: places[0].z }, { x: 212, y: 62, z: 128 }, 'the sea\'s edge nearest the plot')
  assert.equal(places[0].climb, -55)
  assert.equal(places[0].along, 16)
  assert.ok(places.every(p => p.y === 62), 'the spring with no water beside it at its height is no place of water')
  for (let i = 1; i < places.length; i++) for (let j = 0; j < i; j++) assert.ok(Math.hypot(places[i].x - places[j].x, places[i].z - places[j].z) >= TRIED_M, 'places, not cells')
})

test('a pond on the hill comes before the sea under it when the climb costs more than the walk along', () => {
  // A pond 90 m south at y 110, 7 under the plot: 90 + 2 x 7 against the sea's 16 + 2 x 55.
  const pond = (x, z) => x >= 225 && x <= 231 && z >= 216 && z <= 222 ? { color: WATER, height: 110, depth: 2 } : hill(x, z)
  const r = region(pond)
  const places = mapWater({ realm: 1, centre, read: () => r })
  assert.equal(places[0].y, 110)
  assert.equal(places[1].y, 62)
  // A place tried is left, and the water round it.
  const after = mapWater({ realm: 1, centre, read: () => r, tried: [{ x: places[0].x, y: 110, z: places[0].z }] })
  assert.equal(after[0].y, 62)
  assert.ok(after.every(p => Math.hypot(p.x - places[0].x, p.z - places[0].z) >= TRIED_M))
})

test('the map is read from the files the host records, under the realm and the dimension', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'water-map-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const dir = path.join(root, 'realm-21225335', 'overworld')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'r.0.0.bin'), encodeRegion(region(hill)))
  const places = mapWater({ realm: 21225335, centre, root })
  assert.deepEqual({ x: places[0].x, y: places[0].y, z: places[0].z }, { x: 212, y: 62, z: 128 })
  assert.deepEqual(mapWater({ realm: 7, centre, root }), [], 'another realm\'s map is not read')
  assert.deepEqual(mapWater({ realm: null, centre, root }), [])
})

test('a received source near the place the map gave is found within eight along and three of height', () => {
  const water = new Set(['210,62,128', '209,62,128', '210,62,127', '210,62,129', '210,61,128'])
  const getBlock = (x, y, z) => water.has(`${x},${y},${z}`) ? { known: true, name: 'minecraft:water', boundingBox: 'empty', properties: { liquid_depth: 0 }, extra: [] }
    : y < 62 ? { known: true, name: 'minecraft:stone', boundingBox: 'block', properties: {}, extra: [] } : { known: true, name: 'minecraft:air', boundingBox: 'empty', properties: {}, extra: [] }
  const at = { x: 212, y: 62, z: 128 }
  assert.deepEqual(sourceNear(getBlock, at, cell => renewableWaterSource(getBlock, cell)), { x: 210, y: 62, z: 128 })
  assert.equal(sourceNear(getBlock, { x: 230, y: 62, z: 128 }, cell => renewableWaterSource(getBlock, cell)), null, 'no water near it')
  assert.equal(sourceNear((x, y, z) => ({ known: false }), at, () => true), null, 'nothing received near it')
})

test('a source over another source refills, as on solid ground; over flowing water or air it does not', () => {
  const block = (name, extra = {}) => ({ known: true, name, boundingBox: name === 'minecraft:stone' ? 'block' : 'empty', properties: {}, extra: [], ...extra })
  const sea = (below) => (x, y, z) => y === 62 && Math.abs(x) <= 1 && Math.abs(z) <= 1 ? block('minecraft:water', { properties: { liquid_depth: 0 } })
    : y === 61 && x === 0 && z === 0 ? below : y > 62 ? block('minecraft:air') : block('minecraft:stone')
  const at = { x: 0, y: 62, z: 0 }
  assert.equal(renewableWaterSource(sea(block('minecraft:water', { properties: { liquid_depth: 0 } })), at), true, 'the sea\'s surface, 15 deep')
  assert.equal(renewableWaterSource(sea(block('minecraft:stone')), at), true, 'a pond one deep, as before')
  assert.equal(renewableWaterSource(sea(block('minecraft:water', { properties: { liquid_depth: 3 } })), at), false)
  assert.equal(renewableWaterSource(sea(block('minecraft:air')), at), false)
})
