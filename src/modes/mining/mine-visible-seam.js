'use strict'

const { refitMetals } = require('./mine-commissioning')

const { mineSteps, segmentPoint, stepCells } = require('./mine-geometry')
const { inspectDig } = require('./mine-excavate')
const { ceilingPocket, ceilingOrder } = require('./mine-ceiling-pocket')
const { createMineState, resumeMineState } = require('./mine-state')
const { save, scope, live, stopped, blocked, results } = require('./mine-common')

// New chunks received while mining can expose a seam just beyond a
// prioritized cut. This is a scheduling hint only. Ordinary mining still
// owns the approach, hazards, pocket, light, floor and pickup receipts.
function visibleOres (ctx, branch, level, segment, step, ore) {
  let count = 0
  for (let i = step.offset; i < step.offset + step.count; i++) {
    for (const side of [0, -1, 1]) {
      for (let dy = side ? -1 : -2; dy <= 2; dy++) {
        const p = segmentPoint(segment, i, side, dy)
        const b = ctx.getBlock(p.x, p.y, p.z)
        if (b?.known !== true || b.extra?.length || b.protected || b.protectionSource || b.diggable === false ||
            !ore.test(b.name)) continue
        if (side && dy === 2) {
          const stand = segmentPoint(segment, i)
          if (ceilingOrder(ctx, branch.request.resource) && ceilingPocket(ctx, branch, level, stand, [stand], p)) count++
        } else if (inspectDig(ctx, p, branch, 'vein').clear === false) count++
      }
    }
  }
  return count
}

