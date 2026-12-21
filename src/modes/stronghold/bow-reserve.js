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

module.exports = { uses, needsSpare, bestFirst }
