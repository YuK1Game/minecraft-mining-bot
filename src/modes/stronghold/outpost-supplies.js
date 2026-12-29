'use strict'

// The trip can leave with half the target stack count and spend a part
// on the road. Scale the outpost share from fresh bag and chest contents.
// Weapons, tools, armour, water and the home reserve keep their full goals.
const { end, spare } = require('../dragon-supply-kit')
const combat = new Map(end), reserve = new Map(spare)
const KIT_KEEP = 3 / 8

function allocation (name) {
  if (!['food', 'arrow', 'cobblestone'].includes(name)) return null
  const active = combat.get(name), extra = reserve.get(name)
  const battle = Math.ceil(active / 2), minimum = Math.ceil(extra * KIT_KEEP)
  return { active, extra, battle, minimum, required: battle + minimum, refill: Math.ceil((active + extra) / 2) }
}

// A kit that passed an earlier top-up must still be divisible at the
// outpost. Do the longer supply trips while the home stock is near.
function tripStock (ctx, name) {
  if (!ctx.shared?.expeditionStarterOnly || ctx.memory?.stage !== 'stronghold' ||
      require('../keep-inventory').keepInventoryRule(ctx)) return null
  return allocation(name)
}

function split (ctx, position, name, total, recovering) {
  const s = ctx.memory?.stronghold, chest = s?.outpostChest
  if (!ctx.shared?.expeditionStarterOnly || !s?.departed || !s.kitReady || !s.spawnAt || !s.portal || !s.bed ||
      !['stronghold', 'end'].includes(ctx.memory.stage) || !chest || !position ||
      !['x', 'y', 'z'].every(k => Number.isInteger(position[k]) && position[k] === chest[k]) ||
      !Number.isSafeInteger(total) || total < 0 ||
      ctx.runtime.raw?.()?.dimension !== 'overworld' || require('../keep-inventory').keepInventoryRule(ctx)) return null
  const budget = allocation(name)
  if (!budget) return null
  const { active, extra, battle, minimum } = budget
  if (recovering) return { amount: Math.max(minimum, Math.min(extra, total)), keep: 0 }
  const share = Math.floor(total * extra / (active + extra))
  const amount = Math.max(minimum, Math.min(extra, share, total - battle))
  // Only the named outpost after departure may use the same three-eighths
  // floor as an already accepted kit. Keep the full reserve minimum intact.
  const floor = Math.ceil(active * KIT_KEEP)
  const keep = total >= minimum + floor ? floor : battle
  return { amount, keep: Math.max(keep, Math.min(active, total - amount)) }
}

function atStockedPortal (ctx) {
  const s = ctx.memory?.stronghold
  return !!s?.reserve && !!s.outpostChest && !!s.departed && !!s.kitReady &&
    !!ctx.shared?.expeditionStarterOnly && ctx.memory.stage === 'stronghold' &&
    !require('../keep-inventory').keepInventoryRule(ctx) && require('./trip-room').outpost(ctx)
}

module.exports = { tripStock, split, atStockedPortal, KIT_KEEP }
