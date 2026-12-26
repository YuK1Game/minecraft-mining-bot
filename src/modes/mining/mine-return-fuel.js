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
  const target = fetchTarget(bag, need, ctx.shared.playerHouse?.origin, ctx.shared.playerChestMemory?.seen)
  return pickupOnReturn(ctx, branch, { resource: 'log', have: logs, target, order: batch.rawTarget,
    reason: '帰路の収納室で鉄の精錬に使う原木を確認します。', label: '原木' })
}

async function pickupOnReturn (ctx, branch, { resource, have, target, order = target, reason, label }) {
  const before = scope(ctx)
  const feet = ctx.getFeet()
  if (!feet || !live(ctx, before) || !(target > have)) return null
  const room = storedLayer(ctx, branch, resource, id => branch.shaft?.landings?.[id] && branch.lobbyReady?.[id] &&
    branch.plan.layers.find(l => l.id === id)?.y >= feet.y - 1)
  if (!room) return null
  const key = JSON.stringify([before, branch.plan.id, room.layer, order, depositRevision(branch.storage, room.layer)])
  const visits = ctx.shared.mineReturnVisits ??= {}
  const last = visits[resource]
  if (last?.key === key && last.tries >= 3) return null
  const visit = visits[resource] = { key, tries: last?.key === key ? last.tries + 1 : 1 }
  const targetHeld = Math.min(have + room.stored, target)
  ctx.activity?.(reason)
  const reached = await reachStorage(ctx, branch, room.layer)
  if (!live(ctx, before)) return null
  if (!received(reached)) return { phase: 'working', reason: reached.detail || reason, result: reached }
  const out = await ctx.minePorts.storage.withdraw(branch.plan, { layer: room.layer, resource, targetHeld })
  if (!live(ctx, before)) return null
  if (received(out)) visit.tries = 3
  const gained = count(resource, inventory(ctx).items) - have
  return { phase: 'working', reason: gained > 0 ? `帰路の収納室で${label}を${gained}個回収しました。` : reason, result: out }
}

// On the first return after replacing lost equipment, the previous
// 54-slot home read can suggest how much iron to bring upstairs. The
// reserve is still inspected afresh and stocked by its ordinary owner.
async function returnReserve (ctx) {
  const early = ctx.memory?.early, branch = early?.mine?.branch, home = early?.reserveAt
  if (!ctx.shared?.expeditionStarterOnly || ctx.memory?.stage !== 'early' || ctx.memory.goal?.key !== 'early.home_reserve' ||
      !home || early.reserveReady || early.reserveIron || branch?.request?.resource !== 'diamond' ||
      branch.segmentTask || branch.vein || branch.pendingAction || branch.retiring || branch.capacityDestination ||
      !ctx.minePorts?.storage?.withdraw || !insideMine(ctx, branch) || ctx.memory.recovery || ctx.memory.lootRecovery) return null
  const before = scope(ctx)
  if (!live(ctx, before)) return null
  const bag = inventory(ctx).items, armor = ctx.runtime.armor?.()
  if (!armor?.known || bag.filter(i => i.count > 0).length > 32) return null
  const worn = [...(armor.worn ?? []), armor.offhand].filter(i => i?.name).map(i => ({ ...i, count: 1 }))
  const slots = ctx.shared.playerChestMemory?.seen?.get([home.x, home.y, home.z].join(','))
  if (slots?.length !== 54 || !slots.every(s => s?.known === true)) return null
  const raw = count('raw_iron', bag)
  const need = require('../dragon-home-iron').homeIronTarget(slots, bag, worn) - count('iron_ingot', bag) - count('raw_iron', slots)
  if (need > raw) return pickupOnReturn(ctx, branch, { resource: 'raw_iron', have: raw, target: need,
    reason: '地上へ戻る途中の収納室で予備装備に使う鉄の原石を確認します。', label: '予備装備用の鉄の原石' })
  const gear = [...bag, ...slots, ...worn]
  if (early.outfitted || count('golden_boots', gear)) return null
  const gold = count('gold_ingot', gear) + Math.floor(count('gold_nugget', gear) / 9) + count('raw_gold', slots)
  return pickupOnReturn(ctx, branch, { resource: 'raw_gold', have: count('raw_gold', bag), target: 4 - gold,
    reason: '帰路の収納室で金のブーツに使う金の原石を確認します。', label: 'ブーツ用の金の原石' })
}

module.exports = { returnFuel, returnReserve }
