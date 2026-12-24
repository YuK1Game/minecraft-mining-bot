'use strict'

// The pickaxe held to dig one block in player mode (player-scaffold-ports.js `pick`, `mine`, `descend`;
// dragon-supply-gather.js `collect`): the working pickaxe of the lowest tier that mines the block, as the quarry
// chooses for building blocks (quarry-rules.js `selectTool`: 「Lowest sufficient tier first preserves better tools」).
// - A block a pickaxe is needed for: the tier of its rule (stone 1, iron ore 2, diamond ore 3, obsidian 4).
// - A block no tool is needed for (dirt, grass, gravel): plain rock's rule. The hand stays on the cheap pickaxe,
//   so a walk through dirt and stone does not swap tools block by block (a swap goes through the inventory screen).
//   The hands change the tool for such a block only away from a better one (`toolNeeded`; with no tool in the hand
//   the block costs nothing).
// - A block with no dig rule (unknown, protected): no answer; the caller keeps its old choice.
// A pickaxe with two uses left or fewer is not chosen (as `pick` always did).
// Live 2026-11-20 15:00-15:10 JST: the only pickaxe was iron; the walks to coal near the surface dug stone, dirt and
// grass with it (the received area: stone 484, dirt 437, grass 200) and it went from 177 uses to 53 in ten minutes,
// with 140 cobblestone and 3 sticks in the bag.
const { blockRule, selectTool, toolState } = require('../quarry/quarry-rules')

const ROCK = Object.freeze({ kind: 'dig', tool: 'pickaxe', needs: 'pickaxe', tier: 1, drops: [], maxDrop: 1 })
// User policy (2026-11-24): iron-or-below tools (wooden/golden/stone/copper/iron,
// tier <= 3) are disposable and used until they break at 0 durability so worn
// tools do not clog inventory. Diamond/netherite (tier >= 4) keep 2 uses.
const DISPOSABLE_MAX_TIER = 3
const PREMIUM_TIER = 4, PREMIUM_KEEP = 300
const PREMIUM = /^minecraft:(?:diamond|netherite)_pickaxe$/
// The end of a job may take the kept uses down to LAST_KEEP. A job that knows how many cells it still has to open
// says so on each of its steps (`finishWith`); while it says so, a diamond pickaxe that opens them all and still
// keeps LAST_KEEP digs rock. The hands choose the tool in many places (player-scaffold-ports.js), so the leave is
// held here and runs out LEAVE_MS after the job last named it.
// Live 2026-12-09 23:29:51 JST: the fortress tunnel stopped 32 m from its end (about 80 cells) with the ten stone
// pickaxes worn out and a diamond one at 273 uses, 「岩に使えるツルハシがなくなったため、地上へ戻って用意します」, and
// the Bot walked 600 m back to the gate.
const LAST_KEEP = 100, LEAVE_MS = 10000
let leave = null
function finishWith (cells, now = Date.now()) { leave = Number.isFinite(cells) && cells > 0 ? { cells: Math.ceil(cells), until: now + LEAVE_MS } : null }
const keptOf = (item, now = Date.now()) => leave && now < leave.until && item.durabilityRemaining - LAST_KEEP >= leave.cells ? LAST_KEEP : PREMIUM_KEEP
// A diamond or netherite pickaxe down to its kept uses (or of unreceived wear) for a block a lesser one mines.
const premiumSpent = item => PREMIUM.test(item?.name ?? '') && !(item.durabilityKnown === true && Number.isFinite(item.durabilityRemaining) && item.durabilityRemaining > keptOf(item))
// The diamond or netherite pickaxe that digs rock only by that leave (at or under PREMIUM_KEEP and not spent now).
const onLeave = items => (Array.isArray(items) ? items : []).find(item => PREMIUM.test(item?.name ?? '') && item.count > 0 && item.durabilityKnown === true && item.durabilityRemaining <= PREMIUM_KEEP && !premiumSpent(item)) ?? null
// The only pickaxe that digs rock is a diamond or netherite one: its uses go on rock until a stone one is made.
const premiumRock = items => { const now = digTool(items, null, null, { premium: true }); return !!now && now.tier >= PREMIUM_TIER }
const KEEP = { reserveMinUses: 2, disposableMaxTier: DISPOSABLE_MAX_TIER }
// A rock slab (the mine's corridor floor, lifted off an ore under it: mine-excavate.js `liftFloor`) has no dig rule
// of its own; it is rock to the pickaxe and drops nothing without one.
const ROCK_SLAB = /^(?:minecraft:)?(?:cobblestone|cobbled_deepslate|stone|smooth_stone|stone_brick|deepslate_brick|deepslate_tile|polished_deepslate)_slab$/
// Nether brick has no rule of its own either (quarry-rules.js answers UNKNOWN_BLOCK), and the mining check asks a
// pickaxe for it (actions/mining.js PICK). With no rule the hands left the sword where it was and every dig of the
// pit by the blazes' spawner was refused, fight or no fight (live 2026-12-10 05:07:37 and 05:14:11 JST,
// 「適切なツルハシの装備を確認できません: nether_brick」 at (1996, 66, 2116)); the long trip's pit asks the same rule
// (travel/pit-tool.js).
const ROCK_BRICK = /^(?:minecraft:)?(?:red_|cracked_|chiseled_)?nether_bricks?$/
// Packed and blue ice: a pickaxe breaks them fastest; nothing drops without silk touch.
const HARD_ICE = /^(?:minecraft:)?(?:packed|blue)_ice$/
const ruleOf = name => ROCK_SLAB.test(name ?? '') || ROCK_BRICK.test(name ?? '') || HARD_ICE.test(name ?? '') ? ROCK : blockRule(name)

