'use strict'
// シード由来の地表バイオームを 64×64 画素のタイルで返す（1画素 = scale ブロック四方の中心）。
// 同じタイルは作り直さないよう、最近使ったものを一定数だけ覚えておく。
const { createBiomeSource } = require('./biome-source')

const TILE = 64
const SCALES = [4, 8, 16, 32, 64]
const MAX_TILE_INDEX = Math.ceil(30000000 / (TILE * 4))

function createTileStore ({ seed, capacity = 512 } = {}) {
  const source = createBiomeSource(BigInt(seed))
  const cache = new Map()

  function tile (scale, tx, tz) {
    if (!SCALES.includes(scale) || ![tx, tz].every(v => Number.isSafeInteger(v) && Math.abs(v) <= MAX_TILE_INDEX)) throw new RangeError('Invalid map tile')
    const key = `${scale}:${tx}:${tz}`
    const hit = cache.get(key)
    if (hit) { cache.delete(key); cache.set(key, hit); return hit }
    const ids = new Uint8Array(TILE * TILE)
    for (let j = 0; j < TILE; j++) {
      const z = (tz * TILE + j) * scale + scale / 2
      for (let i = 0; i < TILE; i++) {
        const x = (tx * TILE + i) * scale + scale / 2
        ids[j * TILE + i] = source.surfaceBiomeAt(x >> 2, z >> 2)
      }
    }
    cache.set(key, ids)
    if (cache.size > capacity) cache.delete(cache.keys().next().value)
    return ids
  }

  return { tile, biomeAt: (x, z) => source.surfaceBiomeAt(Math.floor(x) >> 2, Math.floor(z) >> 2) }
}

module.exports = { createTileStore, TILE, SCALES }
