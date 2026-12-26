'use strict'

// A schedule is part of a durable plan, not a runtime preference: cursors in
// existing plans must continue to name exactly the same step after a reload.
// New layers open twelve metres of main corridor, work its connected branches,
// then extend again. Geometry, stable step IDs and each segment's order stay put.
const MAIN_BATCH_STEPS = 4

// Within each group already served by the same stretch of main, start
// the branches with observed ore first. Keep every segment in outward
// order, including the parts still to be inspected at the face.
function prioritizeBranches (steps, priority) {
  if (!priority?.length) return steps
  const ranks = new Map(priority.map((id, rank) => [id, rank]))
  const rank = step => ranks.get(step.segmentId) ?? ranks.size
  const result = []
  for (let at = 0; at < steps.length;) {
    if (steps[at].kind !== 'branch') { result.push(steps[at++]); continue }
    const start = at
    while (at < steps.length && steps[at].kind === 'branch' && steps[at].layer === steps[start].layer) at++
    result.push(...steps.slice(start, at).sort((a, b) => rank(a) - rank(b)))
  }
  return result
}

// A saved ore approach includes only the outward prefix of each branch.
// Keep all intervening main steps in order. Resume the other tails after
// the last approach, in their original order, without dropping any work.
function oreApproaches (steps, route) {
  if (!route || !Number.isInteger(route.start) || route.start < 0 || !route.ends) return steps
  const wanted = step => step.kind === 'branch' && step.offset <= route.ends[step.segmentId]
  const last = steps.findLastIndex(wanted)
  if (last < route.start) return steps
  const first = steps.slice(0, route.start), later = []
  for (let i = route.start; i <= last; i++) {
    const step = steps[i]
    if (step.kind !== 'branch' || wanted(step)) first.push(step)
    else later.push(step)
  }
  return first.concat(later, steps.slice(last + 1))
}

function progressiveLayer (plan, layer, steps) {
  if (plan.schedule?.[layer] !== 'progressive_v1') return steps
  const segments = plan.segments.filter(segment => segment.layer === layer)
  const mainSegments = segments.filter(segment => segment.kind === 'main')
  // Future/custom geometries retain their original valid order until an
  // explicitly supported schedule exists for their dependencies.
  if (mainSegments.length !== 1 || segments.some(segment => !['storage', 'main', 'branch'].includes(segment.kind))) return steps
  const main = mainSegments[0], forward = main.forward
  if (!forward || Math.abs(forward.x) + Math.abs(forward.z) !== 1) return steps
  const mainSteps = steps.filter(step => step.kind === 'main')
  if (!mainSteps.length) return steps
  const segmentSteps = new Map()
  for (const step of steps) {
    const list = segmentSteps.get(step.segmentId) ?? []
    list.push(step)
    segmentSteps.set(step.segmentId, list)
  }
  const end = mainSteps.at(-1).offset + mainSteps.at(-1).count - 1
  const branches = segments.filter(segment => segment.kind === 'branch').map(segment => ({
    // The branch's first approach cell is in this main-corridor column.
    column: (segment.from.x - main.from.x) * forward.x + (segment.from.z - main.from.z) * forward.z,
    steps: segmentSteps.get(segment.id) ?? []
  })).sort((a, b) => a.column - b.column)
  if (branches.some(branch => !Number.isInteger(branch.column) || branch.column < 0 || branch.column > end)) return steps
  const ordered = steps.filter(step => step.kind === 'storage')
  let nextBranch = 0
  for (let i = 0; i < mainSteps.length; i += MAIN_BATCH_STEPS) {
    const batch = mainSteps.slice(i, i + MAIN_BATCH_STEPS)
    ordered.push(...batch)
    const reached = batch.at(-1).offset + batch.at(-1).count - 1
    while (nextBranch < branches.length && branches[nextBranch].column <= reached) ordered.push(...branches[nextBranch++].steps)
  }
  // An incomplete input must never silently drop work or reinterpret a cursor.
  const spec = plan.layers?.find(row => row.id === layer)
  if (ordered.length !== steps.length) return steps
  let schedule = oreApproaches(prioritizeBranches(ordered, spec?.branchPriority), spec?.oreRoute)
  // Apply later observations in order. Each pass preserves the exact
  // prefix committed by the previous one, including the active step.
  for (const route of spec?.oreRoute?.followUps ?? []) schedule = oreApproaches(schedule, route)
  return schedule
}

function scheduleSteps (plan, layer, steps) {
  if (!plan.schedule) return steps
  if (layer != null) return progressiveLayer(plan, layer, steps)
  const byLayer = new Map()
  for (const step of steps) {
    const list = byLayer.get(step.layer) ?? []
    list.push(step)
    byLayer.set(step.layer, list)
  }
  return [...byLayer].flatMap(([id, list]) => progressiveLayer(plan, id, list))
}

module.exports = { scheduleSteps, prioritizeBranches, oreApproaches, MAIN_BATCH_STEPS }
