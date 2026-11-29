'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const nbt = require('prismarine-nbt')
const { createWorld } = require('../src/host/world')
const { createWaterguardChestEvidence } = require('../src/modes/house/waterguard-chest-evidence')
const { chunkEntities } = require('../src/modes/house/waterguard-chunk-entities')

const tag = (at, mate) => ({ type: 'compound', name: '', value: { id: { type: 'string', value: 'Chest' }, ...Object.fromEntries(Object.entries(at).map(([k, v]) => [k, { type: 'int', value: v }])), ...(mate ? { pairx: { type: 'int', value: mate.x }, pairz: { type: 'int', value: mate.z } } : {}), Items: { type: 'list', value: { type: 'compound', value: [] } } } })
const wireTag = (at, mate) => nbt.writeUncompressed(tag(at, mate), 'littleVarint')
const section = cy => Buffer.from([9, 1, cy & 255, 1, 2])
const subchunk = (at, tags = [], suffix = Buffer.alloc(0)) => ({ dimension: 0, cache_enabled: false, origin: { x: Math.floor(at.x / 16), y: Math.floor(at.y / 16), z: Math.floor(at.z / 16) }, entries: [{ dx: 0, dy: 0, dz: 0, result: 'success', payload: Buffer.concat([section(Math.floor(at.y / 16)), ...tags, suffix]) }] })

function fixture () {
  const registry = { blocksByRuntimeId: { 0: { stateId: 0, name: 'air', boundingBox: 'empty' }, 1: { stateId: 1, name: 'chest', boundingBox: 'block' } }, blockStates: [{ name: 'air', states: {} }, { name: 'chest', states: { 'minecraft:cardinal_direction': { value: 'south' } } }], handleStartGame () {} }
  const world = createWorld({ registry })
  let scope = 'connection:1:overworld'
  world.applyPacket('start_game', { dimension: 0 })
  const evidence = createWaterguardChestEvidence({ getScope: () => scope, getBlock: world.getBlock })
  const receive = (name, packet) => { world.applyPacket(name, packet); evidence.applyPacket(name, packet) }
  return { world, evidence, receive, reconnect: () => { scope = 'connection:2:overworld'; receive('start_game', { dimension: 0 }) } }
}

test('initial and reconnected subchunk BlockActors restore only reciprocal current chest identities', () => {
  const f = fixture(), a = { x: -2, y: 65, z: -1 }, b = { ...a, x: -1 }, packet = subchunk(a, [wireTag(a, b), wireTag(b, a)])
  assert.equal(f.evidence.pairAt(a), null)
  f.receive('subchunk', packet)
  assert.deepEqual(f.evidence.pairAt(a), b)
  assert.equal(f.world.getBlock(a.x, a.y, a.z).name, 'minecraft:chest')
  f.reconnect(); assert.equal(f.evidence.pairAt(a), null)
  f.receive('subchunk', packet); assert.deepEqual(f.evidence.pairAt(a), b)
  f.receive('subchunk', subchunk(a, [wireTag(a, null), wireTag(b, null)]))
  assert.equal(f.evidence.pairAt(a), null, 'replacement receipt cannot preserve a previous double chest')
})

test('full level columns skip exact runtime sections and 3D biome palettes before reading BlockActors', () => {
  const f = fixture(), a = { x: 2, y: 65, z: 3 }, b = { ...a, x: 3 }
  const biomes = Buffer.from([1, 2, ...Array(23).fill(255), 0])
  const packet = { dimension: 0, x: 0, z: 0, sub_chunk_count: 1, cache_enabled: false, payload: Buffer.concat([section(4), biomes, wireTag(a, b), wireTag(b, a)]) }
  assert.equal(chunkEntities('level_chunk', packet)[0].entities.length, 2)
  f.receive('level_chunk', packet); assert.deepEqual(f.evidence.pairAt(a), b)
  f.receive('level_chunk', { ...packet, sub_chunk_count: 0xffffffff, payload: biomes })
  assert.equal(f.evidence.pairAt(a), null, 'a skeleton announces replacement; it does not contain BlockActors')
})

test('truncated, foreign-position, cached, failed and oversized payloads never recover stale pairs', () => {
  const a = { x: 2, y: 65, z: 3 }, b = { ...a, x: 3 }, valid = subchunk(a, [wireTag(a, b), wireTag(b, a)])
  const corrupt = [
    subchunk(a, [wireTag(a, b)], Buffer.from([10, 0, 3])),
    subchunk(a, [wireTag(a, b), wireTag({ ...b, x: b.x + 16 }, a)]),
    { ...valid, cache_enabled: true },
    { ...valid, entries: [{ ...valid.entries[0], result: 'chunk_not_found' }] },
    { ...valid, entries: [{ ...valid.entries[0], payload: Buffer.alloc(1024 * 1024 + 1) }] }
  ]
  for (const packet of corrupt) {
    const f = fixture(); f.receive('subchunk', valid); assert.deepEqual(f.evidence.pairAt(a), b)
    assert.doesNotThrow(() => f.receive('subchunk', packet))
    assert.equal(f.evidence.pairAt(a), null)
  }
})

test('a pair across two received chunks becomes valid only when both sides have arrived', () => {
  const f = fixture(), a = { x: 15, y: 65, z: 3 }, b = { ...a, x: 16 }
  f.receive('subchunk', subchunk(a, [wireTag(a, b)])); assert.equal(f.evidence.pairAt(a), null)
  f.receive('subchunk', subchunk(b, [wireTag(b, a)])); assert.deepEqual(f.evidence.pairAt(a), b)
  f.receive('subchunk', subchunk(a, [wireTag(a, b)])); assert.deepEqual(f.evidence.pairAt(a), b, 'refreshing one side does not erase unchanged evidence in a different chunk')
})
