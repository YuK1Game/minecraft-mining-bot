'use strict'

const { inside } = require('./house-exit')
const { chestOf } = require('./house-spawn')
const { homeTarget } = require('../dragon-home-use')
const { pickWanted } = require('../nether/tunnel-pick-budget')
const { stash } = require('../valuables-bank')
const { LOG } = require('../wood-names')

const working = reason => ({ phase: 'working', reason })
const count = (items, name) => items.reduce((sum, row) => sum + (row.name === name ? row.count : 0), 0)
const clear = ctx => {
  const feet = ctx.getFeet?.(), origin = ctx.shared?.playerHouse?.origin
  const foes = ctx.runtime?.hostiles?.(), raw = ctx.runtime?.raw?.()
  return !ctx.cancelled() && !ctx.shared.inventoryUncertain && !ctx.runtime.combatOwns?.() &&
    raw?.dimension === 'overworld' && raw.health >= 16 && inside(origin, feet) &&
    Array.isArray(foes) && foes.every(a => a.position && a.positionKnown !== false && !inside(origin, a.position))
}

// The server refused the bed because a monster is nearby. Work only
// with the house, the contents of the bag, and a known expedition.
// Never ask acquisition to hunt, gather wood or leave the building.
async function nightExpedition (ctx, state, approach) {
  const n = ctx.memory?.nether
  if (!ctx.shared?.expeditionStarterOnly || ctx.memory?.stage !== 'nether' || !n?.fortressReturn ||
      !n.roundTrip || (!n.barterGoal && !n.pearlGoal) || n.returning || ctx.memory.recovery ||
      !clear(ctx) || state.workMisses >= 3) return null
  const inv = ctx.runtime.inventory?.()
  if (!inv?.known || inv.uncertain || !Array.isArray(inv.items)) return null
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

module.exports = { nightExpedition }
