'use strict'

// The biomes of the chunk columns the server sent, read from the level_chunk payload.
//
// A column's biomes follow its sub-chunks (none of them when the blocks are asked for one sub-chunk at a time): one
// paletted storage a section, in the layout of a block layer (world.js `readRuntimeSection`), and a header of 0xff
// for "the same as the section below". Only the palettes are read: which biomes a column holds, not where in it.
// The nether's endermen live in the warped forest, and a block of it is received only within some sixty metres of
// the Bot; the columns arrive from much farther (the server's chunk radius).
const MAX_SECTIONS = 25

function readBiomeIds (buffer, start = 0) {
  const ids = new Set()
  if (!buffer || typeof buffer.length !== 'number') return ids
  let offset = start
  const byte = () => { if (offset >= buffer.length) throw new Error('Truncated biomes'); return buffer[offset++] }
  const signedVarint = () => {
    let raw = 0
    for (let shift = 0; shift <= 28; shift += 7) {
      const value = byte()
      raw |= (value & 0x7f) << shift
      if (!(value & 0x80)) return (raw >>> 1) ^ -(raw & 1)
    }
    throw new Error('Varint is too long')
  }
  for (let section = 0; section < MAX_SECTIONS && offset < buffer.length; section++) {
    const header = byte()
    if (header === 0xff) { if (section === 0) break; continue }
    // What follows the biomes (the border blocks, block entities) is not a runtime palette.
    if (!(header & 1)) break
    const bits = header >>> 1
    if (bits === 0) { ids.add(signedVarint()); continue }
    if (![1, 2, 3, 4, 5, 6, 8, 16].includes(bits)) break
    offset += Math.ceil(4096 / Math.floor(32 / bits)) * 4
    const size = signedVarint()
    if (size < 1 || size > 4096) break
    for (let i = 0; i < size; i++) ids.add(signedVarint())
  }
  return ids
}

function createBiomeColumns ({ max = 4096 } = {}) {
  const columns = new Map()
  let errors = 0
  function note (x, z, payload, start = 0) {
    let ids
    try { ids = readBiomeIds(payload, start) } catch { errors++; return }
    // An id the game does not have means the bytes were not biomes: nothing is kept of that column.
    if (!ids.size || [...ids].some(id => !Number.isInteger(id) || id < 0 || id > 255)) { if (ids.size) errors++; return }
    const id = `${x},${z}`
    columns.delete(id)
    columns.set(id, ids)
    while (columns.size > max) columns.delete(columns.keys().next().value)
  }
  // Chunk columns (chunk coordinates) that hold the biome.
  function columnsWith (biome) {
    const out = []
    for (const [id, ids] of columns) if (ids.has(biome)) { const [x, z] = id.split(',').map(Number); out.push({ x, z }) }
    return out
  }
  return { note, columnsWith, clear: () => columns.clear(), stats: () => ({ biomeColumns: columns.size, biomeErrors: errors }) }
}

module.exports = { readBiomeIds, createBiomeColumns }
