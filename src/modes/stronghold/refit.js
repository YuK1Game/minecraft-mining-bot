'use strict'

const { fieldTarget } = require('./stronghold-seed')

const { count, countOrBetter, hasWorkingPick } = require('../dragon-supply-kit')
const { keepInventoryRule } = require('../keep-inventory')
const { onSurfaceTrip } = require('./trip-room')
const { occupied } = require('../mining/mine-carry')
const { stashableStacks } = require('../dragon-pack-stash')
const BYPRODUCT = /^minecraft:(?:granite|diorite|andesite|raw_copper|lapis_lazuli|spider_eye|rotten_flesh|wooden_sword|cobblestone_slab|ladder|[a-z_]+_(?:wool|sapling)|name_tag|enchanted_book|leather_(?:helmet|chestplate|leggings|boots))$/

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

function surplus (ctx, inventory) {
  const gear = spareCatch(inventory)
  if (!gear) return null
  // Take fishing loot and replaced armour home, not into the End.
  // Always retain the largest dirt stack for terrain work.
  const dirt = inventory.items.filter(item => item.name === 'minecraft:dirt' && item.count > 0)
    .sort((a, b) => b.count - a.count || a.slot - b.slot)[0]
  const extra = (stashableStacks(ctx, inventory) ?? []).filter(item => BYPRODUCT.test(item.name) ||
    (item.name === 'minecraft:dirt' && dirt && dirt.slot !== item.slot))
  return [...gear, ...extra, ...require('./bow-reserve').extraBows(ctx, inventory.items)]
}

async function storeSurplus (ctx, inventory) {
  const home = ctx.shared.playerHouse?.origin, feet = ctx.getFeet()
  const stash = ctx.minePorts?.storage
  const slots = occupied(inventory)
  // Deliver small byproducts on a visit to the house. At 34 slots make
  // room even if this takes a trip from the fishing spot or gravel bed.
  const radius = slots >= 35 ? 64 : slots >= 34 ? 40 : 12
  if (!stash?.depositHome || slots < 28 ||
      Math.hypot(feet.x - home.x - 8, feet.z - home.z - 8) > radius || Math.abs(feet.y - home.y) > (slots >= 35 ? 48 : slots >= 34 ? 12 : 4) ||
      ctx.shared.inventoryUncertain || ctx.cancelled() || ctx.runtime.combatOwns?.()) return null
  const select = bag => surplus(ctx, bag)
  const spare = select(inventory)
  if (!spare?.length) return null
  const key = { stage: 'refit', target: 'surplus', code: 'HOME_STORAGE', state: { count: spare.length } }
  if (ctx.goal?.spent(key)) return null
  const out = await stash.depositHome({ select, drain: true })
  if (ctx.cancelled()) return { phase: 'waiting', reason: '要塞用の装備を再確認します。' }
  const left = !ctx.shared.inventoryUncertain && select(ctx.runtime.inventory())
  if (left && left.length < spare.length) {
    const reason = '要塞遠征で使わない物を本拠点のチェストに預け、' + (spare.length - left.length) + ' 枠空けました。'
    ctx.log?.('要塞遠征: ' + reason)
    return { phase: 'working', reason }
  }
  ctx.goal?.fail(key, { paceMs: 20000 })
  return { phase: 'working', reason: '本拠点で装備補充のための空きを作ります。' + (out?.code ?? '') }
}

// Use the first ingots on an empty slot before looking for more iron
// for an upgrade. A ready pickaxe craft still takes precedence.
function firstPiece (ctx, items) {
  const equipment = ctx.runtime.armor?.()
  if (!equipment?.known || !(ctx.runtime.raw()?.health > 12) || !(ctx.operations.food?.snapshot?.()?.hunger >= 18)) return null
  const available = count('iron_ingot', items)
  const carried = [...items, ...(equipment.worn ?? [])]
  for (const [part, cost] of [['chestplate', 8], ['leggings', 7], ['helmet', 5], ['boots', 4]]) {
    if (available >= cost && !carried.some(i => i?.name?.endsWith('_' + part) && i.count !== 0)) return 'iron_' + part
  }
  return null
}

// Equipment breaks even with keepInventory. Refit on a respawn near home,
// never call a traveller back from the field or ask for another set of eyes.
function needsRefit (ctx, record, inventory) {
  const s = record.stronghold, feet = ctx.getFeet(), home = ctx.shared.playerHouse?.origin
  const death = record.lastDeath
  if (!s?.kitReady || !fieldTarget(s) || !onSurfaceTrip(record, feet) ||
      !home || !feet || death?.stage !== 'stronghold' || !Number.isFinite(death.at) ||
      s.refitDeath === death.at || !keepInventoryRule(ctx) || ctx.runtime.raw()?.dimension !== 'overworld' ||
      inventory?.known !== true || inventory.uncertain || ctx.shared.inventoryUncertain) return false
  // A death while fetching charcoal can respawn the Bot well outside
  // the home radius. Keep the existing job until the kit has been read.
  if (Number.isFinite(s.refitting) && s.refitting <= death.at) return true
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
  if (s.refitting !== death) ctx.log?.('要塞遠征: 再出発前に消耗した装備を本拠点で補充します。要塞の調査地点を引き継ぎます。')
  s.refitting = death
  const stored = await storeSurplus(ctx, inventory)
  if (stored) return stored
  const items = inventory.items
  // With the parts in hand, make the pick before looking for furnace fuel or iron.
  const pick = !hasWorkingPick(items, 'iron') && count('iron_ingot', items) >= 3 && count('stick', items) >= 2
  const tool = pick ? 'iron_pickaxe' : firstPiece(ctx, items)
  const result = tool ? await ctx.supplies.acquire(tool, 1) : await ctx.supplies.prepare('end')
  if (!tool && result.done && !ctx.cancelled()) {
    s.refitDeath = death
    delete s.refitting
    return { phase: 'working', reason: '戦闘装備の補充を確認しました。記録した要塞へ再出発します。' }
  }
  return { phase: 'working', reason: result.reason, ...(result.result ? { result: result.result } : {}) }
}

module.exports = { needsRefit, refit, spareCatch, surplus }
