'use strict'

const { isMineNaturalBlock } = require('./mine-vein-geometry')
const { solid, count, scope, live, save, stopped, blocked, results } = require('./mine-common')
const { extendMineProgress } = require('./mine-state')
const { MAX_LAYERS, supportsResource } = require('./mine-layers')
const { mineSteps } = require('./mine-geometry')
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

function betweenLevels (plan, survey, max, wanted = 'diamond', band = null) {
  const scores = new Map()
  for (const { position: p, resource } of survey.ores) {
    if (resource !== wanted) continue
    const dist = Math.hypot(p.x - plan.shaft.ladder.x, p.z - plan.shaft.ladder.z)
    for (const y of [p.y, p.y - 1, p.y + 1]) {
      if (y < Math.max(plan.shaft.bottomY + 6, band?.low ?? -Infinity) ||
          y > Math.min(band?.high ?? -4, plan.layers[0].y - 6) || plan.layers.some(l => Math.abs(l.y - y) < 6)) continue
      scores.set(y, (scores.get(y) ?? 0) + 1 / (8 + dist))
    }
  }
  return [...scores.keys()].sort((a, b) => scores.get(b) - scores.get(a) || a - b)
    .filter(y => usableDoor(survey, plan.shaft, y)).slice(0, max)
}

// The vein caller has first refusal. Until then leave the current seam,
// unfinished work and all placements with their original owners.
function lastSeam (level, steps) {
  const ends = level.oreRoute?.resource === 'diamond' && level.oreRoute.ends
  return level.lastDiamondStep
    ? steps.findIndex(s => s.id === level.lastDiamondStep)
    : ends ? steps.findLastIndex(s => ends[s.segmentId] === s.offset) : -1
}

function throughSeam (level, steps, cursor) {
  if (cursor >= steps.length) return true
  const last = lastSeam(level, steps)
  return last >= 0 && cursor > last
}

// An equipment loss can start another order on a different level.
// Keep the remaining surveyed cuts ahead of a new room. The recorded
// access is only a destination: the miner rechecks each block and drop.
function unfinishedSeam (branch) {
  const { plan, request, progress, shaft } = branch
  let best = null, distance = Infinity
  for (const level of plan.layers) {
    const id = level.id, state = progress[id]
    if (id === request.layer || !supportsResource(level, 'diamond') || !shaft.landings?.[id] ||
        !branch.lobbyReady?.[id] || !Number.isSafeInteger(state?.cursor) || state.cursor >= state.stepCount ||
        (!level.lastDiamondStep && level.oreRoute?.resource !== 'diamond')) continue
    const steps = mineSteps(plan, { layer: id })
    const last = lastSeam(level, steps)
    if (last < state.cursor || plan.closed?.includes(steps[last].id)) continue
    if (last - state.cursor < distance) {
      best = level
      distance = last - state.cursor
    }
  }
  return best
}

// With no known seam left, resume the deepest open diamond room.
// Require two landing intervals of gain to justify the extra trip.
// A depth preference can only move down. A surveyed seam can still
// bring us back up, through the normal revalidation and pickup path.
function deeperRoom (branch, rooms, level) {
  const { plan, progress } = branch
  return rooms.filter(row => row.y <= level.y - 12).sort((a, b) => a.y - b.y).find(row => {
    const state = progress[row.id]
    if (!(state?.confirmedSteps > 0) || !(state.cursor < state.stepCount) ||
        state.blocked?.some(s => state.cursor >= s.fromCursor && state.cursor < s.toCursor)) return false
    const next = mineSteps(plan, { layer: row.id })[state.cursor]
    return next && !plan.closed?.includes(next.id)
  })
}

async function resumeLevel (ctx, branch, before, level, surveyed) {
  const request = branch.request
  branch.request = { ...request, layer: level.id }
  if (!await save(ctx, branch, before)) {
    branch.request = request
    return blocked('MINE_CHECKPOINT', '再開するダイヤ坑道を保存します。', 'owner_released')
  }
  const reason = surveyed ? '確認済みのダイヤ鉱脈へ続く' : '確認済みの鉱脈を掘り終えたため、深い層の'
  const detail = reason + `Y${level.y}の坑道を第${branch.progress[level.id].cursor + 1}区間から再開します。`
  ctx.log?.('採掘場: ' + detail)
  return results.partial('MINE_DIAMOND_LEVEL_RESUMED', { detail })
}

