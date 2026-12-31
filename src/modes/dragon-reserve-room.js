'use strict'

// Room in the reserve chest for one stack of the kit.
//
// The expedition banks a second kit in the large chest of the home
// (dragon-supplies.js `reserve`). The base's chests fill with stone rubble, and a
// deposit into a full chest moves nothing: the step answered 「…の移動を確認します」
// and opened the chest again two seconds later, without end.
//
// From the received slots: the stack fits when a slot is empty, or when a stack
// of the same stackable item has space. Otherwise one stack of rubble (the
// smallest) is named to be taken out into the inventory first. Valuables, tools
// and the kit itself are never taken out; with no rubble either, there is no room.
const RUBBLE = /^minecraft:(?:cobblestone|cobbled_deepslate|stone|deepslate|diorite|andesite|granite|tuff|calcite|dripstone_block|dirt|coarse_dirt|grass_block|gravel|sand|red_sand|sandstone|netherrack|flint|rotten_flesh|leaf_litter|bone|spider_eye|wheat_seeds|[a-z_]+_sapling)$/
// Kit items that stack: the others (tools, armour, a shield) need a slot of their own.
const STACKS = /^minecraft:(?:bread|baked_potato|cooked_[a-z]+|arrow|cobblestone|ender_eye|ender_pearl|blaze_rod|blaze_powder)$/
const free = slot => slot?.known === true && !slot.name && !slot.count

function reserveRoom (slots, stacks) {
  if (!Array.isArray(slots)) return { fits: false, evict: null }
  if (slots.some(free)) return { fits: true, evict: null }
  const merges = stacks.some(stack => STACKS.test(stack.name) && slots.some(slot => slot?.known === true && slot.name === stack.name && slot.count > 0 && slot.count < (stack.name === 'minecraft:ender_pearl' ? 16 : 64)))
  if (merges) return { fits: true, evict: null }
  const wanted = new Set(stacks.map(stack => stack.name))
  const evict = slots.filter(slot => slot?.known === true && slot.count > 0 && RUBBLE.test(slot.name ?? '') && !wanted.has(slot.name)).sort((a, b) => a.count - b.count || a.slot - b.slot)[0] ?? null
  return { fits: false, evict: evict ? { slot: evict.slot, name: evict.name, count: evict.count } : null }
}

// After a previous loss the chest may be partly spent. Take any
// immediately available kit before leaving for the missing materials.
// A Nether refit already has to obtain piglin protection. Wear an
// available pair on the way, but do not mine and spend four more ingots
// on boots that would immediately be swapped out at the gate.
function returnKit (ctx, desired, slots, items, worn) {
  const r = ctx.memory?.recovery
  if (!ctx.shared?.expeditionStarterOnly || ctx.memory?.stage !== 'nether' || !ctx.memory.nether?.roundTrip ||
      !r?.rearm || !r.lootChecked || r.repeated || r.partial || !ctx.memory.early?.reserveReady ||
      ctx.runtime.armor?.()?.known !== true || require('./keep-inventory').keepInventoryRule(ctx)) return desired
  const { count } = require('./dragon-supply-kit')
  if (count('iron_boots', [...slots, ...items, ...worn])) return desired
  return [...desired.filter(([name]) => name !== 'iron_boots'), ['golden_boots', 1]]
}

function recoveryOrder (desired, slots, items, worn = []) {
  const { count } = require('./dragon-supply-kit')
  const ordered = [...desired]
  // A temporary piece is useful for the trip down. Leave the real iron
  // order in place and never fetch a second piece for an occupied slot.
  for (const part of ['chestplate', 'leggings', 'helmet', 'boots']) {
    if (count('iron_' + part, slots) || [...items, ...worn].some(i => i?.count > 0 && i.name?.endsWith('_' + part))) continue
    const spare = ['chainmail', 'copper', 'golden', 'leather'].map(kind => kind + '_' + part).find(name => count(name, slots))
    if (spare) ordered.push([spare, 1])
  }
  ordered.sort(([a], [b]) => Number(count(b, slots) > 0) - Number(count(a, slots) > 0))
  const armed = items.some(row => row?.count > 0 && /_(?:sword|axe)$/.test(row.name) && count(row.name, [row]) > 0)
  if (!armed && !count('iron_sword', slots) && count('stone_sword', slots)) ordered.unshift(['stone_sword', 1])
  return ordered
}

// Meals enough to end a recovery of the Nether stage with none left in the chest. The kit for the gate asks for its own
// twelve afterwards (nether/nether-food.js), so holding exactly eight here only sent the Bot hunting again for each meal
// eaten on the way home (live 2027-01-01 07:54-08:03 JST: 8/8 in the field, two eaten, 7 on the return to the chest).
const RECOVERED_MEALS = 4
const mealsEnough = (ctx, name, held) => name === 'food' && ctx.memory?.stage === 'nether' && held >= RECOVERED_MEALS

module.exports = { reserveRoom, recoveryOrder, returnKit, mealsEnough, RUBBLE }
