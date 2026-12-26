'use strict'

const { count } = require('../dragon-supply-kit')
const { fetchTarget } = require('../wood-reserve')
const { inventory, scope, live, received } = require('./mine-common')
const { storedLayer } = require('./mine-fetch')
const { reachStorage } = require('./mine-stock')
const { insideMine } = require('./mine-location')
const { depositRevision } = require('./mine-deposits')

// While returning with iron, a known log supply on the way up can
// cover the charcoal burn. The trip never exits the mine at night.
async function returnFuel (ctx) {
  const early = ctx.memory?.early, batch = early?.reserveIron, branch = early?.mine?.branch
  const request = branch?.request
  if (ctx.memory?.stage !== 'early' || !batch?.rawTarget || request?.requester !== 'home_reserve' ||
      request.resource !== 'raw_iron' || branch.vein || branch.segmentTask || branch.pendingAction || branch.retiring ||
      !ctx.minePorts?.storage?.withdraw || !ctx.shared || !insideMine(ctx, branch)) return null
  const before = scope(ctx)
  if (!live(ctx, before)) return null
  const bag = inventory(ctx).items, have = name => count(name, bag)
  if (have('raw_iron') < batch.rawTarget || bag.filter(i => i.count > 0).length >= 35) return null
  const fuel = Math.ceil((batch.target - have('iron_ingot')) / 8) - have('coal') - have('charcoal')
  const logs = have('log'), need = fuel + Math.ceil(Math.max(0, Math.ceil(fuel * 2 / 3) - have('planks')) / 4)
  if (!(fuel > 0 && need > logs)) return null
  const feet = ctx.getFeet()
  const room = storedLayer(ctx, branch, 'log', id => branch.shaft.landings?.[id] && branch.lobbyReady?.[id] &&
    branch.plan.layers.find(l => l.id === id)?.y >= feet.y - 1)
  if (!room) return null
  const key = JSON.stringify([before, branch.plan.id, room.layer, batch.rawTarget, depositRevision(branch.storage, room.layer)])
  const last = ctx.shared.mineReturnFuel
  if (last?.key === key && last.tries >= 3) return null
  const visit = ctx.shared.mineReturnFuel = { key, tries: last?.key === key ? last.tries + 1 : 1 }
  const targetHeld = Math.min(logs + room.stored, fetchTarget(bag, need, ctx.shared.playerHouse?.origin, ctx.shared.playerChestMemory?.seen))
  const reason = '帰路の収納室で鉄の精錬に使う原木を確認します。'
  ctx.activity?.(reason)
  const reached = await reachStorage(ctx, branch, room.layer)
  if (!live(ctx, before)) return null
  if (!received(reached)) return { phase: 'working', reason: reached.detail || reason, result: reached }
  const out = await ctx.minePorts.storage.withdraw(branch.plan, { layer: room.layer, resource: 'log', targetHeld })
  if (!live(ctx, before)) return null
  if (received(out)) visit.tries = 3
  const gained = count('log', inventory(ctx).items) - logs
  return { phase: 'working', reason: gained > 0 ? `帰路のチェストから原木を${gained}個回収しました。` : reason, result: out }
}

module.exports = { returnFuel }
