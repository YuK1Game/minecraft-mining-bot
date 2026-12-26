'use strict'

// Block light worked out from received blocks. Bedrock sends no light with its chunks, so the level of a cell is
// computed here as the client does: a light source gives its emission, and each step to a neighbouring cell takes
// one level (two through leaves, three through water). The result is a lower bound:
// - a cell that was not received, a whole block and every block lower than a whole one (a slab, a chest, glass)
//   let no light through, though some of them do in the game;
// - only the sources inside the box are counted.
// A cell read as dark here may be lit in the game; a cell read as lit here is lit.
const { low } = require('../low-block')

const AIR = 1, LEAF = 2, WATER = 3, FULL = 4, UNKNOWN = 5, BARRIER = 6, PLANT = 7
const COST = [0, 1, 2, 3, 0, 0, 0, 1]
const SOURCES = [
  [/^minecraft:(?:torch|copper_torch|end_rod)$/, 14],
  [/^minecraft:(?:lantern|glowstone|lava|flowing_lava|fire|campfire|lit_pumpkin|sea_lantern|shroomlight|lit_redstone_lamp|beacon|ochre_froglight|verdant_froglight|pearlescent_froglight)$/, 15],
  [/^minecraft:(?:lit_furnace|lit_blast_furnace|lit_smoker)$/, 13],
  [/^minecraft:(?:soul_torch|soul_lantern|soul_campfire|soul_fire|crying_obsidian)$/, 10],
  [/^minecraft:(?:redstone_torch|glow_lichen|ender_chest)$/, 7]
]
const AIR_NAME = /^minecraft:(?:air|cave_air|void_air|light_block.*)$/

function emission (block) {
  if (block?.known !== true) return 0
  const name = block.name ?? ''
  for (const [test, level] of SOURCES) if (test.test(name)) return level
  return 0
}

function kindOf (block) {
  if (block?.known !== true) return UNKNOWN
  const name = block.name ?? ''
  if (/water/.test(name) || block.extra?.some(layer => /water/.test(layer?.name ?? ''))) return WATER
  if (AIR_NAME.test(name)) return block.extra?.length ? PLANT : AIR
  if (/leaves/.test(name)) return LEAF
  if (/lava/.test(name)) return PLANT
  if (block.boundingBox === 'block') return low(block) || /glass|ice$|barrier|slab|stairs/.test(name) ? BARRIER : FULL
  return PLANT
}

// A box of cells with the kind and the light level of each, read from `getBlock` once per cell.
function createLightBox (getBlock, { minX, minY, minZ, maxX, maxY, maxZ }) {
  const sx = maxX - minX + 1, sy = maxY - minY + 1, sz = maxZ - minZ + 1
  const kinds = new Uint8Array(sx * sy * sz), levels = new Uint8Array(sx * sy * sz)
  const inside = (x, y, z) => x >= minX && x <= maxX && y >= minY && y <= maxY && z >= minZ && z <= maxZ
  const index = (x, y, z) => ((y - minY) * sz + (z - minZ)) * sx + (x - minX)
  // Reads one cell: its kind, and its emission when it is a light source (0 otherwise).
  function read (x, y, z) {
    const block = getBlock(x, y, z)
    kinds[index(x, y, z)] = kindOf(block)
    return emission(block)
  }
  function kind (x, y, z) {
    if (!inside(x, y, z)) return UNKNOWN
    const i = index(x, y, z)
    if (!kinds[i]) read(x, y, z)
    return kinds[i]
  }
  const level = (x, y, z) => inside(x, y, z) ? levels[index(x, y, z)] : 0
  // The light of one source at (x, y, z), spread through the cells that let light through.
  function propagate (field, x, y, z, emitted) {
    if (!inside(x, y, z) || !(emitted > field[index(x, y, z)])) return
    field[index(x, y, z)] = emitted
    const queue = [x, y, z, emitted]
    for (let at = 0; at < queue.length; at += 4) {
      const cx = queue[at], cy = queue[at + 1], cz = queue[at + 2], here = queue[at + 3]
      if (here <= 1 || field[index(cx, cy, cz)] > here) continue
      for (let side = 0; side < 6; side++) {
        const nx = cx + (side === 0) - (side === 1), ny = cy + (side === 2) - (side === 3), nz = cz + (side === 4) - (side === 5)
        if (!inside(nx, ny, nz)) continue
        const cost = COST[kind(nx, ny, nz)]
        if (!cost) continue
        const next = here - cost, i = index(nx, ny, nz)
        if (next > field[i]) { field[i] = next; queue.push(nx, ny, nz, next) }
      }
    }
  }
  const spread = (x, y, z, emitted) => propagate(levels, x, y, z, emitted)
  function wouldLight (source, cells, emitted) {
    const trial = levels.slice()
    propagate(trial, source.x, source.y, source.z, emitted)
    return cells.some(({ x, y, z }) => inside(x, y, z) && !level(x, y, z) && trial[index(x, y, z)] > 0)
  }
  return { minX, minY, minZ, maxX, maxY, maxZ, inside, read, kind, level, spread, wouldLight }
}

module.exports = { AIR, LEAF, WATER, FULL, UNKNOWN, BARRIER, PLANT, emission, kindOf, createLightBox }