// items: inventory rows with the received durability. name: the block's name, or nothing for plain rock.
// hand: the row in the hand, when known. A working pickaxe of the chosen tier that is already there stays: of two
// alike the one with more uses left is chosen, and without this they would change places every other block.
// → { slot, name, tier, remaining } or null (no working pickaxe mines it, or the block has no dig rule).
function digTool (items, name = null, hand = null, { premium = false } = {}) {
  let wanted = ROCK
  if (name) {
    const rule = ruleOf(name)
    if (rule?.kind !== 'dig') return null
    if (rule.needs === 'pickaxe') wanted = { ...rule, ore: false }
    else if (rule.needs) return null
  }
  // Rock and ore a lesser pickaxe mines leave a diamond or netherite one its last PREMIUM_KEEP uses, for the obsidian
  // and ore only it can take (live 2026-12-05 18:06-18:31 JST: with the stone pickaxe thrown and no wood underground,
  // 1,258 blocks of the way down to lava and the mine's branches were dug with the diamond one, 1,241 uses, until it
  // broke with obsidian 0/10).
  if (!premium && (wanted.tier ?? 0) < PREMIUM_TIER) items = (Array.isArray(items) ? items : []).filter(item => !premiumSpent(item))
  const chosen = selectTool(wanted, items, KEEP)
  if (!chosen.ok || chosen.kind !== 'pickaxe') return null
  const held = hand && hand.slot !== chosen.slot ? toolState((Array.isArray(items) ? items : []).find(item => item?.slot === hand.slot && item.name === hand.name && item.count === 1), KEEP) : null
  if (held?.usable && held.kind === 'pickaxe' && held.tier === chosen.tier) return { slot: held.item.slot, name: held.item.name, tier: held.tier, remaining: held.remaining }
  return { slot: chosen.slot, name: chosen.name, tier: chosen.tier, remaining: chosen.remaining }
}

// True for a block that only a pickaxe mines (rock, ore); false for one a bare hand digs as well (dirt, grass).
const toolNeeded = name => { const rule = ruleOf(name); return rule?.kind === 'dig' && rule.needs === 'pickaxe' }

// What a stone pickaxe is made of, for the expedition to make one for digging (dragon-supplies.js).
const STONE_TIER = 2
// When rock would be dug with a pickaxe better than stone, and the cobblestone for a stone one is carried:
// 'make' with the wood for its sticks carried as well, 'wood' with none (the caller fetches a log where that is a
// short walk). Otherwise false.
// Live 2026-11-20 17:50:41-17:56:30 JST (main fb6ec4c): the bag held 299 cobblestone and a crafting table, no stick,
// plank or log, and a stone pickaxe with two uses. The stairs down from y 66 to y 44 (123 blocks) and the shaft back
// up (24 levels) were dug with the iron pickaxe: 177 uses at 17:51:03, 28 at 17:56:06.
function diggerWanted (items, held) {
  const now = digTool(items, null, null, { premium: true })
  if (!now || now.tier <= STONE_TIER || held('cobblestone') < 3) return false
  // With a diamond pickaxe carried, the iron one is no longer kept for diamond ore: it is a disposable tool (user
  // 2026-11-24) and digs the rock. A stone one for the rock meant a climb from Y-45 to a table on the surface every few
  // minutes (live 2026-11-29 05:43, 05:51, 06:02 JST: 「岩を掘るための石のツルハシを作りました」, each after a climb).
  if (now.tier <= DISPOSABLE_MAX_TIER && (Array.isArray(items) ? items : []).some(item => /^minecraft:(?:diamond|netherite)_pickaxe$/.test(item?.name ?? '') && toolState(item, KEEP)?.usable)) return false
  return held('stick') >= 2 || held('planks') >= 2 || held('log') >= 1 ? 'make' : 'wood'
}

// Sticks the parts carried make for stone pickaxes: the sticks, two a plank, and the eight of one log (the other logs
// stay for what else they are carried for). `held(name)` counts what is carried. A stone pickaxe lasts minutes of
// corridor: the two carried at 04:36 JST (48 and 131 uses left) and the iron one (154) were all worn out by 04:51
// (live 2026-12-25, plan 3ca68b347d83f0d158a9 at Y48), so each one the carried wood makes is a climb out saved.
const stickParts = held => held('stick') + 2 * held('planks') + 8 * Math.min(1, held('log'))

// True when no pickaxe carried is one the hands take for this block (`name`; nothing for plain rock), and the answer
// is certain: the block is one only a pickaxe mines, and the wear of every pickaxe carried has been received.
// A diamond pickaxe down to its kept uses is carried, shown in the hand and counted as working by the kits, and the
// hands still refuse it for rock: the tunnel to the fortress turned 400 times in seven minutes on 「4 回掘れなかった
// ため、向きを変えます（理由不明）」 with nothing saying that the pickaxes were gone (live 2026-12-09 20:24-20:31 JST,
// (1960, 114, 1470): two stone pickaxes broken on the stairs up, the diamond one at its kept 300 uses).
function noPickFor (items, name = null) {
  if (!Array.isArray(items) || name && !toolNeeded(name)) return false
  if (items.some(item => /_pickaxe$/.test(item?.name ?? '') && item.count > 0 && !(item.durabilityKnown === true && Number.isFinite(item.durabilityRemaining)))) return false
  return !digTool(items, name)
}

function isSpentPickaxe (item) {
  const tool = toolState(item, KEEP)
  return tool?.kind === 'pickaxe' && tool.reason === 'DURABILITY_RESERVE'
}

module.exports = { digTool, toolNeeded, diggerWanted, stickParts, isSpentPickaxe, premiumSpent, premiumRock, noPickFor, finishWith, onLeave, DISPOSABLE_MAX_TIER, PREMIUM_KEEP, LAST_KEEP, LEAVE_MS }
