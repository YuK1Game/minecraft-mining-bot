'use strict'
// 地図アイテムと同じ考え方の色分け: ブロック名 → 地図色番号（Java の MapColor 番号と色）。
// 0 は「色なし」（たいまつ・ガラスなど地図に写らないもの）で、その下のブロックを見る。
const PALETTE = [
  null, '7fb238', 'f7e9a3', 'c7c7c7', 'ff0000', 'a0a0ff', 'a7a7a7', '007c00', 'ffffff', 'a4a8b8',
  '976d4d', '707070', '4040ff', '8f7748', 'fffcf5', 'd87f33', 'b24cd8', '6699d8', 'e5e533', '7fcc19',
  'f27fa5', '4c4c4c', '999999', '4c7f99', '7f3fb2', '334cb2', '664c33', '667f33', '993333', '191919',
  'faee4d', '5cdbd5', '4a80ff', '00d93a', '815631', '700200', 'd1b1a1', '9f5224', '95576c', '706c8a',
  'ba8524', '677535', 'a04d4e', '392923', '876b62', '575c5c', '7a4958', '4c3e5c', '4c3223', '4c522a',
  '8e3c2e', '251610', 'bd3031', '943f61', '5c191d', '167e86', '3a8e8c', '562c3e', '14b485', '646464',
  'd8af93', '7fa796'
].map(hex => hex && `#${hex}`)

const WATER = 12
// 染料の色名 → [羊毛・コンクリートの色, テラコッタの色]
const DYES = {
  white: [8, 36], orange: [15, 37], magenta: [16, 38], light_blue: [17, 39], yellow: [18, 40], lime: [19, 41], pink: [20, 42], gray: [21, 43],
  light_gray: [22, 44], silver: [22, 44], cyan: [23, 45], purple: [24, 46], blue: [25, 47], brown: [26, 48], green: [27, 49], red: [28, 50], black: [29, 51]
}
const WOODS = { oak: 13, spruce: 34, birch: 2, jungle: 10, acacia: 15, dark_oak: 26, mangrove: 28, cherry: 36, pale_oak: 14, bamboo: 18, crimson: 53, warped: 56 }

// 上から順に最初に当たった規則の色。
const RULES = [
  [/^(air|cave_air|void_air|light_block.*|structure_void|barrier)$/, 0],
  [/(torch|glass|_pane$|rail$|button|lever|pressure_plate|redstone_wire|tripwire|^ladder$|^fire$|^soul_fire$|_sign$|^frame$|_head$|_skull$|candle|^cobweb$|^web$)/, 0],
  [/^(water|flowing_water|bubble_column)$/, WATER],
  [/^(lava|flowing_lava|magma)$/, 4],
  [/(^ice$|packed_ice|blue_ice|frosted_ice)/, 5],
  [/^(snow|snow_layer|powder_snow)$/, 8],
  [/^(grass_block|grass|slime)$/, 1],
  [/^cherry_leaves$/, 20],
  [/^pale_oak_leaves$/, 27],
  [/(leaves|^vine$|lily_pad|waterlily|short_grass|tall_grass|tallgrass|fern|sapling|flower|tulip|dandelion|poppy|orchid|allium|azure|oxeye|cornflower|lily_of|rose|peony|lilac|bush|sugar_cane|reeds|kelp|seagrass|cactus|^bamboo$|sweet_berry|wheat|carrots|potatoes|beetroot|azalea|melon|pumpkin|dripleaf|spore|cocoa)/, 7],
  [/^(moss_block|moss_carpet)$/, 27],
  [/^(diamond_block)$/, 31], [/^(emerald_block)$/, 33], [/^(lapis_block)$/, 32], [/^(gold_block)$/, 30],
  [/^(iron_block|anvil|cauldron|hopper|iron_bars|iron_door|iron_trapdoor)$/, 6],
  [/^(coal_block|obsidian|crying_obsidian|blackstone|basalt|polished_basalt|smooth_basalt)$/, 29],
  [/^(netherrack|nether_brick|nether_gold_ore|quartz_ore|nether_quartz_ore)/, 35],
  [/^crimson_nylium$/, 52], [/^warped_nylium$/, 55], [/^warped_wart_block$/, 58], [/^nether_wart_block$/, 28],
  [/^(soul_sand|soul_soil)$/, 26],
  [/^(end_stone|end_bricks)/, 2],
  [/^(red_sand|red_sandstone|cut_red_sandstone|smooth_red_sandstone)/, 15],
  [/(^sand$|sandstone|^suspicious_sand$|bone_block|glowstone|birch_)/, 2],
  [/^(clay)$/, 9],
  [/^(podzol)$/, 34],
  [/^(mycelium)$/, 24],
  [/^(mud|packed_mud|mud_bricks)$/, 45],
  [/(^dirt$|coarse_dirt|farmland|dirt_path|grass_path|rooted_dirt|granite|jungle_)/, 10],
  [/(deepslate|^tuff|reinforced)/, 59],
  [/(diorite|quartz|calcite)/, 14],
  [/^raw_iron_block$/, 60],
  [/^(terracotta|hardened_clay)$/, 15]
]

const cache = new Map()
function colorOf (name) {
  if (typeof name !== 'string') return null
  const short = name.startsWith('minecraft:') ? name.slice(10) : name
  if (cache.has(short)) return cache.get(short)
  let color = null
  for (const [pattern, c] of RULES) if (pattern.test(short)) { color = c; break }
  if (color === null) {
    const dye = Object.keys(DYES).sort((a, b) => b.length - a.length).find(d => short.startsWith(d + '_'))
    if (dye && /(terracotta|glazed)/.test(short)) color = DYES[dye][1]
    else if (dye && /(wool|carpet|concrete|shulker|bed|banner|stained)/.test(short)) color = DYES[dye][0]
  }
  if (color === null) {
    const wood = Object.keys(WOODS).sort((a, b) => b.length - a.length).find(w => short.startsWith(w + '_') || short.startsWith('stripped_' + w + '_'))
    if (wood) color = WOODS[wood]
    else if (/(planks|_log$|_wood$|chest|crafting_table|barrel|bookshelf|fence|door|trapdoor|note_block|jukebox|loom|lectern|composter|beehive|bee_nest)/.test(short)) color = 13
  }
  if (color === null) color = 11 // 石など、決めていないものは石の色
  cache.set(short, color)
  return color
}

module.exports = { PALETTE, WATER, colorOf }
