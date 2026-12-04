'use strict'

const model = require('./waterguard-blueprint')
const MAX_VISIT_PLACEMENTS = 128, MAX_VISIT_MS = 180000
const caches = new WeakMap()

// The first usable home uses permanent cells of the final design. Finishing
// all storage or the firing deck is not a prerequisite for diamond mining.
function coreSteps (prepared) {
  if (prepared.stage === 'starter') return prepared.steps
  if (caches.has(prepared)) return caches.get(prepared)
  const wanted = new Set()
  const add = step => {
    if (!step || wanted.has(step.id)) return
    wanted.add(step.id)
    for (const id of step.dependencies) add(prepared.byId.get(id))
  }
  for (const step of prepared.steps) {
    const c = step.component
    if (['floor', 'shell.inner', 'access.dry_shaft_collar', 'access.ladder', 'access.hatch', 'lighting.interior'].includes(c) || c === 'roof.defensive' && step.kind === 'place' || c.startsWith('entry.') && step.kind !== 'waterlog' ||
      c === 'storage' && step.storageIndex < 2 || c === 'furniture' && (step.item !== 'furnace' || step.local.x === 2)) add(step)
  }
  const result = prepared.steps.filter(step => wanted.has(step.id))
  caches.set(prepared, result)
  return result
}

function observed (getBlock, prepared) {
  const current = new Set(prepared.steps.filter(step => model.standing(step, getBlock)).map(step => step.id))
  const missing = prepared.steps.filter(step => !current.has(step.id))
  return { current, missing, unknown: prepared.cells.some(cell => getBlock(cell.position.x, cell.position.y, cell.position.z)?.known !== true),
    coreMissing: coreSteps(prepared).filter(step => !current.has(step.id)) }
}

const LEAK_RETRY_MS = 60000
const plainWater = block => block?.known === true && Array.isArray(block.extra) && !block.extra.length && /^minecraft:(?:flowing_)?water$/.test(block.name ?? '')
const floodedDryBlock = (step, getBlock) => step.kind === 'place' && step.expectedCells?.length === 1 && step.expectedCells[0].shape === 'full_block' && !step.expectedCells[0].state?.waterlogged && plainWater(getBlock(step.position.x, step.position.y, step.position.z))
const isUrgentLeak = (step, getBlock, failures = {}, now = Date.now()) => floodedDryBlock(step, getBlock) && ((failures[step.id]?.tries ?? 0) < 3 || now - (failures[step.id]?.at ?? 0) >= LEAK_RETRY_MS)

function readyWork (getBlock, prepared, sight, { coreOnly = false, failures = {}, accept = () => true, now = Date.now() } = {}) {
  const candidates = coreOnly ? sight.coreMissing : sight.missing
  // The roof's watering farthest from the collars first, so the dry cells left never become islands (waterguard-roof-order.js).
  const { roofDistances, roofRank } = require('./waterguard-roof-order')
  const roof = roofRank(roofDistances(prepared, sight))
  // Plugging an active leak (a missing dry full-block wall cell occupied by plain water, live 2026-12-04 07:30-08:36 JST,
  // (15340,81,11518)) goes ahead of ordinary waterlogging and rooftop work so flooded doors/porches recover first.
  const urgentLeak = step => isUrgentLeak(step, getBlock, failures, now)
  // Fewest tries first, then the one tried longest ago: with every step at three tries the first in order was asked
  // again without end (live 2026-11-30 05:22-05:52 JST).
  const ranked = candidates.filter(step => accept(step) && step.dependencies.every(id => sight.current.has(id)))
    .sort((a, b) => Number(urgentLeak(b)) - Number(urgentLeak(a)) || (failures[a.id]?.tries ?? 0) - (failures[b.id]?.tries ?? 0) || (failures[a.id]?.at ?? 0) - (failures[b.id]?.at ?? 0) || roof(a) - roof(b) || prepared.steps.indexOf(a) - prepared.steps.indexOf(b))
  const out = []
  for (const step of ranked) { if (model.ready(step, getBlock, { prepared })) out.push(step); if (out.length === 16) break }
  return out
}

// One budget per actual return. Staying at home cannot reset the budget on
// every tick; entering the mine or leaving the area opens the next visit.
function visitAllowed (state, { near, inMine, force = false, now = Date.now() }) {
  if (inMine || !near) { state.wasAway = true; return false }
  if (!state.visit || state.wasAway) {
    state.visit = { startedAt: now, activeMs: 0, placed: 0, exhausted: false }
    state.wasAway = false
  }
  if (force) return true
  return !state.visit.exhausted && state.visit.placed < MAX_VISIT_PLACEMENTS && state.visit.activeMs < MAX_VISIT_MS
}

function chargeVisit (state, { placed = 0, elapsed = 0 } = {}) {
  if (!state.visit) return
  state.visit.placed += placed
  state.visit.activeMs += Math.max(0, elapsed)
  state.visit.exhausted ||= state.visit.placed >= MAX_VISIT_PLACEMENTS || state.visit.activeMs >= MAX_VISIT_MS
}

module.exports = { coreSteps, observed, readyWork, visitAllowed, chargeVisit, floodedDryBlock, isUrgentLeak, MAX_VISIT_PLACEMENTS, MAX_VISIT_MS }
