'use strict'

const { count, nether } = require('../dragon-supply-kit')
const { NETHER_FOOD_ENTER } = require('./nether-food')
const half = name => Math.ceil(nether.find(([item]) => item === name)[1] / 2)

function defended (armor) {
  if (!armor?.known || armor.offhand?.name !== 'minecraft:shield') return false
  const worn = new Set(armor.worn?.map(i => i?.name))
  return worn.has('minecraft:golden_boots') && ['helmet', 'chestplate', 'leggings'].every(part =>
    ['iron', 'diamond', 'netherite'].some(material => worn.has('minecraft:' + material + '_' + part)))
}

// A long obsidian trip can outlast the original kit decision. The first
// crossing secures the landing and returns immediately. Do not start
// another spider hunt for this crossing or commit the next expedition.
function probeKit (ctx) {
  const n = ctx.memory?.nether, gate = n?.homeGate
  if (!gate || n.gate || n.roundTrip || n.returning || n.unsafeExit ||
      ctx.memory.stage !== 'nether' || !ctx.shared?.expeditionStarterOnly ||
      !ctx.memory.early?.outfitted || !ctx.memory.early.reserveReady || ctx.shared.inventoryUncertain) return null
  const raw = ctx.runtime.raw(), portal = ctx.getBlock?.(gate.x, gate.y, gate.z)
  if (raw?.dimension !== 'overworld' || !(raw.health >= 18) ||
      !portal?.known || !/^minecraft:(?:nether_)?portal$/.test(portal.name)) return null
  const inv = ctx.runtime.inventory(), armor = ctx.runtime.armor?.()
  if (!inv?.known || inv.uncertain || !defended(armor)) return null
  const items = inv.items ?? []
  if (count('cobblestone', items) < half('cobblestone') || !count('flint_and_steel', items)) return null
  return { ready: count('food', items) >= NETHER_FOOD_ENTER, meals: half('food') }
}

module.exports = { probeKit, defended }
