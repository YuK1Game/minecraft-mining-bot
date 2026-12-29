'use strict'

// A nearly spent bow can break before all the carried arrows are used.
// Prefer an existing spare when back by the house. Never infer wear from
// Bedrock metadata or an item whose stack has already been replaced.
function uses (item, raw, runtime) {
  if (item?.name !== 'minecraft:bow' || item.count !== 1 || item.known === false ||
      !Number.isSafeInteger(item.stackId) || item.stackId <= 0 || raw?.has_stack_id !== true ||
      raw.stack_id !== item.stackId || raw.count !== 1 || !Number.isInteger(raw.network_id)) return null
  if (item.networkId != null ? item.networkId !== raw.network_id : runtime.dragonItems?.name?.(raw.network_id) !== item.name) return null
  const version = runtime.raw()?.version
  if (!version) return null
  const maximum = require('minecraft-data')('bedrock_' + version)?.itemsByName?.bow?.maxDurability
  if (!Number.isSafeInteger(maximum) || maximum <= 0) return null
  const extra = raw.extra, tag = extra?.nbt?.nbt ?? extra?.nbt
  if ([false, 'false', 0].includes(extra?.has_nbt) && tag == null) return maximum
  if (![true, 'true', 65535].includes(extra?.has_nbt) || tag?.type !== 'compound') return null
  const damage = tag.value?.Damage
  return ['int', 'short'].includes(damage?.type) && Number.isInteger(damage.value) &&
    damage.value >= 0 && damage.value <= maximum ? maximum - damage.value : null
}

function needsSpare (ctx, items) {
  const bows = items.filter(item => item?.name === 'minecraft:bow' && item.count > 0)
  if (bows.length !== 1 || items.filter(i => i?.count > 0).length >= 34 || ctx.shared.inventoryUncertain) return false
  const bow = bows[0]
  const left = uses(bow, ctx.runtime.dragonItems?.rawItem?.(bow.slot), ctx.runtime)
  return left != null && left < 64
}

function bestFirst (ctx, stacks) {
  if (!ctx.operations.chest?.rawItem) return stacks
  return stacks.filter(i => i.name === 'minecraft:bow' && i.known === true).map(item => ({
    item, remaining: uses(item, ctx.operations.chest.rawItem(item.slot), ctx.runtime)
  })).filter(entry => entry.remaining >= 32).sort((a, b) => b.remaining - a.remaining).map(entry => entry.item)
}

// Re-evaluate after every transfer. Keep a spare as well as enough total
// durability for the complete End quota; unverified bows stay in the bag.
function extraBows (ctx, rows) {
  const bows = rows.filter(item => item?.name === 'minecraft:bow' && item.count === 1 && Number.isInteger(item.slot) && item.slot >= 0 && item.slot < 36)
  if (bows.length < 3 || ctx.shared?.inventoryUncertain || !ctx.runtime?.dragonItems?.rawItem) return []
  const sorted = bows.map(item => ({ item, remaining: uses(item, ctx.runtime.dragonItems.rawItem(item.slot), ctx.runtime) }))
    .filter(entry => entry.remaining != null).sort((a, b) => b.remaining - a.remaining || a.item.slot - b.item.slot)
  let keep = 0, shots = 0
  const quota = require('../dragon-supply-kit').end.find(([name]) => name === 'arrow')[1]
  for (const { remaining } of sorted) {
    if (keep >= 2 && shots >= quota && sorted[1].remaining > 1) break
    shots += Math.max(0, remaining - 1)
    keep++
  }
  return sorted.slice(keep).map(({ item: { slot, name, count } }) => ({ slot, name, count }))
}

// A replacement collected on the way can be almost broken. Keep the
// stronger received weapon for the first fight, independent of slot order.
function reserveFirst (ctx, items) {
  const bows = items.filter(i => i.name === 'minecraft:bow' && i.count === 1)
  if (bows.length < 2 || !ctx.runtime?.dragonItems?.rawItem) return items
  const known = bows.map(item => ({ item, left: uses(item, ctx.runtime.dragonItems.rawItem(item.slot), ctx.runtime) }))
  if (known.some(b => b.left == null)) return items
  return known.sort((a, b) => a.left - b.left).map(b => b.item)
}

module.exports = { uses, needsSpare, bestFirst, extraBows, reserveFirst }
