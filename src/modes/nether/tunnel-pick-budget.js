'use strict'

// How much pickaxe the tunnel to the fortress still needs (nether/fortress-tunnel.js), and what to carry for it.
//
// The tunnel from the gate (1932, 73, 1456) to the seed fortress (1960, 2104) is about 650 m: some 1,400 cells to
// open. The nether kit asked only for one working pickaxe, so an iron one (250 uses) went in, broke after about 120
// m of tunnel, and the Bot walked back to the overworld for the next one (live 2026-12-08: the iron pickaxe broke at
// 12:56 JST by the gate; at the pace of one pickaxe a trip the tunnel takes six round trips through the gate).
// Before going in, the kit now carries pickaxe uses for the rest of the tunnel: a diamond pickaxe when three
// diamonds are carried or banked (1,561 uses, it is also the end kit's pickaxe), else a few stone pickaxes.
const { toolOf } = require('../../quarry/quarry-rules')
const { TUNNEL_Y, FORTRESS_Y, NEAR_M } = require('./fortress-tunnel')

// A diamond or netherite pickaxe gives the tunnel only the uses above the ones the hands keep for obsidian and ore
// (dig-tool.js PREMIUM_KEEP). Counted down to ten, a diamond one at 345 was 335 uses in the budget and 45 in the
// rock: the kit left with 「523 回分」 and the pickaxes were gone 9 m into the level tunnel (live 2026-12-09 20:03 and
// 20:24 JST).
const { PREMIUM_KEEP: KEEP } = require('../dig-tool')
const MARGIN = 32
// Stone pickaxes carried at once. Ten are the whole tunnel (1,310 uses for about 1,290 cells): with six and a worn
// diamond one the kit left 150 to 760 uses short, and each return through the gate for more is some fifty minutes
// (live 2026-12-09 20:03 JST: left with 523 uses for 1,286 cells). The netherrack dug fills the bag whatever is carried.
const MAX_STONE = 10
const STONE_TIER = toolOf('stone_pickaxe').tier

const cellOf = text => { const [x, y, z] = String(text).split(',').map(Number); return [x, y, z].every(Number.isFinite) ? { x, y, z } : null }

// Cells the tunnel still has to open: two a metre along the way, one more a metre up to TUNNEL_Y and down again to
// the fortress's height.
// The fortress seen does not end the count: the tunnel is dug on to its bricks (dragon-nether-route.js `survey`), down
// to their height. Counted as nothing left from the minute the bricks were seen, the kit of 2026-12-10 01:25 JST went
// in with one stone pickaxe for a tunnel 575 m from them.
// While pearls are the trip's goal the tunnel leads to the warped forest (warped-forest.js `huntSite`), and its cells
// are the ones counted. The plan on record may be another place's (the walk back made the gate its goal,
// tunnel-return.js): a plan that is done says nothing is left only of its own goal.
function cellsLeft (nether) {
  if (!nether) return 0
  const plan = nether.fortressTunnel
  const forest = nether.pearlGoal ? require('./warped-forest').huntSite(nether) : null
  const seen = !forest && nether.fortress && [nether.fortress.x, nether.fortress.y, nether.fortress.z].every(Number.isFinite) ? nether.fortress : null
  const goal = forest ?? seen ?? plan?.goal ?? nether.fortressGuess
  if (!goal) return 0
  // The plan's own goal, or one beside it (the seed's place of a fortress whose bricks were seen a few blocks off).
  const own = !plan?.goal || Math.hypot(plan.goal.x - goal.x, plan.goal.z - goal.z) <= NEAR_M
  if (plan?.done && !plan.walled && own) return 0
  const END_Y = seen ? seen.y : FORTRESS_Y
  const flat = p => Math.abs(goal.x - p.x) + Math.abs(goal.z - p.z)
  const dug = (plan?.dug ?? []).map(cellOf).filter(Boolean).sort((a, b) => flat(a) - flat(b))
  if (forest) return forestCells(nether, plan, goal, dug, flat)
  const from = dug[0] ?? nether.gate
  if (!from || ![from.x, from.y, from.z].every(Number.isFinite)) return 0
  // Within NEAR_M the tunnel is on its stairs down already: only the height still left to the fortress's counts. Counted
  // up to TUNNEL_Y and down again, the end at (1960, 68, 2072) was 164 cells for the 72 it has (live 2026-12-09 23:29 JST).
  if (flat(from) <= NEAR_M) return Math.max(0, 2 * flat(from) + Math.abs(from.y - END_Y))
  const up = Math.abs(TUNNEL_Y - from.y), down = Math.max(0, TUNNEL_Y - END_Y)
  return Math.max(0, 2 * flat(from) + up + down)
}

