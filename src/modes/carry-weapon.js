'use strict'

// The expedition carries a weapon.
//
// The first sword is made by the starter jobs (wood, then stone). After that the expedition has the player, and its
// kit asks for an iron sword only after the four pieces of armour (dragon-supply-kit.js `home`: 48 ingots for the
// two sets). A stone sword lasts 131 hits. When it broke nothing made another: with no weapon the fight does not
// start, and 「武器がないため敵から離れます」 is all that is left (player-flee.js).
// Live 2026-11-20 JST (house at (9877,64,10138)): the stone sword had 37 uses at 20:32 and struck its last blow at
// 21:10:23 (58 blows on zombies and creepers from 20:58). Until 21:39 the bag held no weapon, with more than 160
// cobblestone, sticks and a crafting table in it. 21:34:57 「武器がないため敵から離れます（体力 19.8、creeper 7.5m）」,
// 21:35:00 the creeper's blast 2.8 m away, 21:35:06 dead. The next sword was made at 21:39 by the starter jobs,
// after the second death.
//
// The rule, as for the pickaxe that digs rock (dig-tool.js `diggerWanted`): with no weapon in the bag (the same
// reading as the flight's, player-flee.js `unarmed`) and the cobblestone for a stone sword carried, one is made
// before other work: 'make' with the wood for its stick (and for a table, when none is carried or stands near),
// 'wood' with too little (the caller fetches a log where that is a short walk). Otherwise false.
const { unarmed } = require('./player-flee')

const COBBLE = 2, STICK_PLANKS = 2, TABLE_PLANKS = 4, WOOD_SWORD_PLANKS = 2
// A weak blade is mended the same way while the parts are carried: the only melee weapon a wooden or golden one, or one
// with WORN_USES or fewer uses received. After the deaths of 07:15 the Bot fought on with a wooden sword at 4 uses and
// 400 cobblestone in the bag; when it broke the fights stood down (EMPTY_HANDED_AVOID) and five deaths followed
// (live 2026-12-03 07:15-07:59 JST). A stone sword kills a zombie in four blows, a wooden one in five.
const WORN_USES = 8
const MELEE = /^minecraft:(?:[a-z]+)_(?:sword|axe)$/
const usesLeft = item => Number.isFinite(item?.durabilityRemaining) ? item.durabilityRemaining : Number.isSafeInteger(item?.maxDurability) && Number.isSafeInteger(item?.durabilityUsed) ? item.maxDurability - item.durabilityUsed : null
const sound = item => item?.count > 0 && MELEE.test(item.name ?? '') && !/^minecraft:(?:wooden|golden)_/.test(item.name) && (usesLeft(item) ?? Infinity) > WORN_USES
const weakBlade = items => !items.some(sound)

// items: the received inventory rows. held(name): the count of a kit name ('cobblestone', 'stick', 'planks', 'log').
// table(): a crafting table is carried or stands near (asked only of a bag with no weapon and the cobblestone).
function weaponWanted (items, held, { table = () => false, wooden = false } = {}) {
  if (!Array.isArray(items)) return false
  const wood = held('planks') + 4 * held('log')
  const stick = held('stick') >= 1 ? 0 : STICK_PLANKS, bench = () => table() ? 0 : TABLE_PLANKS
  // An empty bow cannot replace the last broken sword. Keep it, but
  // make a blade from carried materials before walking into another fight.
  const bowOnly = items.some(i => i?.count > 0 && i.name === 'minecraft:bow') &&
    !items.some(i => i?.count > 0 && /(?:_sword|_axe|:trident|:mace|:crossbow|:arrow|_arrow)$/.test(i.name))
  if (!unarmed({ items }) && !bowOnly) return weakBlade(items) && held('cobblestone') >= COBBLE && wood >= stick + bench() ? 'make' : false
  if (held('cobblestone') >= COBBLE) return wood >= stick + bench() ? 'make' : 'wood'
  if (!wooden) return false
  // No cobblestone (a fresh start, or a death that took it): a wooden sword of the wood carried, rather than none. Unarmed
  // with 11 logs carried, a creeper's blast and a skeleton's arrows went unanswered (live 2026-11-29 21:54 JST).
  return wooden && wood >= WOOD_SWORD_PLANKS + stick + bench() ? 'make_wooden' : false
}

module.exports = { weaponWanted, weakBlade, WORN_USES }
