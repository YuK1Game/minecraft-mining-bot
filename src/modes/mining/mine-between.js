'use strict'

const { isMineNaturalBlock } = require('./mine-vein-geometry')
const { solid, count, scope, live, save, stopped, blocked, results } = require('./mine-common')
const { extendMineProgress } = require('./mine-state')
const { MAX_LAYERS } = require('./mine-layers')
const { protectedByWorkings } = require('./mine-kept')

// A landing cut into the side of a completed shaft needs a backed ladder,
// dry natural rock for the doorway and floor, and a wall for its torch.
// The live shaft and excavation ports recheck the route before any action.
function usableDoor (survey, shaft, y) {
  const { rungInstalled } = require('./mine-shaft')
  const ctx = { getBlock: (x, y, z) => survey.at({ x, y, z }) }
  if (![y, y + 1].every(h => rungInstalled(ctx, shaft, h))) return false
  const front = shaft.columns[1], side = shaft.columns[3]
  const sound = p => {
    const b = survey.at(p)
    return solid(b) && isMineNaturalBlock(b) && b.diggable !== false
  }
  for (let h = y - 2; h <= y + 2; h++) {
    if (!sound({ ...front, y: h })) return false
    if (h >= y - 1 && h <= y + 1) {
      if (!sound({ ...side, y: h })) return false
      if (!sound({ x: 2 * front.x - side.x, y: h, z: 2 * front.z - side.z })) return false
    }
  }
  return true
}

function betweenLevels (plan, survey, max) {
  const scores = new Map()
  for (const { position: p, resource } of survey.ores) {
    if (resource !== 'diamond') continue
    const dist = Math.hypot(p.x - plan.shaft.ladder.x, p.z - plan.shaft.ladder.z)
    for (const y of [p.y, p.y - 1, p.y + 1]) {
      if (y < plan.shaft.bottomY + 6 || y > Math.min(-4, plan.layers[0].y - 6) || plan.layers.some(l => Math.abs(l.y - y) < 6)) continue
      scores.set(y, (scores.get(y) ?? 0) + 1 / (8 + dist))
    }
  }
  return [...scores.keys()].sort((a, b) => scores.get(b) - scores.get(a) || a - b)
    .filter(y => usableDoor(survey, plan.shaft, y)).slice(0, max)
}

// The vein caller has first refusal. Until then leave the current seam,
// unfinished work and all placements with their original owners.
function throughSeam (level, steps, cursor) {
  if (cursor >= steps.length) return true
  const ends = level.oreRoute?.resource === 'diamond' && level.oreRoute.ends
  const last = level.lastDiamondStep
    ? steps.findIndex(s => s.id === level.lastDiamondStep)
    : ends ? steps.findLastIndex(s => ends[s.segmentId] === s.offset) : -1
  return last >= 0 && cursor > last
}

async function addBetween (ctx, branch, steps, progress) {
  const { plan, request, shaft } = branch
  if (!ctx.shared?.expeditionStarterOnly || ctx.memory?.stage !== 'early' || request?.resource !== 'diamond' ||
      branch.segmentTask || branch.vein || branch.pendingAction || branch.intent || branch.retiring ||
      plan.layers.length >= MAX_LAYERS || plan.shaft.bottomY > -10 || shaft?.depth !== plan.shaft.bottomY ||
      !branch.lobbyReady?.[request.layer] || !shaft.landings?.[request.layer] || progress.layer !== request.layer) return null
  const level = plan.layers.find(l => l.id === request.layer)
  const feet = ctx.getFeet()
  if (!level || !feet || Math.abs(feet.y - level.y) > 2 || !throughSeam(level, steps, progress.cursor)) return null
  const before = scope(ctx), mine = ctx.memory.early.mine
  const key = JSON.stringify([before, plan.id, plan.revision, level.id, progress.cursor === steps.length])
  const checked = ctx.shared.mineBetweenChecked
  if (checked?.key === key && (checked.attempts >= 3 || progress.confirmedSteps - checked.confirmed < 5)) return null
  if (!live(ctx, before) || count(ctx, 'diamond') >= request.targetHeld) return null
  const world = ctx.runtime.host?.()?.world
  if (!world || mine.branch !== branch) return null
  ctx.activity?.('既設のはしごから届く高さでダイヤの鉱脈と足場を調べています。')
  const out = await require('./mine-extension').planMineExtension({
    world, getState: () => ctx.runtime.mineState?.() ?? ctx.runtime.raw(), plan,
    origin: feet, resource: 'diamond', between: true, maxLowerLevels: 8,
    targetCount: request.targetHeld - count(ctx, 'diamond'),
    isProtected: protectedByWorkings(mine.sites ?? [], plan.scope),
    ownedFills: [...(branch.supportFills ?? []), ...(branch.temporarySeals ?? [])]
  }, { signal: ctx.signal })
  if (!live(ctx, before) || mine.branch !== branch || branch.plan !== plan || branch.request !== request) return stopped()
  const next = out.plan, extra = next?.layers.at(-1)
  if (out.status !== 'planned' || !extra?.lastDiamondStep || !(next.evaluation?.availableTargetOre > 0)) {
    // A missing optional route leaves the existing schedule intact.
    ctx.shared.mineBetweenChecked = { key, confirmed: progress.confirmedSteps, attempts: checked?.key === key ? checked.attempts + 1 : 1 }
    ctx.log?.(`採掘場: 中間層を見送りました（${out.code ?? out.status}・候補Y ${out.diagnostics?.lowerYs?.join('/') || 'なし'}・${out.reason ?? out.diagnostics?.refusals?.[0]?.why ?? '通路未確認'}）。今の坑道を続けます。`)
    return null
  }
  const oldProgress = branch.progress
  const updated = extendMineProgress(oldProgress, { previous: plan, plan: next })
  branch.plan = next
  branch.progress = updated
  branch.request = { ...request, layer: extra.id }
  if (!await save(ctx, branch, before)) {
    Object.assign(branch, { plan, progress: oldProgress, request })
    return blocked('MINE_CHECKPOINT', '既設のはしごに追加する採掘層の計画を保存します。', 'owner_released')
  }
  ctx.log?.(`採掘場: 縦坑を維持し、ダイヤ鉱石への通路を確認したY${extra.y}に採掘層を追加しました`)
  return results.partial('MINE_DIAMOND_LEVEL_PLANNED', { detail: `既設の縦坑からY${extra.y}の鉱脈へ向かいます。` })
}

module.exports = { betweenLevels, addBetween, throughSeam }
