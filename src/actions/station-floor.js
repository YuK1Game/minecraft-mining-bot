'use strict'

// Floors a crafting table or a furnace may be set down on, besides the ordinary ground every placement takes
// (quarry/storage/storage-site-terrain.js `placementSupportOk`: the overworld's natural ground and planks).
//
// A workstation the Bot puts down for one craft falls nowhere and floods nothing: it needs a full block under it and
// nothing else. The ordinary rule knows the overworld's ground only, so where the Bot stood on anything else no table
// could be placed at all:
// - live 2026-12-09 23:34-23:38 JST by the overworld gate (15462, 72, 11654), which stands in the crown of an oak: back
//   from the nether for pickaxes with a table, 73 cobblestone, sticks and 65 gold nuggets in the bag, every cell round
//   the gate has leaves or obsidian under it. 「作業台を置ける場所がありません（空いたマス 7・掘れる壁 0・設置先の下に安全な
//   通常の地面ブロックが必要です。）」, the kit stood on 「golden_boots 0/1 ← gold_ingot 0/4」;
// - in the nether every floor is netherrack, basalt or blackstone, so nothing could be made there at all.
// Loose and wet floors stay refused as for every placement (sand, gravel, powder, liquids, scaffolding), and so does
// anything that is not a plain full block (chests, slabs, fences, doors: not named here).
const STATIONS = new Set(['minecraft:crafting_table', 'minecraft:furnace'])
const MASONRY = /^minecraft:(?:stonebrick|(?:cracked_|mossy_)?stone_bricks)$/
const FLOOR = new RegExp('^minecraft:(?:' + [
  '(?:[a-z_]+_)?leaves2?', 'azalea_leaves_flowered', '[a-z_]+_log', '[a-z_]+_wood', '(?:crimson|warped)_(?:stem|hyphae|nylium)',
  'netherrack', 'basalt', 'smooth_basalt', 'blackstone', 'nether_brick', 'nether_bricks', 'red_nether_brick', 'soul_soil',
  'obsidian', 'crying_obsidian', 'end_stone', 'sandstone', 'red_sandstone', 'mossy_cobblestone',
  'podzol', 'mycelium', 'mud', 'packed_mud', 'terracotta', 'hardened_clay',
  // A bastion's walls and floors, and the nether's other full blocks: live 2026-12-11 10:58:38 and 10:59:10 JST at a
  // bastion's polished blackstone bricks near (2005, 78, 1838), out of pickaxes with sticks, 35 cobblestone and two
  // tables in the bag, 「作業台を置ける場所がありません（空いたマス 8・掘れる壁 0・設置先の下に安全な通常の地面ブロックが必要です。）」.
  '(?:cracked_|chiseled_)?polished_blackstone(?:_bricks)?', 'gilded_blackstone', 'polished_basalt', '(?:nether|warped)_wart_block',
  'quartz_block', 'smooth_quartz', 'glowstone', 'shroomlight', 'cracked_nether_bricks', 'chiseled_nether_bricks',
  '(?:cobbled_|polished_|chiseled_)?deepslate', 'deepslate_(?:bricks|tiles)', 'cracked_deepslate_(?:bricks|tiles)', 'tuff', 'calcite'
].join('|') + ')$')
const HAZARD = /(?:water|lava|sand$|gravel$|concrete_powder$|anvil$|scaffolding)/

// item: the block being placed (minecraft:crafting_table). support: the received block under its cell.
function stationFloorOk (item, support) {
  // In a portal room the same brick floor has to support a workstation,
  // a double chest, and the cobblestone steps outside the frame ring.
  if (MASONRY.test(support?.name)) {
    return (STATIONS.has(item) || item === 'minecraft:chest' || item === 'minecraft:cobblestone') &&
      support.known === true && support.boundingBox === 'block' && !support.extra?.length &&
      !support.protected && !support.protectionSource
  }
  return STATIONS.has(item) && support?.known === true && support.boundingBox === 'block' && typeof support.name === 'string' &&
    !support.extra?.length && !HAZARD.test(support.name) && FLOOR.test(support.name)
}

// The plain blocks a pillar is laid with, in the Nether, where no floor is the overworld's ground: the first step up off
// netherrack was refused 「設置先の下に安全な通常の地面ブロックが必要です。」, and so was every step onto a netherrack one.
const NETHER_FILL = /^minecraft:(?:netherrack|cobblestone|cobbled_deepslate|dirt)$/
const NETHER_FLOOR = /^minecraft:(?:netherrack|(?:polished_|smooth_)?basalt|(?:polished_)?blackstone|nether_bricks?|red_nether_brick|soul_soil|(?:crimson|warped)_nylium|(?:nether|warped)_wart_block)$/
const netherFillFloorOk = (dimension, item, support) => dimension === 'nether' && NETHER_FILL.test(item) && support?.known === true &&
  support.boundingBox === 'block' && NETHER_FLOOR.test(support.name) && !support.extra?.length && !support.protected && !support.protectionSource

module.exports = { stationFloorOk, netherFillFloorOk, STATIONS }
