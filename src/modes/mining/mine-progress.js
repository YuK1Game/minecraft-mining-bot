'use strict'

const { mineWorldScope, sameWorld } = require('./mine-state')
const { at, inventory, live } = require('./mine-common')
const { supplyNeeds, builtWork } = require('./mine-needs')
const { count } = require('../dragon-supply-kit')

// Work history is used only to keep the goal watcher informed. It is never a
// certificate of present terrain, light, footing, or resource ownership.
// One monotonic mark covers all bounded sites, so a long shaft cannot exhaust
// the goal ledger's sixteen distinct auxiliary-step keys.
// The shaft counts each block dug down and laddered (`dugDepth`, mine-shaft.js), not only the depth confirmed at its
// end: the shaft of 308,46 was dug from Y115 to Y98 and none of it counted, and the goal's decisions took that site
// for one whose entrance had never been begun (live 2026-12-25 01:03-01:13 JST).
function constructionCount (mine, world) {
  const counts = new Map()
  for (const site of [...(mine?.sites ?? []), mine?.branch]) {
    if (!site?.plan?.id || !sameWorld(site.plan.scope, world)) continue
    const { topY, bottomY } = site.plan.shaft ?? {}
    const reached = [site.shaft?.depth, site.shaft?.dugDepth].filter(y => Number.isSafeInteger(y) && y <= topY && y >= bottomY)
    let count = Number.isSafeInteger(topY) && Number.isSafeInteger(bottomY) && reached.length ? topY - Math.min(...reached) : 0
    for (const progress of Object.values(site.progress ?? {})) {
      const confirmed = progress?.confirmedSteps
      if (Number.isSafeInteger(confirmed) && confirmed >= 0 && Number.isSafeInteger(progress.cursor) && confirmed <= progress.cursor) count += confirmed
    }
    counts.set(site.plan.id, Math.max(counts.get(site.plan.id) ?? 0, count))
  }
  return [...counts.values()].reduce((sum, count) => sum + count, 0)
}

// Call before work to establish a baseline, then only after the received
// construction result has been saved. Revalidation, skipped segments, a new
// plan and walking back to a site cannot advance this mark.
function noteMineProgress (ctx) {
  if (!live(ctx)) return false
  const world = mineWorldScope(ctx.runtime.mineState?.() ?? ctx.runtime.raw())
  if (!world) return false
  return ctx.goal?.mark?.('mine:construction', -constructionCount(ctx.memory?.early?.mine, world), 1) ?? false
}

function noteMinePreparation (ctx, branch, layer) {
  if (!live(ctx)) return false
  const plan = branch.plan, level = plan.layers.find(p => p.id === layer)
  if (!level) return false
  const stock = inventory(ctx)
  if (!stock) return false
  // The full refill targets, whatever is carried: a target that shrinks as the stock grows (64 to 32
  // cobblestone, 32 to 8 torches) would stop counting halfway. The layer's work asks for supplies too, so a
  // finished shaft does not end the count (live 2026-11-24 04:32-04:39 JST: cobblestone 2 to 88 for the upper
  // layer in seven minutes counted for nothing, and the goal was held for an hour on the way home).
  // The mark only ever counts a new most since the last result: using supplies up and gathering them again is none.
  const needs = supplyNeeds(plan, layer, { inventory: stock, getBlock: p => at(ctx, p), refillCobblestone: true, refillTorches: true, built: builtWork(branch), branch })
  if (!needs) return false

  const have = name => count(name, stock.items)
  const ladders = Math.min(needs.ladder, have('ladder'))
  const sticksNeeded = Math.ceil((needs.ladder - ladders) / 3) * 7
  const wood = Math.min(sticksNeeded, have('stick') + 2 * have('planks') + 8 * have('log'))
  const other = Object.entries(needs).reduce((sum, [name, amount]) => name === 'ladder' ? sum : sum + Math.min(amount, have(name)), 0)
  // Seven sticks make three ladders. Count the received wood in stick
  // equivalents and give the actual finished ladders a small extra weight.
  return ctx.goal?.mark?.('mine:preparation', -(ladders * 8 + wood * 3 + other), 1) ?? false
}

// When the shaft's own work was last looked at, before its first landing: the walk to its entrance, the entrance and the
// shaft (mine-controller.js). The stall release charges the entrance only with a stall at this work (goal/stall-release.js
// mineShaftEntry). Kept in `shared` for this process, never in the record: it changes on every run.
function noteShaftStage (ctx, branch) {
  if (!ctx?.shared || !branch?.plan?.id || Object.keys(branch.shaft?.landings ?? {}).length) return
  ctx.shared.mineShaftStage = { plan: branch.plan.id, at: (ctx.now ?? Date.now)() }
}

module.exports = { constructionCount, noteMineProgress, noteMinePreparation, noteShaftStage }
