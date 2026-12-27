'use strict'

const { homeFurnaces } = require('./house-furnace-work')
const { queuedCapacity } = require('./house-furnace-visit')

function previous (ctx, p) {
  return ctx.memory?.early?.furnaceWork?.ovens?.find(o => o.at?.x === p.x && o.at?.y === p.y && o.at?.z === p.z)
}

function idleOven (ctx, p) {
  const prior = previous(ctx, p)
  if (prior?.intent || prior?.minimum?.count > 0 || prior?.observed?.slots?.[0]?.count > 0 || prior?.observed?.slots?.[2]?.count > 0) return false
  const b = ctx.getBlock(p.x, p.y, p.z)
  return b?.known === true && b.name === 'minecraft:furnace'
}

// A saved charge is only a reason to open this oven once. The live
// three-slot check belongs to house-smelt, as does the food receipt.
function queuedOven (ctx, { returning = false, amount = 8 } = {}) {
  if (!ctx.shared?.expeditionStarterOnly || !ctx.memory?.early?.furnaceWork?.ovens?.length) return null
  for (const at of homeFurnaces(ctx)) {
    const prior = previous(ctx, at), charge = prior?.observed?.slots?.[1]
    if (!(amount > 0 && queuedCapacity(charge) >= amount) ||
        prior.intent || prior.minimum?.count > 0 || prior.observed.slots[0]?.count || prior.observed.slots[2]?.count) continue
    if (!idleOven(ctx, at) && !(returning && ctx.getBlock(at.x, at.y, at.z)?.known !== true)) continue
    const id = [at.x, at.y, at.z].join()
    const key = [prior.seenRound, prior.observed.generation, charge.name, charge.stackId, charge.count].join('/')
    const tried = ctx.shared.ovenChargeChecks ??= {}
    if (tried[id] !== key) return { at, capacity: queuedCapacity(charge), mark: () => { tried[id] = key } }
  }
  return null
}

// For a small load already collected, use the same recorded fuel as
// the kitchen. A surface trip owns the whole step. In particular, the
// decision to climb must not also start a coal request at the old depth.
async function finishLoad (ctx, { input, output, amount, held }) {
  if (!ctx.minePorts?.house?.smelt || !ctx.shared?.playerHouse?.origin || ctx.mineSupplyWork ||
      !(amount > 0 && amount <= 8) || held(input) < amount || ctx.shared.inventoryUncertain ||
      ctx.runtime.raw()?.dimension !== 'overworld' || ctx.cancelled()) return null
  const queued = queuedOven(ctx, { returning: true })
  if (!queued) return null
  const trip = await require('../mining/mine-controller').beforeSurfaceSupply(ctx)
  if (trip || ctx.cancelled()) return trip ?? { done: false, reason: 'かまどへ戻る途中です。' }
  const goal = { stage: 'smelt', target: [queued.at.x, queued.at.y, queued.at.z].join(), code: 'QUEUED_FURNACE_UNREACHABLE' }
  if (ctx.goal?.spent?.(goal)) { queued.mark(); return null }
  if (!await require('../dragon-early-home').approachHome(ctx, queued.at, { open: true }) || ctx.cancelled()) {
    if (!ctx.cancelled()) ctx.goal?.fail?.(goal, { paceMs: 10000 })
    return { done: false, reason: '燃料を残した本拠点のかまどへ戻っています。' }
  }
  queued.mark()
  if (!idleOven(ctx, queued.at) || ctx.shared.inventoryUncertain || held(input) < amount) return null
  const before = held(output)
  ctx.activity?.('かまどの燃料を確認して、持ち帰った原石を精錬しています。')
  const made = await ctx.minePorts.house.smelt(queued.at, input, amount, null, 0, output, { queuedOnly: true })
  const after = held(output)
  if (!ctx.cancelled() && !ctx.shared.inventoryUncertain && made > 0 && after > before) {
    delete ctx.shared.dragonSmeltGather
    return { done: after >= before + amount, reason: `かまどの燃料で精錬したインゴットを${after - before}個受け取りました。` }
  }
  return { done: false, reason: 'かまどと持ち物の変化を確認し、必要な燃料を見直します。' }
}

module.exports = { idleOven, queuedOven, finishLoad }
