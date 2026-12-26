'use strict'

// Room in the bag for the nether trip.
//
// The tunnel's kit is ten stone pickaxes, one slot each. The bag that came back from the nether held 36 stacks, none
// of them rubble (live 2026-12-09 21:22 JST: four stone pickaxes, gunpowder 2, brown mushroom 3, light grey wool 1,
// pufferfish 1, leather 1, dirt 64, rotten flesh 4, tropical fish 1, magma cream 1 beside a stack of 64 ...). The
// stash would bank thirteen of them, at home, 185 m from the gate where the kit is made; the pack room throws rubble
// only. With no slot free the pickaxes could not be made, the walk home could not dig its step (20:58 JST
// 「DIG_START_FAILED: 持ち物が満杯です。」) and ended in a pond for fifty minutes.
// - At the nether stage on the overworld the bag keeps FREE slots free.
// - Near the house (HOME_M) the stash is asked to bank what it would bank at 35 slots (dragon-pack-stash.js). When
//   the stash gave up its walk and rests, the room is made by the throw, as away from the house.
// - Away from it, the stacks the stash would bank are thrown from where the Bot stands (player-discard.js walks 3-6 m
//   off and back), least useful first, until FREE slots are free. Never food or what becomes food, never metal, ore,
//   gems or coal, never the parts of arrows, bow and rod, never swords, pickaxes, armour or leather, never what the stage's kit or the active supply keeps
//   (stashableStacks leaves those out).
// - One look a minute when nothing could be thrown (in water, no spot).
const { stashableStacks, activeSupplyKeep } = require('../dragon-pack-stash')
const { matches } = require('../dragon-supply-kit')
const { occupied } = require('../mining/mine-carry')
const { discardJunk } = require('../player-discard')

// HOME_M is the field kitchen's line too (field-kitchen.js FAR_M): nearer than that the house is used.
const FREE = 8, HOME_M = 64, AGAIN_MS = 60000
const bare = name => String(name ?? '').replace(/^minecraft:/, '')
const FOOD = /^(?:beef|porkchop|mutton|chicken|rabbit|cod|salmon|apple|bread|potato|carrot|beetroot|wheat|melon_slice|sweet_berries|glow_berries|baked_potato|pumpkin_pie|cookie|golden_apple|golden_carrot|cooked_\w+|\w+_stew|\w+_soup)$/
const WORTH = /(?:_ingot|_nugget|_ore|^raw_|^diamond|^emerald|^lapis|^redstone|^coal$|^charcoal$|^quartz|netherite|^gold|^iron|^copper|^amethyst|_bucket$|^bucket$|^saddle$|^name_tag$|^enchanted_book$|^book$)/
// The parts of arrows, of a bow and of a fishing rod stay, as the pack room keeps flint and feathers (dragon-pack-room.js).
const PARTS = /^(?:flint|feather|string|stick)$/
// Swords and pickaxes are the hunt's and the tunnel's (a spare is the next one when the first breaks), and leather
// and armour are what the empty armour slots are filled from. Live 2026-12-10 12:59:35 and 13:00:44 JST the Bot,
// with no armour left, threw leather 2 and a stone sword twice to make room for the kit.
const KEPT = /(?:_sword|_pickaxe|_helmet|_chestplate|_leggings|_boots)$|^leather$/
const SCRAP = /^(?:rotten_flesh|pufferfish|tropical_fish|spider_eye|poisonous_potato|bone|leather|leather_\w+|rabbit_hide|armadillo_scute|\w+_seeds|\w+_wool|\w+_mushroom|gunpowder|dirt|coarse_dirt|netherrack|basalt|blackstone|gravel|sand|andesite|diorite|granite|tuff|cobbled_deepslate|leaf_litter|\w+_sapling|waterlily|lily_pad|ink_sac|glow_ink_sac|egg)$/

// The stacks that may go, least useful first: [{ slot, name, count }].
function spare (ctx, inventory, goalKey = null) {
  const stacks = stashableStacks(ctx, inventory, { goalKey }) ?? []
  // What the active supply asks for by its group's name (wool of any colour for a bed) stays too: the stash reads only
  // exact names and the food, planks and log groups.
  const asked = Object.keys(activeSupplyKeep(ctx))
  const extra = new Set(require('../stronghold/bow-reserve').extraBows(ctx, inventory?.items ?? []).map(item => item.slot))
  return stacks.filter(stack => stack.name !== 'minecraft:bow' || extra.has(stack.slot))
    .filter(stack => !FOOD.test(bare(stack.name)) && !WORTH.test(bare(stack.name)) && !PARTS.test(bare(stack.name)) && !KEPT.test(bare(stack.name)) && !asked.some(name => matches(name, stack) || name === 'wool' && /_wool$/.test(stack.name)))
    .sort((a, b) => Number(SCRAP.test(bare(b.name))) - Number(SCRAP.test(bare(a.name))) || a.count - b.count)
    .map(stack => ({ slot: stack.slot, name: stack.name, count: stack.count }))
}

async function makeRoom (ctx, { goalKey = null, dig = null, seal = null } = {}) {
  const shared = ctx.shared ?? {}, now = (ctx.now ?? Date.now)()
  if (ctx.memory?.stage !== 'nether' || ctx.runtime?.raw?.()?.dimension !== 'overworld' || typeof ctx.drop !== 'function') return null
  const inventory = shared.inventoryUncertain ? null : ctx.runtime.inventory?.()
  const used = occupied(inventory)
  if (used == null || used <= 36 - FREE) return null
  if (now < Number(shared.tripRoomAt ?? 0)) return null
  const origin = shared.playerHouse?.origin, feet = ctx.getFeet?.()
  // By the house the chests take it: the stash is asked now, not at 35 slots. A stash that just gave up its walk
  // (four minutes, then five of rest: dragon-pack-stash.js) is not asked again at once: asked on every pass it would
  // hold the kit behind a walk that does not arrive. While it rests the throw below makes the room here.
  const stashRests = now < Number(shared.dragonStashRetainedUntil ?? 0)
  if (!stashRests && origin && feet && Math.hypot(feet.x - origin.x - 8, feet.z - origin.z - 8) <= HOME_M) {
    if (used > 30 && shared.dragonStashPending !== true && spare(ctx, inventory, goalKey).length) shared.dragonStashPending = true
    return null
  }
  const want = used - (36 - FREE)
  const pick = current => spare(ctx, current, goalKey).slice(0, Math.max(0, (occupied(current) ?? 0) - (36 - FREE)))
  if (!pick(inventory).length) { shared.tripRoomAt = now + AGAIN_MS; return null }
  const thrown = await discardJunk({ drop: ctx.drop, walk: ctx.walk, why: () => ctx.hands?.why?.(), cells: ctx.cells, getFeet: ctx.getFeet, shared, now: ctx.now ?? Date.now, pick, dig, seal,
    getInventory: () => shared.inventoryUncertain ? null : ctx.runtime.inventory?.(),
    say: text => ctx.log?.(`プレイヤーモード: ${text.replace('チェストを使えないため、いらない物を', `ネザーへ持って行く道具の枠を空けるため（${used}/36 枠・${want} 枠あけます）、使わない物を`)}`) })
  if (!thrown) { shared.tripRoomAt = now + AGAIN_MS; return null }
  return { phase: 'waiting', reason: `ネザーへ持って行く道具の枠を空けるため、使わない物を ${thrown} 枠捨てました。` }
}

module.exports = { makeRoom, spare, FREE, HOME_M, AGAIN_MS }
