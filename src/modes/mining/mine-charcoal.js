'use strict'

const { inHomeYard } = require('../station-yard')
const { inside } = require('../house/house-exit')
const { serviceHomeFurnaces } = require('../house/house-furnace-work')
const { held } = require('./mine-observed')
const { blocked, interrupted } = require('../return/return-result')

// A round trip from a deep mine takes longer than one furnace load.
// While already inside with wood for two ovens, make a second batch in
// parallel. Never fetch a log or leave the mine for this optional stock.
async function mineCharcoal (ctx, actions, batches) {
  const shared = ctx.shared, branch = ctx.memory?.early?.mine?.branch
  if (!shared?.expeditionStarterOnly || !branch?.plan?.id || !branch.refillTorches ||
      typeof actions.house?.visitFurnace !== 'function' || !ctx.saveMine || ctx.cancelled() ||
      !inside(shared.playerHouse?.origin, ctx.getFeet?.()) || !inHomeYard(ctx)) return null
  const inventory = actions.inventory()
  if (shared.inventoryUncertain || held(inventory, 'charcoal') == null) return null
  const now = (ctx.now ?? Date.now)()
  let order = shared.mineCharcoal
  if (order && (order.plan !== branch.plan.id || now - order.started > 180000)) {
    delete shared.mineCharcoal
    return null
  }
  if (!order) {
    if (held(inventory, 'coal') || held(inventory, 'charcoal') || batches < 3) return null
    let log = inventory.items.find(i => /^minecraft:(?!stripped_).+_log$/.test(i.name) && i.count >= 14)
    if (!log) return null
    let plank = inventory.items.find(i => /_planks$/.test(i.name) && i.count >= 8)
    if (!plank) {
      const name = log.name.replace(/_log$/, '_planks')
      const times = Math.ceil((8 - held(inventory, name)) / 4)
      if (times < 1 || log.count < 14 + times || !actions.house.craft) return null
      if (!await actions.house.craft(name, times, null, { fitMaterials: true })) return null
      if (ctx.cancelled()) return interrupted('MINE_INTERRUPTED')
      const fresh = actions.inventory()
      if (shared.inventoryUncertain || held(fresh, name) == null) return blocked('MINE_INVENTORY_UNKNOWN', { kind: 'inventory_update' })
      log = fresh.items.find(i => i.name === log.name && i.count >= 14)
      plank = fresh.items.find(i => i.name === name && i.count >= 8)
      if (!log || !plank) return null
    }
    // Burn six planks in the first oven and only the remainder in the second.
    const target = Math.min(16, log.count - 3, 8 + Math.floor((plank.count - 6) * 1.5))
    order = shared.mineCharcoal = { plan: branch.plan.id, input: log.name, fuel: plank.name, target, started: now }
  }
  const say = n => `本拠点のかまどで坑道の松明用に木炭を焼いています（受取 ${n}/${order.target}）。`
  ctx.activity?.(say(held(inventory, 'charcoal')))
  const result = await serviceHomeFurnaces(ctx, { input: order.input, output: 'minecraft:charcoal',
    targetHeld: order.target, fuel: order.fuel, requireWholeInput: true }, { house: actions.house })
  if (ctx.cancelled()) return interrupted('MINE_INTERRUPTED')
  const bag = actions.inventory(), got = held(bag, 'charcoal')
  if (got == null) return blocked('MINE_INVENTORY_UNKNOWN', { kind: 'inventory_update' })
  if (got >= order.target || result.checked && (!result.cooking || result.needsFuel || result.missingInput > 0)) {
    delete shared.mineCharcoal
    return null
  }
  return blocked('MINE_CHARCOAL_COOKING', { kind: 'time', ms: 2500 }, { detail: result.checked ? say(got) : result.reason })
}

module.exports = { mineCharcoal }
