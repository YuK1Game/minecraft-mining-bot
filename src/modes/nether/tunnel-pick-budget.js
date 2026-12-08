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
const { TUNNEL_Y } = require('./fortress-tunnel')

const KEEP = 10 // a diamond or netherite pickaxe keeps a few uses back (durability reserve)
const MARGIN = 32
const MAX_STONE = 6 // stone pickaxes carried at once; the rest of the tunnel is the next trip's
const FORTRESS_Y = 75 // the corridor's floor when the fortress has not been seen yet
const STONE_TIER = toolOf('stone_pickaxe').tier

const cellOf = text => { const [x, y, z] = String(text).split(',').map(Number); return [x, y, z].every(Number.isFinite) ? { x, y, z } : null }

// Cells the tunnel still has to open: two a metre along the way, one more a metre down to TUNNEL_Y and back up.
function cellsLeft (nether) {
  if (!nether || nether.fortress) return 0
  const plan = nether.fortressTunnel
  const goal = plan?.goal ?? nether.fortressGuess
  if (!goal || plan?.done && !plan.walled) return 0
  const flat = p => Math.abs(goal.x - p.x) + Math.abs(goal.z - p.z)
  const dug = (plan?.dug ?? []).map(cellOf).filter(Boolean).sort((a, b) => flat(a) - flat(b))
  const from = dug[0] ?? nether.gate
  if (!from || ![from.x, from.y, from.z].every(Number.isFinite)) return 0
  const down = Math.max(0, from.y - TUNNEL_Y), up = Math.max(0, (goal.y ?? FORTRESS_Y) - TUNNEL_Y)
  return Math.max(0, 2 * flat(from) + down + up)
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

// What the chests remembered by player-chest-index.js hold of `name`, all of them.
function banked (shared, name) {
  const full = 'minecraft:' + name
  let total = 0
  for (const [, slots] of shared?.playerChestMemory?.seen ?? []) {
    if (!Array.isArray(slots)) continue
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
  if (named('diamond_pickaxe') + named('netherite_pickaxe') === 0 && diamonds >= 3) return ['diamond_pickaxe', 1]
  const stone = named('stone_pickaxe')
  if (stone < MAX_STONE) return ['stone_pickaxe', stone + 1]
  return null
}

module.exports = { cellsLeft, carriedUses, usesOf, banked, pickWanted, MAX_STONE, MARGIN }
