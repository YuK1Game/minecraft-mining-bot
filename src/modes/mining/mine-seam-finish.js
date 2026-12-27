'use strict'

// A night shift can finish several sections while the ordinary supply
// step is held. Inspect the surveyed face before leaving its level.
const { scope, live, inventory, count, received, save, stopped, blocked, results } = require('./mine-common')
const { mineSteps, stepCells } = require('./mine-geometry')
const { resumedIron } = require('./mine-layers')
const { insideMine } = require('./mine-location')
const { sectionOre, workVein } = require('./mine-veins')
const { walkLayer } = require('./mine-route')
const { occupied } = require('./mine-carry')
const { digTool } = require('../dig-tool')

async function inspectResumedIron (ctx, branch) {
  const layer = resumedIron(branch)
  if (!layer || branch.vein || branch.pendingAction || branch.segmentTask || branch.intent || branch.retiring ||
      branch.capacityDestination || branch.homeCapacityPending || ctx.cancelled?.()) return null
  const task = branch.resumedIron, state = branch.progress[layer.id]
  if (state.cursor <= task.end || !insideMine(ctx, branch)) return null
  const feet = ctx.getFeet(), bag = inventory(ctx)
  if (!feet || Math.abs(feet.y - layer.y) > 1 || !bag || count(ctx, 'raw_iron') >= branch.request.targetHeld ||
      count(ctx, 'cobblestone') + count(ctx, 'cobbled_deepslate') < 8 ||
      occupied(bag) >= 33 || !digTool(bag.items, 'minecraft:iron_ore')) return null
  const step = mineSteps(branch.plan, { layer: layer.id })[task.end]
  if (!step || branch.plan.closed?.includes(step.id)) { delete branch.resumedIron; return null }
  const cells = stepCells(branch.plan, step), before = scope(ctx)
  const check = () => sectionOre(ctx, branch, [cells], branch.request, { allOres: false })
  const stand = check()?.stand ?? cells.stand
  const goal = { stage: 'mine-stock', code: 'MINE_RESUMED_IRON', target: [branch.plan.id, step.id].join('/') }
  if (ctx.goal?.spent?.(goal)) { delete branch.resumedIron; return null }
  const reason = `Y${layer.y}の施工済みの第${task.end + 1}区間で鉄鉱石を確認しています。`
  ctx.activity?.(reason)
  const reached = await walkLayer(ctx, branch, layer.id, stand)
  if (!live(ctx, before) || task !== branch.resumedIron) return stopped()
  if (!received(reached)) {
    if (['MINE_ROUTE_BLOCKED', 'MINE_WALK_REFUSED', 'MINE_ROUTE_UNKNOWN'].includes(reached?.code)) ctx.goal?.fail?.(goal, { paceMs: 5000 })
    return reached
  }
  if (!check()) {
    delete branch.resumedIron
    if (!await save(ctx, branch, before)) {
      branch.resumedIron = task
      return blocked('MINE_CHECKPOINT', '坑道を確認した結果を保存します。', 'owner_released')
    }
    return results.partial('MINE_IRON_FACE_CHECKED', { detail: reason })
  }
  const out = await workVein(ctx, branch, cells)
  if (branch.vein) delete ctx.shared.mineNightHold
  else if (out.code === 'MINE_NO_VEIN') ctx.goal?.fail?.(goal, { paceMs: 5000 })
  return out
}

module.exports = { inspectResumedIron }
