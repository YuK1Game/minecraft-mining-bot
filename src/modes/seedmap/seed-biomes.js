'use strict'

// Overworld biomes from the world seed (user 2026-12-30 JST: 「シード値からバイオームも探せるでしょ」).
// Since 1.18 Bedrock lays the overworld biomes out from the full 64-bit seed as Java does; cubiomes (MIT, Cubitect)
// implements that generator and is compiled here to WebAssembly (scripts/seed-biomes/build.sh). Checked on the old
// world's seed against what the Bot met there: the iceberg sea of 2026-12-12 (16971, 13017) reads frozen_ocean and the
// snow it dug through at (16771, 12742) reads snowy_plains. A guess like the structure finders: the received blocks
// stay the only proof of what stands there.
const fs = require('fs')
const path = require('path')

// cubiomes BiomeID values (biomes.h).
const ID = {
  ocean: 0, plains: 1, desert: 2, windswept_hills: 3, forest: 4, taiga: 5, swamp: 6, river: 7, frozen_ocean: 10, frozen_river: 11,
  snowy_plains: 12, mushroom_fields: 14, beach: 16, jungle: 21, sparse_jungle: 23, deep_ocean: 24, stony_shore: 25, snowy_beach: 26,
  birch_forest: 27, dark_forest: 29, snowy_taiga: 30, old_growth_pine_taiga: 32, windswept_forest: 34, savanna: 35, savanna_plateau: 36,
  badlands: 37, wooded_badlands: 38, warm_ocean: 44, lukewarm_ocean: 45, cold_ocean: 46, deep_warm_ocean: 47, deep_lukewarm_ocean: 48,
  deep_cold_ocean: 49, deep_frozen_ocean: 50, sunflower_plains: 129, flower_forest: 132, old_growth_birch_forest: 155,
  old_growth_spruce_taiga: 160, windswept_savanna: 163, bamboo_jungle: 168, dripstone_caves: 174, lush_caves: 175, meadow: 177,
  grove: 178, snowy_slopes: 179, jagged_peaks: 180, frozen_peaks: 181, stony_peaks: 182, deep_dark: 183, mangrove_swamp: 184,
  cherry_grove: 185, pale_garden: 186
}
const NAME = Object.fromEntries(Object.entries(ID).map(([k, v]) => [v, k]))
const WET = new Set(['ocean', 'deep_ocean', 'frozen_ocean', 'deep_frozen_ocean', 'warm_ocean', 'deep_warm_ocean', 'lukewarm_ocean', 'deep_lukewarm_ocean', 'cold_ocean', 'deep_cold_ocean', 'river', 'frozen_river'].map(n => ID[n]))

let exports_ = null, seeded = null
function generator () {
  if (!exports_) {
    const stub = () => 0
    const wasm = fs.readFileSync(path.join(__dirname, 'cubiomes-biomes.wasm'))
    exports_ = new WebAssembly.Instance(new WebAssembly.Module(wasm), { wasi_snapshot_preview1: { fd_close: stub, fd_fdstat_get: stub, fd_seek: stub, fd_write: stub, proc_exit: stub } }).exports
  }
  return exports_
}

function use (seed) {
  const s = BigInt.asUintN(64, BigInt(seed))
  const g = generator()
  if (seeded !== s) { g.setup(Number(s & 0xffffffffn), Number(s >> 32n), g.mcNewest()); seeded = s }
  return g
}

// The biome id at block (x, y, z) of the overworld, or null with no usable seed.
function biomeAt (seed, x, z, y = 72) {
  if (seed == null || ![x, y, z].every(Number.isFinite)) return null
  let g
  try { g = use(seed) } catch { return null }
  return g.biome4(Math.floor(x) >> 2, Math.floor(y) >> 2, Math.floor(z) >> 2)
}

const biomeName = id => NAME[id] ?? (id == null ? null : `biome_${id}`)

module.exports = { biomeAt, biomeName, ID, WET }
