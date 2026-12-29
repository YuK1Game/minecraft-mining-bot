'use strict'

const { toolOf } = require('../quarry/quarry-rules')
const { ingredient } = require('./dragon-supply-recipes')

const FOOD = /^minecraft:(?:bread|baked_potato|cooked_(?:beef|porkchop|mutton|chicken|salmon|cod|rabbit))$/
// What the house's furnace makes into food (`raw_food`): counted and taken from a chest as one group, as `food` is.
const RAW_FOOD = /^minecraft:(?:beef|porkchop|mutton|chicken|salmon|cod|rabbit)$/
const ITEMS = ['iron_helmet', 'iron_chestplate', 'iron_leggings', 'iron_boots', 'iron_sword', 'iron_pickaxe', 'shield']
const SPARE_CRAFTED = ['iron_helmet', 'iron_chestplate', 'iron_leggings', 'iron_boots', 'iron_sword', 'shield']
// The first kit at home: armour and a sword come before the food, and the food is a small first stock.
// The kit is held twice (one in the chest, one carried). With 32 food second in the list the Bot hunted for
// 64 cooked food with a stone sword and no armour, and every death sent it back to wooden tools
// (live 2026-11-19: deaths 01:09, 01:34, 07:44, 11:01 JST, cooked food never above 7).
const HOME_FOOD = 8
const home = [['iron_pickaxe', 1], ...ITEMS.filter(name => name !== 'iron_pickaxe').map(name => [name, 1]), ['food', HOME_FOOD], ['bucket', 1]]
const spare = [...ITEMS.map(name => [name === 'iron_pickaxe' ? 'diamond_pickaxe' : name, 1]), ['bow', 1], ['arrow', 64], ['water_bucket', 1], ['food', 32], ['cobblestone', 128]]
// Compressed stronghold departure materials for the spare outpost chest:
// replace the 6 unstackable iron/shield pieces with stackable iron ingots (27),
// planks (12, covering shield 6 + sticks 2 + torch/stick margin 4) and 1 crafting
// table, then craft the full `spare` kit at the stronghold outpost chest.
const spareCompact = [['iron_ingot', 27], ['planks', 12], ['crafting_table', 1], ['diamond_pickaxe', 1], ['bow', 1], ['arrow', 64], ['water_bucket', 1], ['food', 32], ['cobblestone', 128]]
const active = ['diamond_helmet', 'diamond_chestplate', 'diamond_leggings', 'diamond_boots', 'diamond_pickaxe', 'diamond_sword', 'shield', 'water_bucket', 'bow'].map(name => [name, 1])
const end = [...active, ['food', 32], ['arrow', 128], ['cobblestone', 128]]
// Restoring the kit in the mine uses the same gear order as the first
// expedition: the first three diamonds keep the remaining ore mineable.
const departureGear = require('./player-diamond-gear').GEAR.map(piece => piece.output)
const miningKit = [...departureGear.map(name => end.find(row => row[0] === name)),
  ...end.filter(([name]) => !departureGear.includes(name))]