// followVisibleSeam leaves the immediate next step in place. Check
// that face separately before leaving the room for an unsurveyed cut.
function diamondAtFace (ctx, branch, level, step) {
  if (!step || typeof ctx.getBlock !== 'function') return false
  const segment = branch.plan.segments.find(s => s.id === step.segmentId)
  return !!segment && visibleOres(ctx, branch, level, segment, step, /^minecraft:(?:deepslate_)?diamond_ore$/) > 0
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

// The saved spans with the given-up tails at their places in the new order, or null when a tail is not one piece there.
function moveSpans (blocked, tails, steps, ordered) {
  const moved = new Map()
  for (const span of tails) {
    const ids = steps.slice(span.fromCursor, span.toCursor).map(s => s.id)
    const fromCursor = ordered.findIndex(s => s.id === ids[0])
    if (fromCursor < 0 || ids.some((id, i) => ordered[fromCursor + i]?.id !== id)) return null
    moved.set(span, { ...span, fromCursor, toCursor: fromCursor + ids.length })
  }
  return (blocked ?? []).map(span => moved.get(span) ?? span)
}

async function followVisibleSeam (ctx, branch, level, steps, progress, resource = 'diamond', lights = 0) {
  const { plan, request } = branch, id = level.id
  const gold = resource === 'raw_gold', metal = gold || resource === 'raw_iron'
  const label = gold ? '金' : metal ? '鉄' : 'ダイヤ'
  const refit = metal && ctx.shared?.expeditionStarterOnly && refitMetals(ctx, request)
  if (gold && !refit) return null
  // The cursor names the NEXT section. After a confirmed cut we used
  // to cross the entire mine for a single unrelated section, then come
  // straight back. Only a completely untouched branch can be deferred.
  const prior = progress.receipts?.at(-1), current = steps[progress.cursor]
  const fresh = refit && current?.kind === 'branch' && !branch.failures?.[current.segmentId] &&
    prior?.serverConfirmed === true && prior.cursor === progress.cursor - 1 &&
    prior.stepId === steps[prior.cursor]?.id
  const start = progress.cursor + (fresh ? 0 : 1)
  // An iron order has as many approaches as the level has branches, before the Nether too: the armour lost at the gate's
  // obsidian was dug for again on a floor whose twelve were spent, and forty sections in the plain order gave no ore
  // (live 2026-12-31 20:15-20:49 JST, Y32, raw_iron 0/17; 13 in the ten minutes before the twelfth, at 19:58).
  const limit = resource === 'raw_iron' || refit ? Math.max(12, plan.segments.filter(s => s.kind === 'branch' && s.layer === id).length) : 12
  const ore = gold ? /^minecraft:(?:deepslate_)?gold_ore$/ : metal ? /^minecraft:(?:deepslate_)?iron_ore$/ : /^minecraft:(?:deepslate_)?diamond_ore$/
  const route = level.oreRoute ?? { start: 0, resource, ends: {} }
  const afterDiamonds = gold && route.resource === 'diamond' && require('./mine-between').throughSeam(level, steps, progress.cursor)
  // A closed main can have further spans after several hundred branch
  // cuts. Leave every step from the first future closure in place, but
  // still look at the untouched approach in front of it.
  // The given-up tail of a side branch is no such closure: it moves with the order, its span with it (`moveSpans`). One
  // tail at step 530 hid every seam behind it, the nearest six sections away with seven ores, while 130 steps of the
  // plain order gave four iron (live 2026-12-31 21:33-22:00 JST, Y32, upper:branch-47-left).
  const ahead = (progress.blocked ?? []).filter(span => span.toCursor > progress.cursor)
  const tails = ahead.filter(span => span.fromCursor >= start && plan.segments.find(s => s.id === span.segmentId)?.kind === 'branch' &&
    steps.slice(span.fromCursor, span.toCursor).every(s => s.segmentId === span.segmentId))
  const boundary = ahead.filter(span => !tails.includes(span)).reduce((first, span) => Math.min(first, span.fromCursor), steps.length)
  if (typeof ctx.getBlock !== 'function' || plan.schedule?.[id] !== 'progressive_v1' ||
      request?.resource !== resource || (route.resource !== resource && !afterDiamonds) || route.followUps?.length >= limit || start >= boundary) return null
  const before = scope(ctx)
  const segments = new Map(plan.segments.filter(s => s.layer === id && s.kind === 'branch' && s.width === 1).map(s => [s.id, s]))
  const closed = new Set(plan.closed ?? []), lengths = new Map()
  const sideSurvey = !metal && require('./mine-commissioning').refitDiamonds(ctx, request)
  let main = 0, best = null, fuel = null, side = null
  for (let i = start; i < boundary; i++) {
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
    if (closed.has(step.id) || tails.some(t => i >= t.fromCursor && i < t.toCursor)) segments.delete(step.segmentId)
    else {
      const length = (lengths.get(segment.id) ?? 0) + 1
      lengths.set(segment.id, length)
      const hits = visibleOres(ctx, branch, level, segment, step, ore)
      const score = hits / (main + length)
      if (score > (best?.score ?? 0) && canOpen(ctx, branch, steps, start, i)) best = { step, score }
      if (sideSurvey && !best && (!side || main + length < side.cost)) {
        const cut = require('./mine-sample-cut').besideTorch(ctx, branch, segment, step)
        const cost = cut && main + length + cut.length
        if (cut && (!side || cost < side.cost) && canOpen(ctx, branch, steps, start, i)) side = { step, cost }
      }
      // The iron order already takes coal as a side ore. When no iron
      // route is visible, move a short, lit coal approach to the front.
      if (lights && !best && main + length <= Math.min(10, 2 * lights) && i > progress.cursor) {
        const coal = visibleOres(ctx, branch, level, segment, step, /^minecraft:(?:deepslate_)?coal_ore$/)
        if (coal / (main + length) > (fuel?.score ?? 0) && canOpen(ctx, branch, steps, start, i)) {
          const cost = steps.slice(progress.cursor, i + 1)
            .filter(s => s.kind === 'main' || s.segmentId === segment.id || s === current && !fresh)
            .reduce((sum, s) => sum + stepCells(plan, s).torch.length, 0)
          if (cost < lights) fuel = { step, score: coal / (main + length) }
        }
      }
    }
  }
  best ??= side
  const forFuel = !best && !!fuel
  best ??= fuel
  if (!best || branch.intent || branch.vein || branch.pendingAction || branch.segmentTask || branch.retiring) return null
  const { step } = best
  const follow = { start, ends: { [step.segmentId]: step.offset }, ...(forFuel ? { resource: 'coal' } : gold && { resource }) }
  const oreRoute = { ...route, followUps: [...(route.followUps ?? []), follow] }
  const next = { ...plan, revision: (plan.revision ?? 1) + 1,
    layers: plan.layers.map(l => l.id === id ? { ...l, ...(!metal && { lastDiamondStep: step.id }), oreRoute } : l) }
  const ordered = mineSteps(next, { layer: id })
  if (ordered.length !== steps.length || steps.some((s, i) => (i < start || i >= boundary) && ordered[i].id !== s.id)) return null
  const spans = moveSpans(progress.blocked, tails, steps, ordered)
  if (!spans) return null
  if (refit && ordered.every((s, i) => steps[i].id === s.id)) return null
  try { resumeMineState(progress, { plan, scope: plan.scope }) } catch { return null }
  branch.plan = next
  if (request.layer !== id) branch.request = { ...request, layer: id }
  branch.progress[id] = { ...progress, ...(tails.length ? { blocked: spans } : {}), orderVersion: createMineState(next, { layer: id }).orderVersion }
  if (!await save(ctx, branch, before)) {
    branch.plan = plan
    branch.request = request
    branch.progress[id] = progress
    return blocked('MINE_CHECKPOINT', `受信した${label}鉱石までの採掘順を保存します。`, 'owner_released')
  }
  const distance = ordered.findIndex(s => s.id === step.id) - progress.cursor + 1
  const detail = `Y${level.y}で新たに確認した${forFuel ? '松明用の石炭' : label}鉱石へ、残り${distance}区間の通路を優先します。`
  ctx.log?.('採掘場: ' + detail)
  return results.partial(metal ? 'MINE_ORE_ORDER_SAVED' : 'MINE_DIAMOND_APPROACH_SAVED', { detail })
}

// Before digging a whole unsurveyed branch, check earlier iron orders.
// The saved destination only prioritizes a route. Re-enter it through
// the ordinary shaft and recheck the blocks and drops at the face.
async function resumeIron (ctx, branch, active) {
  const { plan, request } = branch
  if (!refitMetals(ctx, request) ||
      require('./mine-layers').resumedIron(branch) || branch.progress[active].confirmedSteps < 12) return null
  const closed = new Set(plan.closed ?? [])
  let next = null
  for (const l of plan.layers) {
    const state = branch.progress[l.id], route = l.oreRoute, last = route?.followUps?.at(-1)
    if (l.id === active || !state || state.cursor >= state.stepCount || !branch.lobbyReady?.[l.id] ||
        !branch.shaft?.landings?.[l.id] || plan.schedule?.[l.id] !== 'progressive_v1' ||
        !require('./mine-layers').supportsResource(l, 'raw_iron') ||
        route?.resource !== 'raw_iron' || !last?.ends || last.resource === 'coal') continue
    const steps = mineSteps(plan, { layer: l.id })
    const end = steps.findLastIndex(s => s.offset === last.ends[s.segmentId])
    const left = end - state.cursor + 1
    if (left < 1 || left > 24 || left >= (next?.left ?? Infinity) ||
        steps.slice(state.cursor, end + 1).some(s => closed.has(s.id))) continue
    next = { layer: l.id, y: l.y, end, left }
  }
  if (!next) return null
  const before = scope(ctx), old = branch.resumedIron
  if (!live(ctx, before) || ctx.memory.early.mine.branch !== branch || branch.segmentTask || branch.vein || branch.intent) return stopped()
  branch.resumedIron = { layer: next.layer, end: next.end }
  branch.request = { ...request, layer: next.layer }
  if (!await save(ctx, branch, before)) {
    branch.request = request
    if (old) branch.resumedIron = old
    else delete branch.resumedIron
    return blocked('MINE_CHECKPOINT', '再開する鉄鉱石の坑道を保存します。', 'owner_released')
  }
  const detail = `記録済みの鉄鉱石に続くY${next.y}の坑道を再開します（残り${next.left}区間）。`
  ctx.log?.('採掘場: ' + detail)
  return results.partial('MINE_IRON_LEVEL_RESUMED', { detail })
}

// The initial upper floor can predate the iron demand and have no ore
// order. Once a previous approach ends, survey only from the requested
// level, and only after some more corridor has actually been opened.
async function metalApproach (ctx, branch, id, resource = 'raw_iron') {
  const { plan, request } = branch, progress = branch.progress?.[id]
  if (request?.resource !== resource || request.layer !== id || !branch.lobbyReady?.[id] ||
      !branch.shaft?.landings?.[id] || !progress || progress.cursor >= progress.stepCount ||
      branch.retiring || branch.intent || branch.segmentTask || branch.vein || branch.pendingAction ||
      ctx.memory?.early?.mine?.branch !== branch || plan.schedule?.[id] !== 'progressive_v1') return null
  const level = plan.layers.find(l => l.id === id), feet = ctx.getFeet?.()
  if (!level || !feet || Math.abs(feet.y - level.y) > 2 || !require('./mine-layers').supportsResource(level, resource)) return null
  const { inventory, count } = require('./mine-common')
  const lamps = resource === 'raw_iron' && refitMetals(ctx, request) &&
    ctx.shared.expeditionStarterOnly && inventory(ctx) && count(ctx, 'stick') >= 4 &&
    !count(ctx, 'coal') && !count(ctx, 'charcoal') ? count(ctx, 'torch') : 0
  const lights = lamps >= 2 && lamps <= 6 ? lamps : 0
  const key = JSON.stringify([scope(ctx), plan.id, plan.revision, id, resource, lights])
  const last = ctx.shared.mineIronLook
  if (last?.key === key && progress.confirmedSteps - last.confirmed < 4) return null
  const steps = mineSteps(plan, { layer: id })
  if (resource === 'raw_gold' && level.oreRoute?.resource === 'diamond' &&
      !require('./mine-between').throughSeam(level, steps, progress.cursor)) return null
  const ends = level.oreRoute?.followUps?.at(-1)?.ends ?? level.oreRoute?.ends
  if (ends && steps.findLastIndex(step => step.offset === ends[step.segmentId]) >= progress.cursor) return null
  const out = await followVisibleSeam(ctx, branch, level, steps, progress, resource, lights)
  if (!out && resource === 'raw_iron') {
    const resumed = await resumeIron(ctx, branch, id)
    if (resumed) return resumed
  }
  if (!out) ctx.shared.mineIronLook = { key, confirmed: progress.confirmedSteps }
  return out
}

module.exports = { followVisibleSeam, diamondAtFace, metalApproach, ironApproach: metalApproach }
