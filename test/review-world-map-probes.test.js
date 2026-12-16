'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { createWorldMapRecorder } = require('../src/host/world-map-recorder')

const air = { known: true, name: 'minecraft:air' }
const grass = { known: true, name: 'minecraft:grass_block' }
const unknown = { known: false }
const grid = value => Array.from({ length: 16 }, (_, z) => Array.from({ length: 16 }, (_, x) => value(x, z)))

function setup (t, terrain) {
  let emit, reads = 0
  const writes = []
  const recorder = createWorldMapRecorder({
    world: {
      dimension: () => 'overworld',
      onTerrain (fn) { emit = fn; return () => {} },
      getBlock (...args) { reads++; return terrain(...args) }
    },
    store: { set (realm, dimension, x, z, cell) { writes.push([x, z, cell]); return true }, flush () {} },
    realmId: () => 'world', schedule () {}, flushMs: 0, log: (_, detail) => assert.fail(detail.error)
  })
  t.after(() => recorder.stop())
  return heightmap => {
    reads = writes.length = 0
    emit({ kind: 'subchunk', x: 0, y: 0, z: 0, heightmapType: 'has_data', heightmap })
    recorder.drain()
    return { writes, reads }
  }
}

for (const transpose of [false, true]) for (const offset of [1, 0]) {
  test('recover all 256 non-symmetric surface heights including edge values: transpose=' + transpose + ' offset=' + offset, t => {
    const top = (x, z) => ((x * 3 + z * 7) % 17) - offset
    const record = setup(t, (x, y, z) => y <= top(x, z) ? grass : air)
    const heightmap = grid((x, z) => (transpose ? top(z, x) : top(x, z)) + offset)
    const { writes } = record(heightmap)
    assert.deepEqual(writes, grid((x, z) => [x, z, { color: 1, height: top(x, z), depth: 0 }]).flat())
  })
}

test('symmetric heights need one pair of surface probes and one color read per column', t => {
  const record = setup(t, (x, y, z) => y <= 15 ? grass : air)
  const { writes, reads } = record(grid(() => 16))
  assert.equal(writes.length, 256)
  assert.ok(reads <= 256 * 3, 'reads: ' + reads)
})

test('tied scores still favor [z][x] then offset 1, and invalid columns are skipped', t => {
  const record = setup(t, (x, y, z) => y <= 3 ? grass : air)
  const sparse = grid(() => null)
  sparse[1][0] = 4
  sparse[1][1] = 3
  sparse[1][2] = -1
  sparse[1][3] = 17
  sparse[1][4] = 3.5
  sparse[1][5] = '4'
  sparse[2] = undefined
  assert.deepEqual(record(sparse).writes, [
    [0, 1, { color: 1, height: 3, depth: 0 }], [1, 1, { color: 1, height: 3, depth: 0 }]
  ])
})

test('a confirmed surface is never reused by the next receipt or through unknown terrain', t => {
  let mode = 'known'
  const record = setup(t, (x, y, z) => {
    if (mode === 'missing-floor' && y === 15) return unknown
    if (mode === 'missing-air' && y === 16) return unknown
    return y <= (mode === 'higher' ? 17 : 15) ? grass : air
  })
  const map = grid(() => 16)
  assert.equal(record(map).writes.length, 256)
  mode = 'missing-air'
  assert.equal(record(map).writes.length, 0)
  mode = 'missing-floor'
  assert.equal(record(map).writes.length, 0)
  mode = 'higher'
  assert.deepEqual(record(map).writes, grid((x, z) => [x, z, { color: 1, height: 17, depth: 0 }]).flat())
})