const PICK = 'diamond_pickaxe'
const minePicks = new Map(end).get(PICK) + new Map(spare).get(PICK)
const miningWithSpare = [...miningKit.slice(0, departureGear.length), [PICK, minePicks], ...miningKit.slice(departureGear.length)]
function outpostPickGoal (ctx) {
  const branch = ctx.memory?.early?.mine?.branch
  if (!branch?.plan || ctx.memory.recovery || ctx.memory.lootRecovery || ctx.shared?.mineFetch ||
      !require('./mining/mine-commissioning').refitDiamonds(ctx, branch.request) ||
      require('./keep-inventory').keepInventoryRule(ctx)) return 0
  // A previous diamond order can still be recorded on a later trip
  // for flint. Don't divert that trip from a rung after a correction.
  const feet = ctx.getFeet?.(), shaft = branch.plan.shaft?.ladder
  if (!feet || !shaft || (Math.floor(feet.x) === shaft.x && Math.floor(feet.z) === shaft.z)) return 0
  return require('./mining/mine-location').insideMine(ctx, branch) ? minePicks : 0
}
function orderForMine (ctx, kit, main, worn) {
  if (kit !== end || !ctx.shared?.expeditionStarterOnly || ctx.memory?.stage !== 'stronghold' ||
      ctx.memory.stronghold?.departed) return kit
  // The outpost kit requires a second pick. Finish the worn equipment
  // first, then take those last three diamonds on the same descent.
  const ordered = outpostPickGoal(ctx) ? miningWithSpare : miningKit
  if (!main || !worn || !ctx.memory.nether?.finished || ctx.memory.stronghold?.outpostChest ||
      ctx.memory.recovery || ctx.memory.lootRecovery || ctx.shared.mineFetch && !ctx.shared.mineFetch.done ||
      require('./keep-inventory').keepInventoryRule(ctx)) return ordered
  // Iron mining can consume a departure stack in slabs and hazard
  // repairs. Finish the iron trip first, including the empty bucket
  // needed for the second water fill. Keep the final kit check intact.
  const compact = new Map(compactReserveKit(main, worn))
  const buckets = Math.max(0, compact.get('water_bucket') - count('water_bucket', main) - count('bucket', main))
  const iron = (compact.get('iron_ingot') ?? 0) + buckets * ingredient.bucket.iron_ingot
  if (count('iron_ingot', main) >= iron) return ordered
  return ordered.flatMap(row => row[0] === 'cobblestone' ? [['iron_ingot', iron], row] : [row])
}
// The End while the server keeps the inventory over a death (keep-inventory.js): a death costs the walk from the outpost
// bed and nothing else, so working iron or better is enough. The diamond kit asks for twenty-nine diamonds, and a kit
// lost before the rule was on left the Bot in iron (2026-12-06); `countOrBetter` counts a better piece as the iron one.
const endLight = [...['iron_helmet', 'iron_chestplate', 'iron_leggings', 'iron_boots', 'iron_pickaxe', 'iron_sword', 'shield', 'water_bucket', 'bow'].map(name => [name, 1]), ['food', 32], ['arrow', 128], ['cobblestone', 128]]
const nether = [['golden_boots', 1], ['shield', 1], ['flint_and_steel', 1], ['bow', 1], ['arrow', 32], ['food', 32], ['cobblestone', 128]]
const bare = name => String(name).replace(/^minecraft:/, '')
const full = name => 'minecraft:' + bare(name)
function toolUsable (item) {
  if (item?.durabilityRemaining == null) return true
  const tool = toolOf(item)
  if (tool && tool.tier <= 3) return item.durabilityRemaining >= 0
  return item.durabilityRemaining > 1
}
function matches (name, item) {
  if (!item?.name || !item.count || !toolUsable(item)) return false
  if (name === 'food') return FOOD.test(item.name)
  if (name === 'raw_food') return RAW_FOOD.test(item.name)
  if (name === 'bed') return /^(?:minecraft:)(?:bed|[a-z_]+_bed)$/.test(item.name)
  if (name === 'planks') return /_planks$/.test(item.name)
  if (name === 'log') return require('./wood-names').LOG.test(item.name)
  return item.name === full(name)
}
const count = (name, items) => items.filter(row => matches(name, row)).reduce((sum, row) => sum + row.count, 0)
// An iron piece or tool, or the same of diamond or netherite.
const countOrBetter = (name, items) => count(name, items) +
  (name.startsWith('iron_') ? ['diamond_', 'netherite_'].reduce((sum, prefix) => sum + count(prefix + name.slice(5), items), 0) : 0)
// Amount of this exact item that must stay in main inventory while stocking
// a second kit. A worn piece or a working higher-tier equivalent covers it.
function homeCarryNeed (name, amount, main, worn) {
  let alternatives = []
  if (name.startsWith('iron_')) alternatives = ['diamond_', 'netherite_'].map(prefix => prefix + name.slice(5))
  if (name === 'bucket') alternatives = ['water_bucket']
  const better = alternatives.reduce((n, item) => n + count(item, [...main, ...worn]), 0)
  return Math.max(0, amount - count(name, worn) - better)
}

