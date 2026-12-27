'use strict'

const { inside } = require('./house-exit')
const { chestOf } = require('./house-spawn')
const { homeTarget } = require('../dragon-home-use')
const { pickWanted } = require('../nether/tunnel-pick-budget')
const { stash } = require('../valuables-bank')
const { LOG } = require('../wood-names')
const { idleOven } = require('./idle-oven')
const { homeFurnaces } = require('./house-furnace-work')

const working = reason => ({ phase: 'working', reason })
const count = (items, name) => items.reduce((sum, row) => sum + (row.name === name ? row.count : 0), 0)
const clear = ctx => {
  const feet = ctx.getFeet?.(), origin = ctx.shared?.playerHouse?.origin
  const foes = ctx.runtime?.hostiles?.(), raw = ctx.runtime?.raw?.()
  return !ctx.cancelled() && !ctx.shared.inventoryUncertain && !ctx.runtime.combatOwns?.() &&
    raw?.dimension === 'overworld' && raw.health >= 16 && inside(origin, feet) &&
    Array.isArray(foes) && foes.every(a => a.position && a.positionKnown !== false && !inside(origin, a.position))
}

// Inventory-only torch recipe or a small batch in a free home oven.
// Keep the portable table. Neither operation can start a supply walk.
async function refitLights (ctx, state, approach, items) {
  const house = ctx.minePorts?.house, request = ctx.memory.early?.mine?.branch?.request
  if (!ctx.memory.recovery?.rearm || ctx.memory.lootRecovery?.dimension === 'overworld' || request?.requester !== 'nether' ||
      !['raw_iron', 'raw_gold'].includes(request.resource) || !house?.craft || items.length > 32 ||
      count(items, 'minecraft:torch') >= 4 || !count(items, 'minecraft:stick')) return null
  const read = () => {
    const inv = ctx.runtime.inventory?.()
    return clear(ctx) && inv?.known && !inv.uncertain && Array.isArray(inv.items) ? inv.items : null
  }
  const coal = Math.max(count(items, 'minecraft:coal'), count(items, 'minecraft:charcoal'))
  const before = count(items, coal ? 'minecraft:torch' : 'minecraft:charcoal')
  let amount
  if (coal) {
    amount = Math.min(coal, count(items, 'minecraft:stick'), 4)
    await house.craft('minecraft:torch', amount, null, { fitMaterials: true })
  } else {
    if (!house.smelt || !count(items, 'minecraft:crafting_table') || ctx.shared.mineCharcoal) return null
    const log = items.find(i => i.count > 0 && LOG.test(i.name) && /_log$/.test(i.name))
    const fuel = items.find(i => i.count > 0 && /_planks$/.test(i.name))
    if (!log || !fuel) return null
    const oven = homeFurnaces(ctx).find(p => idleOven(ctx, p))
    if (!oven || !await approach(ctx, oven, { open: true })) return null
    const latest = read()
    if (!latest || !idleOven(ctx, oven)) return null
    amount = Math.min(3, count(latest, log.name), Math.floor(1.5 * count(latest, fuel.name)))
    if (amount < 1) return null
    ctx.activity?.('本拠点のかまどで坑道の松明に使う木炭を焼きます。')
    await house.smelt(oven, log.name, amount, fuel.name, Math.ceil(amount * 2 / 3), 'minecraft:charcoal')
  }
  const after = read()
  const gain = after ? Math.min(amount * (coal ? 4 : 1), count(after, coal ? 'minecraft:torch' : 'minecraft:charcoal') - before) : 0
  state.workMisses = gain > 0 ? 0 : (state.workMisses ?? 0) + 1
  if (gain <= 0) return null
  return working(coal ? `坑道用の松明を${gain}本作り、持ち物で確認しました。` : `坑道用の木炭を${gain}個、かまどから受け取りました。`)
}

