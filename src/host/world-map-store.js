'use strict'
// 受信した地表の記録（地図アイテム風）を 256×256 ブロックの区画ファイルに保存する。
// 1列 = 色番号(1バイト, 0 は未記録)・地表の高さ(int16)・水深(1バイト)。
// 置き場所: <root>/realm-<id>/<dimension>/r.<rx>.<rz>.bin
const fs = require('node:fs')
const path = require('node:path')

const REGION = 256
const CELLS = REGION * REGION
const MAGIC = Buffer.from('WMP1')
const FILE_BYTES = MAGIC.length + CELLS * 4

const safe = value => String(value).replace(/[^A-Za-z0-9_-]/g, '_')
const regionName = (rx, rz) => `r.${rx}.${rz}.bin`

function emptyRegion () { return { color: new Uint8Array(CELLS), height: new Int16Array(CELLS), depth: new Uint8Array(CELLS), dirty: false } }

function decodeRegion (buffer) {
  if (buffer.length !== FILE_BYTES || !buffer.subarray(0, 4).equals(MAGIC)) return null
  const r = emptyRegion()
  let o = 4
  r.color.set(buffer.subarray(o, o + CELLS)); o += CELLS
  for (let i = 0; i < CELLS; i++) r.height[i] = buffer.readInt16LE(o + i * 2)
  o += CELLS * 2
  r.depth.set(buffer.subarray(o, o + CELLS))
  return r
}

function encodeRegion (r) {
  const buffer = Buffer.alloc(FILE_BYTES)
  MAGIC.copy(buffer, 0)
  let o = 4
  buffer.set(r.color, o); o += CELLS
  for (let i = 0; i < CELLS; i++) buffer.writeInt16LE(r.height[i], o + i * 2)
  o += CELLS * 2
  buffer.set(r.depth, o)
  return buffer
}

function createWorldMapStore ({ root, maxRegions = 64, fsImpl = fs } = {}) {
  const regions = new Map() // `${realm}/${dim}/${rx},${rz}` → region

  function dirOf (realm, dimension) { return path.join(root, `realm-${safe(realm)}`, safe(dimension)) }
  function region (realm, dimension, rx, rz) {
    const id = `${realm}/${dimension}/${rx},${rz}`
    let r = regions.get(id)
    if (!r) {
      try { r = decodeRegion(fsImpl.readFileSync(path.join(dirOf(realm, dimension), regionName(rx, rz)))) } catch {}
      r ||= emptyRegion()
      Object.assign(r, { realm, dimension, rx, rz })
      regions.set(id, r)
      if (regions.size > maxRegions) {
        for (const [key, old] of regions) { if (!old.dirty && key !== id) { regions.delete(key); break } }
      }
    }
    return r
  }
  const index = (x, z) => (((z & 255) << 8) | (x & 255))
  const regionOf = (realm, dimension, x, z) => region(realm, dimension, Math.floor(x / REGION), Math.floor(z / REGION))

  function get (realm, dimension, x, z) {
    const r = regionOf(realm, dimension, x, z), i = index(x, z)
    return r.color[i] ? { color: r.color[i], height: r.height[i], depth: r.depth[i] } : null
  }
  function set (realm, dimension, x, z, { color, height, depth = 0 }) {
    const r = regionOf(realm, dimension, x, z), i = index(x, z)
    if (r.color[i] === color && r.height[i] === height && r.depth[i] === depth) return false
    r.color[i] = color; r.height[i] = height; r.depth[i] = Math.min(255, depth); r.dirty = true
    return true
  }
  function flush () {
    let written = 0
    for (const r of regions.values()) {
      if (!r.dirty) continue
      const dir = dirOf(r.realm, r.dimension), file = path.join(dir, regionName(r.rx, r.rz)), temp = `${file}.tmp`
      fsImpl.mkdirSync(dir, { recursive: true })
      fsImpl.writeFileSync(temp, encodeRegion(r))
      fsImpl.renameSync(temp, file)
      r.dirty = false
      written++
    }
    return written
  }
  return { get, set, flush }
}

module.exports = { createWorldMapStore, decodeRegion, encodeRegion, REGION, FILE_BYTES }
