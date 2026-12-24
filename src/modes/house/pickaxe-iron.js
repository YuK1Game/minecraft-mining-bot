'use strict'

// The iron of the expedition's iron pickaxe is held back from the base (owner 2026-11-29: the base's upgrade, with its
// water wall and buckets, comes right after the iron pickaxe and before the diamonds).
// The upgrade gets its water first (waterguard-stages.js prepareUpgrade), and the bucket for it took the three iron
// mined for the pickaxe: raw_iron 1 and iron_ingot 2 at 06:32, the house's furnace smelted the raw iron, 「加工・受取後の
// 持ち物で、外壁を閉じ切る材料をもう一度確認しています」 at 06:33:36, 06:36:59 and 06:37:24, no iron at 06:38, and the goal
// went back to 「iron_pickaxe 0/1 ← iron_ingot 0/3 ← raw_iron 0/3」 (live 2026-12-25 JST, with iron found at about
// 2.5 an hour at the mine's Y48).
// Until a working pickaxe of iron or better is carried, three iron are kept from the base's crafts and smelts: the
// ingots first, then the raw iron that makes up the rest.
const { toolOf } = require('../../quarry/quarry-rules')

const PICKAXE_IRON = 3
const IRON_TIER = 3
const amount = (rows, name) => rows.filter(row => row?.name === `minecraft:${name}`).reduce((sum, row) => sum + (row.count ?? 0), 0)
// A pickaxe whose durability is not received yet is taken as working: it is carried and the expedition uses it.
const working = row => !(row.durabilityKnown === true && Number.isFinite(row.durabilityRemaining) && row.durabilityRemaining <= 0)

function pickaxeIron (inventory) {
  const rows = Array.isArray(inventory?.items) ? inventory.items.filter(row => row?.count > 0) : []
  if (rows.some(row => { const tool = toolOf(row); return tool?.kind === 'pickaxe' && tool.tier >= IRON_TIER && working(row) })) return {}
  const ingots = amount(rows, 'iron_ingot')
  return { iron_ingot: Math.min(PICKAXE_IRON, ingots), raw_iron: Math.max(0, PICKAXE_IRON - ingots) }
}

module.exports = { pickaxeIron, PICKAXE_IRON }