// The server refused the bed because a monster is nearby. Work only
// with the house, the contents of the bag, and a known expedition.
// Never ask acquisition to hunt, gather wood or leave the building.
async function nightExpedition (ctx, state, approach) {
  const n = ctx.memory?.nether
  if (!ctx.shared?.expeditionStarterOnly || ctx.memory?.stage !== 'nether' || !n?.roundTrip ||
      !clear(ctx) || state.workMisses >= 3) return null
  const inv = ctx.runtime.inventory?.()
  if (!inv?.known || inv.uncertain || !Array.isArray(inv.items)) return null
  if (ctx.memory.recovery) return refitLights(ctx, state, approach, inv.items)
  if (!n.fortressReturn || (!n.barterGoal && !n.pearlGoal) || n.returning) return null
  const origin = ctx.shared.playerHouse.origin
  if (n.barterGoal) {
    const next = require('../dragon-nether').switchToHunt(ctx, n)
    if (next) return working(next.reason)
  }
  const cargo = rows => rows.filter(i => /^minecraft:(?:ender_eye|ender_pearl|blaze_powder|blaze_rod)$/.test(i.name))
    .reduce((v, i) => v + i.count, 0)
  const stored = cargo(inv.items)
  if (stored && ctx.supplies?.store) {
    const at = ctx.shared.playerBase ?? chestOf(origin)
    const out = await stash(ctx, n, at, { pending: working, now: (ctx.now ?? Date.now)(), approach: async (_, p) => {
      const feet = ctx.getFeet(), b = ctx.getBlock(p.x, p.y, p.z)
      return clear(ctx) && inside(origin, p) && b?.known && b.name === 'minecraft:chest' &&
        Math.hypot(feet.x - p.x - 0.5, feet.y - p.y, feet.z - p.z - 0.5) < 4
    } })
    const after = ctx.runtime.inventory?.()
    state.workMisses = after?.known && !after.uncertain && cargo(after.items) < stored ? 0 : (state.workMisses ?? 0) + 1
    if (out) return out
  }
  const house = ctx.minePorts?.house, items = inv.items
  if (stored || !n.pearlGoal || !house?.craft || items.length > 31 || pickWanted(n, items)?.[0] !== 'stone_pickaxe' ||
      count(items, 'minecraft:cobblestone') < 3) return null
  let output = 'minecraft:stone_pickaxe', table = null
  if (count(items, 'minecraft:stick') < 2) {
    if (items.some(i => i.count >= 2 && /_planks$/.test(i.name))) output = 'minecraft:stick'
    else {
      const log = items.find(i => i.count > 0 && LOG.test(i.name) && /_log$/.test(i.name))
      if (!log) return null
      output = log.name.replace('minecraft:stripped_', 'minecraft:').replace(/_log$/, '_planks')
    }
  } else {
    const station = homeTarget(ctx, 'table')
    if (station.state !== 'standing' || !inside(origin, station.at)) return null
    table = station.at
    if (!await approach(ctx, table, { open: true }) || !clear(ctx)) {
      state.workMisses = (state.workMisses ?? 0) + 1
      return null
    }
  }
  const before = count(items, output)
  const reason = '近くに敵がいて眠れないため、家の中で遠征用の石のツルハシを準備します。'
  ctx.activity?.(reason)
  if (!clear(ctx)) return null
  const made = await house.craft(output, 1, table)
  const after = ctx.runtime.inventory?.()
  const confirmed = made && !ctx.cancelled() && after?.known && !after.uncertain && count(after.items, output) > before
  state.workMisses = confirmed ? 0 : (state.workMisses ?? 0) + 1
  return working(confirmed && table ? `遠征用の石のツルハシを${count(after.items, output)}本、持ち物で確認しました。` : reason)
}

// While already inside, keep the final kit, tools and reserve materials
// in the bag. Return surplus Nether blocks and obsolete gear in one visit.
async function duskStash (ctx, walk) {
  if (!walk || walk.stashTried || !ctx.shared?.expeditionStarterOnly || !ctx.minePorts?.storage?.depositHome ||
      ctx.memory?.recovery || ctx.memory?.lootRecovery || ctx.shared.playerTree || !clear(ctx)) return null
  const { stashableStacks } = require('../dragon-pack-stash')
  const { occupied } = require('../mining/mine-carry')
  const select = inv => (stashableStacks(ctx, inv) ?? []).filter(row =>
    /^minecraft:(?:(?:warped|crimson)_(?:nylium|wart_block|fungus|roots)|nether_wart_block|netherrack|stone_sword|iron_chestplate|tuff|rotten_flesh)$/.test(row.name))
  const bag = ctx.runtime.inventory?.(), before = occupied(bag)
  if (!(before >= 28) || select(bag).length < 2) return null
  walk.stashTried = true
  ctx.activity?.('就寝前に遠征で余ったブロックと装備を本拠点のチェストに預けています。')
  const out = await ctx.minePorts.storage.depositHome({ select, drain: true, freeSlots: 10 })
  if (!clear(ctx)) return null
  const after = occupied(ctx.runtime.inventory?.())
  if (after == null || after >= before || !(out?.serverConfirmed || out?.evidence?.serverConfirmed || out?.progress?.confirmedTransferred > 0)) return null
  return working(`就寝前に本拠点で収納し、持ち物の空きが${before - after}枠増えました。`)
}

module.exports = { nightExpedition, duskStash }
