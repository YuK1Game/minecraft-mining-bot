'use strict'

// A schedule is part of a durable plan, not a runtime preference: cursors in
// existing plans must continue to name exactly the same step after a reload.
// New layers open twelve metres of main corridor, work its connected branches,
// then extend again. Geometry, stable step IDs and each segment's order stay put.
const MAIN_BATCH_STEPS = 4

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
  return ordered.length === steps.length ? ordered : steps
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

module.exports = { scheduleSteps, MAIN_BATCH_STEPS }