// Only after the surveyed seams, visible ore and deeper rooms all
// declined the order. Require sustained work on a shallow floor plus
// a full branch beyond the last known target, even after reordering.
function spentDiamondSite (branch, sites, level, steps, progress) {
  const { plan } = branch
  if (plan.layers.length < MAX_LAYERS || branch.diamondSurveyed || branch.revived ||
      branch.capacityDestination || branch.homeCapacityPending || level.y <= -40 ||
      sites.some(site => site.retireReason === 'MINE_DIAMOND_SURVEY')) return false
  const last = lastSeam(level, steps)
  if (last < 0 || !(progress.confirmedSteps >= 128) || progress.cursor - last <= 21 || !steps[progress.cursor]) return false
  const deep = plan.layers.filter(l => l.y <= -40 && supportsResource(l, 'diamond'))
  if (!deep.length || !deep.every(l => {
    const state = branch.progress[l.id]
    return state?.confirmedSteps > 0 && state.cursor === state.stepCount
  })) return false
  const { compactSite, MAX_SITES, MAX_BYTES } = require('./mine-sites')
  return sites.length + 1 < MAX_SITES && Buffer.byteLength(JSON.stringify([...sites, compactSite(branch)])) + 128 < MAX_BYTES
}

async function addBetween (ctx, branch, steps, progress) {
  const { plan, request, shaft } = branch
  // The first kit may be lost in the Nether. The End kit can use the
  // same mine before departure, including its unfinished surveyed seams.
  const refit = require('./mine-commissioning').refitDiamonds(ctx, request)
  if (!ctx.shared?.expeditionStarterOnly || (ctx.memory?.stage !== 'early' && !refit) || request?.resource !== 'diamond' ||
      branch.segmentTask || branch.vein || branch.pendingAction || branch.intent || branch.retiring ||
      plan.shaft.bottomY > -10 || shaft?.depth !== plan.shaft.bottomY ||
      !branch.lobbyReady?.[request.layer] || !shaft.landings?.[request.layer] || progress.layer !== request.layer) return null
  const level = plan.layers.find(l => l.id === request.layer)
  const feet = ctx.getFeet()
  if (!level || !feet || Math.abs(feet.y - level.y) > 2 || !throughSeam(level, steps, progress.cursor)) return null
  const before = scope(ctx), mine = ctx.memory.early.mine
  const key = JSON.stringify([before, plan.id, plan.revision, level.id, progress.cursor === steps.length])
  const checked = ctx.shared.mineBetweenChecked
  if (checked?.key === key && progress.confirmedSteps - checked.confirmed < 5) return null
  if (!live(ctx, before) || count(ctx, 'diamond') >= request.targetHeld || mine.branch !== branch) return null
  const resume = unfinishedSeam(branch)
  if (resume) return resumeLevel(ctx, branch, before, resume, true)
  // Newly received cuts can be just under another room on the same
  // shaft. Start here, then check the nearest established levels.
  const rooms = plan.layers.filter(l => branch.lobbyReady[l.id] && shaft.landings[l.id] && supportsResource(l, 'diamond'))
    .sort((a, b) => Math.abs(a.y - level.y) - Math.abs(b.y - level.y))
  for (const room of rooms) {
    const state = branch.progress[room.id]
    if (!state || state.cursor >= state.stepCount) continue
    const route = room === level ? steps : mineSteps(plan, { layer: room.id })
    const visible = await require('./mine-visible-seam').followVisibleSeam(ctx, branch, room, route, state)
    if (visible) return visible
    if (!live(ctx, before) || mine.branch !== branch || branch.plan !== plan || branch.request !== request) return stopped()
  }
  // Bound new landing surveys independently of the much cheaper look
  // at received ore on existing levels as the view moves.
  if (plan.layers.length >= MAX_LAYERS || (checked?.key === key && checked.attempts >= 3)) {
    const deeper = deeperRoom(branch, rooms, level)
    if (deeper && !require('./mine-visible-seam').diamondAtFace(ctx, branch, level, steps[progress.cursor])) {
      return resumeLevel(ctx, branch, before, deeper, false)
    }
    if (refit && !deeper && !ctx.memory.recovery && !ctx.memory.lootRecovery &&
        !require('./mine-night').night(ctx) && spentDiamondSite(branch, mine.sites ?? [], level, steps, progress) &&
        !require('./mine-visible-seam').diamondAtFace(ctx, branch, level, steps[progress.cursor])) {
      return require('./mine-sites').retireMine(ctx, branch, 'MINE_DIAMOND_SURVEY')
    }
    ctx.shared.mineBetweenChecked = { key, confirmed: progress.confirmedSteps, attempts: 3 }
    return null
  }
  const world = ctx.runtime.host?.()?.world
  if (!world) return null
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

module.exports = { betweenLevels, addBetween, throughSeam, spentDiamondSite }
