'use strict'

const { count, countOrBetter, hasWorkingPick } = require('../dragon-supply-kit')
const { keepInventoryRule } = require('../keep-inventory')
const { onSurfaceTrip } = require('./trip-room')
const { occupied } = require('../mining/mine-carry')

// A full rod and one spare stay with the expedition. Re-evaluate whole
// stacks at the chest on every transfer, including after a slot swap.
function spareCatch (inventory) {
  if (occupied(inventory) == null) return null
  const rows = inventory.items.filter(i => Number.isInteger(i.slot) && i.slot >= 0 && i.slot < 36 && i.count > 0)
  const rods = rows.filter(i => i.name === 'minecraft:fishing_rod' && i.count === 1)
    .sort((a, b) => (b.durabilityRemaining ?? Infinity) - (a.durabilityRemaining ?? Infinity) || a.slot - b.slot)
  return [...rods.slice(2), ...rows.filter(i => i.name === 'minecraft:pufferfish')]
    .map(({ slot, name, count }) => ({ slot, name, count }))
}

async function storeSurplus (ctx, inventory) {
  const home = ctx.shared.playerHouse?.origin, feet = ctx.getFeet()
  const stash = ctx.minePorts?.storage
  const spare = spareCatch(inventory)
  if (!stash?.depositHome || !spare?.length || occupied(inventory) < 28 ||
      Math.hypot(feet.x - home.x - 8, feet.z - home.z - 8) > 40 || Math.abs(feet.y - home.y) > 12 ||
      ctx.shared.inventoryUncertain || ctx.cancelled() || ctx.runtime.combatOwns?.()) return null
  const key = { stage: 'refit', target: 'rods', code: 'HOME_STORAGE', state: { count: spare.length } }
  if (ctx.goal?.spent(key)) return null
  const out = await stash.depositHome({ select: spareCatch, drain: true })
  if (ctx.cancelled()) return { phase: 'waiting', reason: '要塞用の装備を再確認します。' }
  const left = !ctx.shared.inventoryUncertain && spareCatch(ctx.runtime.inventory())
  if (left && left.length < spare.length) {
    const reason = '予備の釣り竿やフグを本拠点のチェストに預け、' + (spare.length - left.length) + ' 枠空けました。'
    ctx.log?.('要塞遠征: ' + reason)
    return { phase: 'working', reason }
  }
  ctx.goal?.fail(key, { paceMs: 20000 })
  return { phase: 'working', reason: '本拠点で装備補充のための空きを作ります。' + (out?.code ?? '') }
}

// Equipment breaks even with keepInventory. Refit on a respawn near home,
// never call a traveller back from the field or ask for another set of eyes.
function needsRefit (ctx, record, inventory) {
  const s = record.stronghold, feet = ctx.getFeet(), home = ctx.shared.playerHouse?.origin
  const death = record.lastDeath
  if (!s?.kitReady || !s.triangulated || !s.destination || s.surface || !onSurfaceTrip(record, feet) ||
      !home || !feet || death?.stage !== 'stronghold' || !Number.isFinite(death.at) ||
      s.refitDeath === death.at || !keepInventoryRule(ctx) || ctx.runtime.raw()?.dimension !== 'overworld' ||
      inventory?.known !== true || inventory.uncertain || ctx.shared.inventoryUncertain) return false
  if (s.refitting === death.at) return true
  if (!(Math.hypot(feet.x - home.x - 8, feet.z - home.z - 8) <= 96)) return false
  const equipment = ctx.runtime.armor?.()
  if (!equipment?.known) return false
  const pieces = [...inventory.items, ...(equipment.worn ?? []).filter(i => i?.name).map(i => ({ ...i, count: 1 }))]
  return !hasWorkingPick(inventory.items, 'stone') ||
    ['helmet', 'chestplate', 'leggings', 'boots'].filter(part => !countOrBetter('iron_' + part, pieces)).length >= 2
}

async function refit (ctx, record, inventory) {
  if (ctx.cancelled() || !needsRefit(ctx, record, inventory)) return null
  const s = record.stronghold, death = record.lastDeath.at
  if (s.refitting !== death) ctx.log?.('要塞遠征: 再出発前に消耗した装備を本拠点で補充します。アイの観測記録は引き継ぎます。')
  s.refitting = death
  const stored = await storeSurplus(ctx, inventory)
  if (stored) return stored
  const items = inventory.items
  // With the parts in hand, make the pick before looking for furnace fuel or iron.
  const pick = !hasWorkingPick(items, 'iron') && count('iron_ingot', items) >= 3 && count('stick', items) >= 2
  const result = pick ? await ctx.supplies.acquire('iron_pickaxe', 1) : await ctx.supplies.prepare('end')
  if (!pick && result.done && !ctx.cancelled()) {
    s.refitDeath = death
    delete s.refitting
    return { phase: 'working', reason: '戦闘装備の補充を確認しました。記録した要塞へ再出発します。' }
  }
  return { phase: 'working', reason: result.reason, ...(result.result ? { result: result.result } : {}) }
}

module.exports = { needsRefit, refit, spareCatch }
