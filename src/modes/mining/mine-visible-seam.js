'use strict'

const { mineSteps, segmentPoint, stepCells } = require('./mine-geometry')
const { inspectDig } = require('./mine-excavate')
const { ceilingPocket } = require('./mine-ceiling-pocket')
const { createMineState, resumeMineState } = require('./mine-state')
const { save, scope, live, stopped, blocked, results } = require('./mine-common')

// New chunks received while mining can expose a seam just beyond a
// prioritized cut. This is a scheduling hint only. Ordinary mining still
// owns the approach, hazards, pocket, light, floor and pickup receipts.
function visibleDiamonds (ctx, branch, level, segment, step) {
  let count = 0
  for (let i = step.offset; i < step.offset + step.count; i++) {
    for (const side of [0, -1, 1]) {
      for (let dy = side ? -1 : -2; dy <= 2; dy++) {
        const p = segmentPoint(segment, i, side, dy)
        const b = ctx.getBlock(p.x, p.y, p.z)
        if (b?.known !== true || b.extra?.length || b.protected || b.protectionSource || b.diggable === false ||
            !/^minecraft:(?:deepslate_)?diamond_ore$/.test(b.name)) continue
        if (side && dy === 2) {
          const stand = segmentPoint(segment, i)
          if (ceilingPocket(ctx, branch, level, stand, [stand], p)) count++
        } else if (inspectDig(ctx, p, branch, 'vein').clear === false) count++
      }
    }
  }
  return count
}

// A seam sixty metres from the main is not a shortcut if the final cut
// would release gravel or fluid. Use the excavator's own terrain checks
// on all new cuts to the target, independent of where the Bot stands.
function canOpen (ctx, branch, steps, start, end) {
  for (let i = start; i <= end; i++) {
    const step = steps[i]
    if (step.kind !== 'main' && step.segmentId !== steps[end].segmentId) continue
    const cells = stepCells(branch.plan, step)
    for (const p of [...cells.clear, ...cells.floor.map(f => f.position)]) {
      if (typeof inspectDig(ctx, p, branch, 'corridor').clear !== 'boolean') return false
    }
  }
  return true
}

async function followVisibleSeam (ctx, branch, level, steps, progress) {
  const { plan, request } = branch, id = level.id, start = progress.cursor + 1
  const route = level.oreRoute ?? { start: 0, resource: 'diamond', ends: {} }
  if (typeof ctx.getBlock !== 'function' || plan.schedule?.[id] !== 'progressive_v1' ||
      route.resource !== 'diamond' || route.followUps?.length >= 12 || start >= steps.length ||
      progress.blocked?.some(span => span.toCursor > progress.cursor)) return null
  const before = scope(ctx)
  const segments = new Map(plan.segments.filter(s => s.layer === id && s.kind === 'branch' && s.width === 1).map(s => [s.id, s]))
  const closed = new Set(plan.closed ?? []), lengths = new Map()
  let main = 0, best = null
  for (let i = start; i < steps.length; i++) {
    if ((i - start) % 24 === 0) {
      await new Promise(resolve => setImmediate(resolve))
      if (!live(ctx, before) || branch.request !== request || branch.plan !== plan ||
          ctx.memory.early.mine.branch !== branch || branch.progress[id] !== progress) return stopped()
    }
    const step = steps[i], segment = segments.get(step.segmentId)
    if (step.kind === 'main') {
      if (closed.has(step.id)) break
      main++
    }
    if (!segment) continue
    if (closed.has(step.id)) segments.delete(step.segmentId)
    else {
      const length = (lengths.get(segment.id) ?? 0) + 1
      lengths.set(segment.id, length)
      const hits = visibleDiamonds(ctx, branch, level, segment, step)
      const score = hits / (main + length)
      if (score > (best?.score ?? 0) && canOpen(ctx, branch, steps, start, i)) best = { step, score }
    }
  }
  if (!best || branch.intent || branch.vein || branch.pendingAction || branch.segmentTask || branch.retiring) return null
  const { step } = best
  const follow = { start, ends: { [step.segmentId]: step.offset } }
  const oreRoute = { ...route, followUps: [...(route.followUps ?? []), follow] }
  const next = { ...plan, revision: (plan.revision ?? 1) + 1,
    layers: plan.layers.map(l => l.id === id ? { ...l, lastDiamondStep: step.id, oreRoute } : l) }
  const ordered = mineSteps(next, { layer: id })
  if (ordered.length !== steps.length || steps.slice(0, start).some((s, i) => ordered[i].id !== s.id)) return null
  try { resumeMineState(progress, { plan, scope: plan.scope }) } catch { return null }
  branch.plan = next
  if (request.layer !== id) branch.request = { ...request, layer: id }
  branch.progress[id] = { ...progress, orderVersion: createMineState(next, { layer: id }).orderVersion }
  if (!await save(ctx, branch, before)) {
    branch.plan = plan
    branch.request = request
    branch.progress[id] = progress
    return blocked('MINE_CHECKPOINT', '受信したダイヤ鉱石までの採掘順を保存します。', 'owner_released')
  }
  const distance = ordered.findIndex(s => s.id === step.id) - progress.cursor + 1
  const detail = `Y${level.y}で新たに確認したダイヤ鉱石へ、残り${distance}区間の通路を優先します。`
  ctx.log?.('採掘場: ' + detail)
  return results.partial('MINE_DIAMOND_APPROACH_SAVED', { detail })
}

module.exports = { followVisibleSeam }
