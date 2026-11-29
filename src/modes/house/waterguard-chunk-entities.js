'use strict'

// Read-only BlockActor receipts, including those sent at reconnect. No host
// cache mutation and no scan for an NBT-looking byte inside arbitrary data.
// Format: Mojang SubChunk request system, "SubChunk Serialized data"; and
// PrismarineJS/prismarine-chunk src/bedrock/1.18/ChunkColumn.js (network decode).
// https://mojang.github.io/bedrock-protocol-docs/guides/sub-chunk-request-system-v1-18-10/
const { readRuntimeSection } = require('../../host/world')
const nbt = require('prismarine-nbt')
const LIMIT = 1024 * 1024, MAX_ENTITIES = 256, MAX_SECTIONS = 64
const coord = n => Number.isSafeInteger(n) && Math.abs(n) <= 1875000
const payload = buffer => Buffer.isBuffer(buffer) && buffer.length <= LIMIT

function nbtList (buffer, offset, area) {
  const result = []
  while (offset < buffer.length) {
    if (result.length >= MAX_ENTITIES || buffer[offset] !== 0x0a) throw new Error('Unsupported block entity payload')
    const { data, metadata } = nbt.protos.littleVarint.parsePacketBuffer('nbt', buffer, offset)
    if (!(metadata.size > 0) || offset + metadata.size > buffer.length || data.type !== 'compound') throw new Error('Incomplete block entity')
    offset += metadata.size
    const p = Object.fromEntries(['x', 'y', 'z'].map(k => [k, data.value?.[k]?.value]))
    if (!Object.values(p).every(Number.isSafeInteger) || Math.floor(p.x / 16) !== area.x || Math.floor(p.z / 16) !== area.z || area.y != null && Math.floor(p.y / 16) !== area.y) throw new Error('Block entity outside received chunk')
    result.push({ position: p, nbt: data })
  }
  return result
}

function biomeEnd (buffer, start) {
  let offset = start, sections = 0
  const byte = () => { if (offset >= buffer.length) throw new Error('Truncated biome data'); return buffer[offset++] }
  const unsigned = () => {
    let value = 0
    for (let shift = 0; shift <= 28; shift += 7) {
      const next = byte()
      if (shift === 28 && next > 15) throw new Error('Invalid biome integer')
      value |= (next & 127) << shift
      if (!(next & 128)) return value >>> 0
    }
    throw new Error('Invalid biome integer')
  }
  const nonnegative = () => { const value = unsigned(); if (value & 1) throw new Error('Negative biome integer'); return value >>> 1 }
  while (offset < buffer.length && buffer[offset] !== 0) {
    if (++sections > MAX_SECTIONS) throw new Error('Biome section budget exceeded')
    const header = byte()
    if (header === 255) { if (sections === 1) throw new Error('Biome reuse without receipt'); continue }
    const bits = header >>> 1
    if (!(header & 1) || ![0, 1, 2, 3, 4, 5, 6, 8, 16].includes(bits)) throw new Error('Unknown biome palette')
    if (!bits) { nonnegative(); continue }
    offset += Math.ceil(4096 / Math.floor(32 / bits)) * 4
    if (offset > buffer.length) throw new Error('Truncated biome cells')
    const size = nonnegative()
    if (size < 1 || size > 4096 || size > 2 ** bits) throw new Error('Invalid biome palette')
    for (let i = 0; i < size; i++) nonnegative()
  }
  if (!sections || byte() !== 0) throw new Error('Unsupported border blocks')
  return offset
}

function chunkEntities (name, packet) {
  const groups = []
  if (name === 'subchunk' && packet?.origin && Array.isArray(packet.entries) && packet.entries.length <= 256) {
    for (const entry of packet.entries) {
      const area = { x: packet.origin.x + entry.dx, y: packet.origin.y + entry.dy, z: packet.origin.z + entry.dz }
      if (![area.x, area.y, area.z].every(coord)) continue
      const group = { area, entities: [] }; groups.push(group)
      if (packet.cache_enabled || entry.result !== 'success' || !payload(entry.payload)) continue
      try {
        const section = readRuntimeSection(entry.payload, 0, area.y)
        if (section.y !== area.y) continue
        group.entities = nbtList(entry.payload, section.offset, area)
      } catch { /* An unknown or incomplete chunk has no pairing evidence. */ }
    }
  } else if (name === 'level_chunk' && coord(packet?.x) && coord(packet?.z)) {
    const area = { x: packet.x, z: packet.z }, group = { area, entities: [] }; groups.push(group)
    const count = packet.sub_chunk_count
    if (packet.cache_enabled || !Number.isSafeInteger(count) || count < 0 || count > MAX_SECTIONS || !payload(packet.payload)) return groups
    try {
      let offset = 0
      for (let index = 0; index < count; index++) offset = readRuntimeSection(packet.payload, offset, (packet.dimension === 0 || packet.dimension === 'overworld' ? -4 : 0) + index).offset
      group.entities = nbtList(packet.payload, biomeEnd(packet.payload, offset), area)
    } catch { /* Do not retain an earlier observation after chunk replacement. */ }
  }
  return groups
}

module.exports = { chunkEntities, nbtList, biomeEnd }