// For the forest: from the end of the dug way the Bot can walk from the gate (tunnel-trunk.js), not from the dug cell
// nearest the forest, and three cells a level for the stairs down. The first count was 41 cells for the forest
// (from an old stair's cells the trunk does not reach, one cell a level); the stairs from Y114 to Y77 took the one
// stone pickaxe that was made for it, and the Bot turned back 14 m short with no stick for another (live 2026-12-10
// 09:10 and 09:49:59 JST).
function forestCells (nether, plan, goal, dug, flat) {
  const gate = nether.gate
  if (!gate || !dug.length) return gate ? 2 * flat(gate) + 3 * Math.max(0, TUNNEL_Y - FORTRESS_Y) : 0
  const end = forestEnd(nether, plan, goal, dug)
  return Math.max(0, 2 * flat(end) + 3 * Math.max(0, end.y - FORTRESS_Y))
}

// Where the dug way from the gate toward the hunt's place ends (`dug`: the plan's cells as cells).
function forestEnd (nether, plan, goal, dug) {
  const gate = nether.gate
  const { trunkSearch } = require('./tunnel-trunk')
  const start = [...dug].sort((a, b) => Math.hypot(a.x - gate.x, a.z - gate.z) + Math.abs(a.y - gate.y) - Math.hypot(b.x - gate.x, b.z - gate.z) - Math.abs(b.y - gate.y))[0]
  const left = require('./fortress-tunnel').leftTo(nether, { x: goal.x, z: goal.z })
  const way = trunkSearch(new Set(plan.dug), start, left).path
  return way.length ? way[way.length - 1] : start
}

// Whether the dug way already leads down to the hunt's place: its end within `near` of it on the flat and DOWN_MIN
// or more under the trunk (the stairs down are dug, or most of them: on the live record of 2026-12-10 the way to the
// forest's edge ends at (1944, 93, 1810), six blocks from the place, and the rest to the ledge is open cells).
const DOWN_MIN = 16
function forestReached (nether, near = 16) {
  const plan = nether?.fortressTunnel
  const goal = nether?.pearlGoal ? require('./warped-forest').huntSite(nether) : null
  if (!goal || !nether.gate || !Array.isArray(plan?.dug)) return false
  const dug = plan.dug.map(cellOf).filter(Boolean)
  if (!dug.length) return false
  const end = forestEnd(nether, plan, goal, dug)
  return Math.hypot(end.x - goal.x, end.z - goal.z) <= near && end.y <= TUNNEL_Y - DOWN_MIN
}

function usesOf (item) {
  if (!(item?.count > 0)) return 0
  const tool = toolOf(item)
  if (tool?.kind !== 'pickaxe' || tool.tier < STONE_TIER) return 0
  const left = Number.isFinite(item.durabilityRemaining) ? item.durabilityRemaining : tool.maxDurability ?? 0
  const usable = /^(?:diamond|netherite)$/.test(tool.material) ? left - KEEP : left
  return Math.max(0, usable) * item.count
}

const carriedUses = items => (items ?? []).reduce((sum, item) => sum + usesOf(item), 0)

