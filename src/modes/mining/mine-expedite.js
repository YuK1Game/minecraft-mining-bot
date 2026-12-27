'use strict'

const { mineSteps, stepCells, key } = require('./mine-geometry')
const { resumeMineState, createMineState } = require('./mine-state')
const { save, scope, live, blocked, stopped, results } = require('./mine-common')

// Older progressive plans recorded priority branches and the observed ore
// positions, but not the exact access step. Use only directly intersecting
// cells in these plans. This is a scheduling hint, never a digging receipt.
function expediteMine (branch, layer, resource) {
  const { plan, progress } = branch
  const spec = plan.layers.find(l => l.id === layer), from = progress[layer], survey = plan.evaluation
  if (plan.schedule?.[layer] !== 'progressive_v1' || !spec?.branchPriority?.length || spec.oreRoute ||
      survey?.targetLayer !== layer || survey.source !== 'current_received_world' || !survey.oreUnion?.length ||
      !from || from.cursor >= from.stepCount || branch.segmentTask || branch.intent || branch.vein || branch.pendingAction ||
      branch.retiring || (from.blocked ?? []).some(span => span.toCursor > from.cursor)) return null
  const ores = new Set(survey.oreUnion.filter(o => o.resource === resource && o.position).map(o => key(o.position)))
  if (!ores.size) return null
  try { resumeMineState(from, { plan, scope: plan.scope }) } catch { return null }
  const steps = mineSteps(plan, { layer }), start = from.cursor + 1, ends = {}
  const closed = new Set(plan.closed ?? []), wanted = new Set(spec.branchPriority)
  for (const step of steps.slice(start)) {
    if (!wanted.has(step.segmentId) || closed.has(step.id)) continue
    const cells = stepCells(plan, step)
    if (cells.clear.some(p => ores.has(key(p))) || cells.floor.some(p => ores.has(key(p.position)))) ends[step.segmentId] = step.offset
  }
  if (!Object.keys(ends).length) return null
  const next = { ...plan, revision: (plan.revision ?? 1) + 1,
    layers: plan.layers.map(l => l === spec ? { ...l, oreRoute: { start, resource, ends } } : l) }
  const ordered = mineSteps(next, { layer })
  if (ordered.length !== steps.length || steps.slice(0, start).some((s, i) => ordered[i].id !== s.id)) return null
  const updated = { ...from, orderVersion: createMineState(next, { layer }).orderVersion }
  return { plan: next, progress: updated }
}

async function saveOreOrder (ctx, branch, layer, resource) {
  if (!ctx.shared?.expeditionStarterOnly) return null
  const before = scope(ctx)
  if (!live(ctx, before)) return stopped()
  const next = expediteMine(branch, layer, resource)
  if (!next && (resource === 'raw_iron' || resource === 'raw_gold')) {
    return require('./mine-visible-seam').metalApproach(ctx, branch, layer, resource)
  }
  if (!next) return null
  const plan = branch.plan, progress = branch.progress[layer]
  branch.plan = next.plan
  branch.progress[layer] = next.progress
  if (!await save(ctx, branch, before)) {
    branch.plan = plan
    branch.progress[layer] = progress
    return blocked('MINE_CHECKPOINT', '未着手の坑道の施工順を保存します。', 'owner_released')
  }
  ctx.log?.(`採掘場: ${layer}の第${progress.cursor + 1}区間までの順序を維持し、以後は受信した${resource}に通じる支線を優先します`)
  return results.partial('MINE_ORE_ORDER_SAVED', { detail: '鉱石までの通路を先に施工します。' })
}

module.exports = { expediteMine, saveOreOrder }
