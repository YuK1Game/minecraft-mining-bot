'use strict'

// The biomes of a received chunk column (src/host/chunk-biomes.js). The payloads here are built in the layout of
// the 1.18+ network chunk (a paletted storage a section, 0xff for "as below"); no captured packet is at hand, so
// the first nether trip after the deploy is the check against the server (the world stats count columns and errors).
const test = require('node:test')
const assert = require('node:assert/strict')
const { readBiomeIds, createBiomeColumns } = require('../src/host/chunk-biomes')
const { createWorld } = require('../src/host/world')

const zigzag = n => { const out = []; let v = (n << 1) >>> 0; do { let b = v & 0x7f; v >>>= 7; if (v) b |= 0x80; out.push(b) } while (v); return out }
const single = id => [1, ...zigzag(id)]
function mixed (ids, bits = 1) {
  const words = Math.ceil(4096 / Math.floor(32 / bits))
  return [(bits << 1) | 1, ...new Array(words * 4).fill(0x55), ...zigzag(ids.length), ...ids.flatMap(zigzag)]
}

test('a column of one biome, repeated sections and a mixed section are read to their ids', () => {
  assert.deepEqual([...readBiomeIds(Buffer.from([...single(8), 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0]))], [8])
  const ids = readBiomeIds(Buffer.from([...single(8), ...mixed([8, 180]), 0xff, ...mixed([180, 179, 178], 2), 0, 0]))
  assert.deepEqual([...ids].sort((a, b) => a - b), [8, 178, 179, 180])
  assert.equal(readBiomeIds(Buffer.alloc(0)).size, 0)
  assert.throws(() => readBiomeIds(Buffer.from([(1 << 1) | 1, 1, 2, 3])), /Truncated/)
})

test('columns answer which of them hold a biome; bytes that are not biomes keep nothing', () => {
  const columns = createBiomeColumns({ max: 2 })
  columns.note(1, 2, Buffer.from(single(8)))
  columns.note(3, 4, Buffer.from(mixed([8, 180])))
  assert.deepEqual(columns.columnsWith(180), [{ x: 3, z: 4 }])
  columns.note(5, 6, Buffer.from(single(999)))
  columns.note(7, 8, Buffer.from([(1 << 1) | 1, 1]))
  assert.deepEqual(columns.stats(), { biomeColumns: 2, biomeErrors: 2 })
  columns.note(9, 9, Buffer.from(single(180)))
  assert.deepEqual(columns.columnsWith(180), [{ x: 3, z: 4 }, { x: 9, z: 9 }], 'the oldest column went')
  assert.equal(columns.columnsWith(8).length, 1)
})

test('the world keeps the biomes of a column sent without its blocks and forgets them with the dimension', () => {
  const registry = { handleStartGame () {}, blocksByRuntimeId: {}, blockStates: {} }
  const world = createWorld({ registry })
  world.applyPacket('start_game', { dimension: 1, block_properties: [], itemstates: [] })
  world.applyPacket('level_chunk', { x: 120, z: 91, sub_chunk_count: -2, cache_enabled: false, payload: Buffer.from([...single(180), 0xff, 0]) })
  world.applyPacket('level_chunk', { x: 121, z: 91, sub_chunk_count: 0xfffffffe, cache_enabled: false, payload: Buffer.from([...single(8), 0]) })
  assert.deepEqual(world.biomeColumns(180), [{ x: 120, z: 91 }])
  assert.equal(world.stats().biomeColumns, 2)
  world.applyPacket('change_dimension', { dimension: 0 })
  assert.deepEqual(world.biomeColumns(180), [])
})