// What the chests remembered by player-chest-index.js hold of `name`, all of them; with `home`, the home's chests
// only (the ones the supplies take from at once, dragon-stored-items.js).
function banked (shared, name, { home = false } = {}) {
  const full = 'minecraft:' + name
  const origin = home ? shared?.playerHouse?.origin ?? null : null
  let total = 0
  // A large chest is remembered under both its halves with the same slots: counted once. Live 2026-12-11 00:13 JST
  // the gold for boots read 37 nuggets (6 carried, 15, and 8 twice) where 29 were, so the boots were no longer
  // waived and the kit set out to mine raw gold for the fourth ingot (gold_ingot 3/4 ← raw_gold ← iron_pickaxe).
  const counted = []
  for (const [key, slots] of shared?.playerChestMemory?.seen ?? []) {
    if (!Array.isArray(slots)) continue
    const [x, y, z] = String(key).split(',').map(Number)
    if (origin && !require('../dragon-stored-items').homeChest(origin, { x, y, z })) continue
    const sign = JSON.stringify(slots.map(slot => slot ? [slot.name, slot.count] : null))
    if (counted.some(c => c.y === y && Math.abs(c.x - x) + Math.abs(c.z - z) === 1 && c.sign === sign)) continue
    counted.push({ x, y, z, sign })
    for (const slot of slots) if (slot?.name === full && slot.count > 0) total += slot.count
  }
  return total
}

// [item, total wanted] to acquire before the nether, or null when the pickaxes carried cover the tunnel left (or
// nothing more can be carried for it).
function pickWanted (nether, items, { diamonds = 0 } = {}) {
  const left = cellsLeft(nether)
  if (left <= 0) return null
  const have = carriedUses(items)
  if (have >= left + MARGIN) return null
  const named = name => (items ?? []).filter(item => item?.name === 'minecraft:' + name && usesOf(item) > 0).reduce((n, item) => n + item.count, 0)
  // One more than is carried, worn out or not: asked for the number that still dig plus one, a pickaxe carried with no
  // use left for rock answers the request by itself.
  const carried = name => (items ?? []).filter(item => item?.name === 'minecraft:' + name && item.count > 0).reduce((n, item) => n + item.count, 0)
  if (named('diamond_pickaxe') + named('netherite_pickaxe') === 0 && diamonds >= 3) return ['diamond_pickaxe', carried('diamond_pickaxe') + 1]
  if (named('stone_pickaxe') < MAX_STONE) return ['stone_pickaxe', carried('stone_pickaxe') + 1]
  return null
}

// The least a trip through the gate carries: three stone pickaxes' worth of rock, or what the tunnel still needs when
// that is less. Below it the top-up is not given up and is made wherever the Bot is: a trip with less is a walk to
// the gate and back for a few metres of tunnel, and one log makes four pickaxes.
const TRIP_STONE = 3
function tripFloor (nether) {
  const left = cellsLeft(nether)
  return left > 0 ? Math.min(left + MARGIN, TRIP_STONE * ONE_STONE) : 0
}

// Where the pickaxes for the tunnel are topped up: at home, or anywhere once less than one fresh stone pickaxe is
// carried. The top-up is skipped for half an hour when it stalls (dragon-supplies.js), and when that skip ran out
// the Bot was four minutes into its walk to the gate with one pickaxe: it turned round for the next one, 130 m back
// to the house's chest (live 2026-12-09 16:09-16:13 JST, 「記録済みのゲートへ戻ります」 then 「stone_pickaxe 1/2」).
const HOME_M = 64
const ONE_STONE = 131

function topUpHere ({ feet = null, origin = null, uses = 0, floor = ONE_STONE } = {}) {
  if (!(uses >= Math.max(ONE_STONE, floor)) || !feet || !origin) return true
  return Math.hypot(feet.x - origin.x, feet.z - origin.z) <= HOME_M
}

// Stone pickaxes the bag keeps for the tunnel when its room is made (dragon-pack-stash.js): banked with the rest,
// five of the six just made went back into the house's chest and the kit asked for them again (live 2026-12-09
// 15:33 JST six carried, 15:37 「いま要らない物を本拠点のチェストへ預けて」, 15:38 「stone_pickaxe 1/2」).
const stoneKept = nether => cellsLeft(nether) > 0 ? MAX_STONE : 0

module.exports = { cellsLeft, forestReached, carriedUses, usesOf, banked, pickWanted, topUpHere, stoneKept, tripFloor, MAX_STONE, MARGIN, HOME_M, ONE_STONE, TRIP_STONE }
