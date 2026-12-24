'use strict'

// The iron of the expedition's diamond kit is held back from the base until the kit is made: the iron pickaxe, and under
// the diamond-first order (mode-runtime.js `shared.playerDiamondFirst`) the shield and the iron armour too. The base's
// upgrade is the objective only once those are in hand (dragon-early.js: base_finish after `ironInHand && armoured`;
// owner 2026-11-29: the upgrade comes after the iron pickaxe; 2026-11-30: 「鉄の防具一式を先に」), but its material step
// runs on every visit home and takes what is carried.
// It gets its water first (waterguard-stages.js prepareUpgrade), and the bucket for it took the three iron mined for the
// pickaxe: raw_iron 1 and iron_ingot 2 at 06:32, the house's furnace smelted the raw iron, 「加工・受取後の持ち物で、外壁を
// 閉じ切る材料をもう一度確認しています」 at 06:33:36, 06:36:59 and 06:37:24, a bucket and no iron at 06:38, and the goal
// went back to 「iron_pickaxe 0/1 ← iron_ingot 0/3 ← raw_iron 0/3」 (live 2026-12-25 JST, with iron found at about 2.5 an
// hour at the mine's Y48). Next in its list were the iron doors, six ingots, out of the shield's and the armour's.
// What the kit still lacks is held, as far as it is carried: the ingots first, then the raw iron.
const { toolOf } = require('../../quarry/quarry-rules')
const { ingredient } = require('../dragon-supply-recipes')

const ARMOUR = ['helmet', 'chestplate', 'leggings', 'boots']
const amount = (rows, name) => rows.filter(row => row?.name === `minecraft:${name}`).reduce((sum, row) => sum + (row.count ?? 0), 0)
// A piece whose durability is not received yet is taken as working: it is carried and the expedition uses it.
const working = row => !(Number.isFinite(row?.durabilityRemaining) && row.durabilityRemaining <= 0)
const iron = item => ingredient[item]?.iron_ingot ?? 0

// The iron the kit still needs, from the bag and what is worn.
function kitNeed (inventory, { worn = null, diamondFirst = false } = {}) {
  const rows = Array.isArray(inventory?.items) ? inventory.items.filter(row => row?.count > 0) : []
  const wearing = worn?.known === true ? [...(Array.isArray(worn.worn) ? worn.worn : []), ...(worn.offhand?.name ? [worn.offhand] : [])].filter(row => row?.name) : []
  const all = [...rows, ...wearing]
  let need = 0
  if (!rows.some(row => { const tool = toolOf(row); return tool?.kind === 'pickaxe' && tool.tier >= 3 && working(row) })) need += iron('iron_pickaxe')
  if (diamondFirst) {
    if (!all.some(row => row.name === 'minecraft:shield' && working(row))) need += iron('shield')
    for (const piece of ARMOUR) if (!all.some(row => new RegExp(`^minecraft:(?:iron|diamond|netherite)_${piece}$`).test(row.name) && working(row))) need += iron(`iron_${piece}`)
  }
  return need
}

// { iron_ingot, raw_iron } to hold back from the base, or {} once the kit is made.
function kitIron (inventory, options = {}) {
  const need = kitNeed(inventory, options)
  if (!need) return {}
  const rows = Array.isArray(inventory?.items) ? inventory.items.filter(row => row?.count > 0) : []
  const ingots = Math.min(need, amount(rows, 'iron_ingot'))
  return { iron_ingot: ingots, raw_iron: Math.min(need - ingots, amount(rows, 'raw_iron')) }
}

module.exports = { kitIron, kitNeed }