// A stronghold refit needs a single working set. The number to keep
// while banking a reserve includes the pieces in the bag; those are
// already paid for when budgeting the materials for replacements.
function refitIronCost (main, worn, kit = home) {
  return kit.reduce((sum, [name, amount]) => {
    const missing = Math.max(0, homeCarryNeed(name, amount, main, worn) - count(name, main))
    return sum + (ingredient[name]?.iron_ingot ?? 0) * missing
  }, 0)
}

function workingPickTier (item) {
  if (!item?.count || !toolUsable(item)) return 0
  const tool = toolOf(item)
  return tool?.kind === 'pickaxe' ? tool.tier : 0
}
function hasWorkingPick (items, tier) {
  const minimum = toolOf(tier + '_pickaxe').tier
  return items.some(item => workingPickTier(item) >= minimum)
}

const combined = (...lists) => {
  const amounts = new Map()
  for (const [name, value] of lists.flat()) amounts.set(name, (amounts.get(name) ?? 0) + value)
  return [...amounts]
}

// Combined `end` combat kit plus compact outpost spare materials. Any unstackable
// spare piece already held beyond the active `end` kit reduces the ingots/planks
// requested so the Bot never mines redundant iron or wood.
function compactReserveKit (items = [], worn = []) {
  const carried = [...items, ...worn]
  const endMap = new Map(end)
  const extraParts = []
  let iron = 0, planks = 0, sticks = 0, needsCraft = false
  for (const [name, amount] of spare) {
    if (!SPARE_CRAFTED.includes(name)) {
      extraParts.push([name, amount])
      continue
    }
    const activeNeed = endMap.get(name) ?? 0
    const spareHave = Math.max(0, count(name, carried) - activeNeed)
    const missing = Math.max(0, amount - spareHave)
    if (missing <= 0) continue
    needsCraft = true
    const recipe = ingredient[name] ?? {}
    iron += (recipe.iron_ingot ?? 0) * missing
    planks += (recipe.planks ?? 0) * missing
    sticks += (recipe.stick ?? 0) * missing
  }
  const stickPlanks = sticks > 0 ? Math.ceil(sticks / 4) * 2 : 0
  if (iron > 0) extraParts.push(['iron_ingot', iron])
  if (planks + stickPlanks > 0) extraParts.push(['planks', planks + stickPlanks + 4])
  if (needsCraft) extraParts.push(['crafting_table', 1])
  return combined(end, extraParts)
}

// Check the unstackable alternatives while beside the home chests. An
// index entry only selects a chest. Only the next inventory can lower
// the quantities returned by compactReserveKit.
async function reusableAtHome (ctx, items, worn, ports) {
  if (!ctx.shared?.expeditionStarterOnly || ctx.memory?.stage !== 'stronghold' || ctx.memory.stronghold?.departed ||
      ctx.memory.recovery || ctx.memory.lootRecovery || ctx.shared.inventoryUncertain || items.length >= 32 ||
      require('./keep-inventory').keepInventoryRule(ctx)) return null
  const iron = new Map(compactReserveKit(items, worn)).get('iron_ingot') ?? 0
  if (count('iron_ingot', items) >= iron) return null
  const { takeStored } = require('./dragon-stored-items')
  for (const [name, total] of combined(end, spare)) {
    if (!SPARE_CRAFTED.includes(name)) continue
    const target = total - count(name, worn)
    if (count(name, items) >= target) continue
    const taken = await takeStored(ctx, name, target, { ...ports, nearOnly: true })
    if (taken || ctx.cancelled?.()) return taken
  }
  return null
}

module.exports = { home, spare, spareCompact, end, endLight, orderForMine, outpostPickGoal, countOrBetter, nether, combined, compactReserveKit, reusableAtHome, matches, count, full, bare, workingPickTier, hasWorkingPick, homeCarryNeed, refitIronCost }
