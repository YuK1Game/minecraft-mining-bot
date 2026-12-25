'use strict'

const { mineSteps } = require('./mine-geometry')
const copy = value => structuredClone(value)
const fail = code => { throw Object.assign(new Error(code), { code }) }
function orderVersion (plan, layer) {
  const base = layer == null ? JSON.stringify(plan.schedule ?? {}) : plan.schedule?.[layer] ?? 'legacy'
  const orders = (plan.layers ?? []).filter(l => (layer == null || l.id === layer) && (l.branchPriority?.length || l.oreRoute))
  return orders.length ? JSON.stringify([base, ...orders.map(l => l.oreRoute ? [l.id, l.branchPriority, l.oreRoute] : [l.id, l.branchPriority])]) : base
}
function nextOpenCursor (cursor, blocked) {
  for (;;) {
    const span = blocked?.find(entry => entry.fromCursor <= cursor && entry.toCursor > cursor)
    if (!span) return cursor
    cursor = span.toCursor
  }
}

function mineWorldScope (state) {
  if (typeof state?.profile !== 'string' || !state.profile || state.realm?.id == null || !String(state.realm.id) || state.dimension !== 'overworld') return null
  const seed = state.worldSeed ?? state.seed
  return { profile: state.profile, realmId: String(state.realm.id), dimension: state.dimension, ...(seed == null ? {} : { worldSeed: String(seed) }) }
}
function mineLiveScope (state) {
  const world = mineWorldScope(state), life = state?.lifecycle?.deathId ?? state?.deathId
  if (!world || state.phase !== 'spawned' || state.dead || state.isDead || state.spawnPending || state.lifecycle?.dead || !(state.health > 0) || !state.connectionId || !state.startedAt || !/^[1-9]\d*$/.test(String(state.runtimeEntityId ?? '')) || !Number.isSafeInteger(life) || life < 0) return null
  return JSON.stringify([world.profile, world.realmId, world.dimension, world.worldSeed ?? null, state.connectionId, state.startedAt, String(state.runtimeEntityId), life])
}
function sameWorld (a, b) { return !!a && !!b && a.profile === b.profile && a.realmId === b.realmId && a.dimension === b.dimension && (a.worldSeed ?? null) === (b.worldSeed ?? null) }

function createMineState (plan, { layer = null } = {}) {
  if (!plan?.id || !plan.scope) fail('MINE_PLAN_INVALID')
  return { version: 1, planId: plan.id, scope: copy(plan.scope), layer, orderVersion: orderVersion(plan, layer), cursor: 0, confirmedSteps: 0, stepCount: mineSteps(plan, { layer }).length, status: 'planned', needsRevalidation: true, receipts: [], blocked: [] }
}

// A saved cursor describes work history. It never certifies current air,
// footing, light, chest contents, or the safety of a resumed route.
function resumeMineState (saved, { plan, scope } = {}) {
  if (!saved || saved.version !== 1 || saved.planId !== plan?.id || !sameWorld(saved.scope, scope) || !sameWorld(plan.scope, scope)) fail('MINE_STATE_SCOPE_MISMATCH')
  const steps = mineSteps(plan, { layer: saved.layer ?? null })
  if (!Number.isInteger(saved.cursor) || saved.cursor < 0 || saved.cursor > steps.length || saved.stepCount !== steps.length) fail('MINE_STATE_INVALID')
  if ((saved.orderVersion ?? (saved.layer == null ? '{}' : 'legacy')) !== orderVersion(plan, saved.layer ?? null)) fail('MINE_STATE_ORDER_CHANGED')
  if (saved.blocked != null && (!Array.isArray(saved.blocked) || saved.blocked.some(span => !Number.isInteger(span.fromCursor) || !Number.isInteger(span.toCursor) || span.fromCursor < 0 || span.toCursor <= span.fromCursor || span.toCursor > steps.length))) fail('MINE_STATE_INVALID')
  return { ...copy(saved), needsRevalidation: true, liveScope: null, receipts: [] }
}

function extendMineProgress (progress, { previous, plan } = {}) {
  if (!previous?.id || previous.id !== plan?.id || !sameWorld(previous.scope, plan.scope) || !previous.layers?.length || plan.layers?.length !== previous.layers.length + 1) fail('MINE_EXTENSION_STATE_INVALID')
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
  const oldIds = new Set(previous.layers.map(layer => layer.id)), added = plan.layers.filter(layer => !oldIds.has(layer.id))
  if (added.length !== 1 || progress?.[added[0].id]) fail('MINE_EXTENSION_STATE_INVALID')
  const existing = value => value.filter(entry => oldIds.has(entry.layer))
  const fixedShaft = ({ bottomY, landings, ...fixed }) => fixed
  if (!same(previous.site, plan.site) || !same(previous.layers, plan.layers.filter(layer => oldIds.has(layer.id))) || !same(previous.segments, existing(plan.segments)) || !same(previous.storage, existing(plan.storage)) || !same(fixedShaft(previous.shaft), fixedShaft(plan.shaft)) || !same(previous.shaft.landings, existing(plan.shaft.landings)) || previous.layers.some(layer => orderVersion(previous, layer.id) !== orderVersion(plan, layer.id))) fail('MINE_EXTENSION_MOVED_EXISTING_WORK')
  // Validate the saved upper cursor without minting new upper receipts or
  // changing its confirmed work count. Only the newly added layer starts at 0.
  for (const layer of previous.layers) resumeMineState(progress[layer.id], { plan: previous, scope: previous.scope })
  return { ...copy(progress), [added[0].id]: createMineState(plan, { layer: added[0].id }) }
}

function advanceMineState (state, receipt, { step, liveScope, plan = null } = {}) {
  if (state?.version !== 1 || !liveScope || typeof liveScope !== 'string' || receipt?.liveScope !== liveScope || receipt?.planId !== state.planId || receipt?.stepId !== step?.id || receipt?.serverConfirmed !== true || receipt.receivedAir !== true || receipt.walkConfirmed !== true || receipt.finishConfirmed !== true) fail('MINE_RECEIPT_UNCONFIRMED')
  if (!Number.isInteger(state.cursor) || state.cursor < 0 || state.cursor >= state.stepCount || state.layer != null && state.layer !== step.layer) fail('MINE_PROGRESS_INVALID')
  if (!plan || plan.id !== state.planId || mineSteps(plan, { layer: state.layer })[state.cursor]?.id !== step.id) fail('MINE_STEP_OUT_OF_ORDER')
  // The executor must name its observed cursor even when it already holds the
  // compact next step, so retries cannot spend the same receipt twice.
  if (receipt.cursor !== state.cursor) fail('MINE_STEP_OUT_OF_ORDER')
  const cursor = nextOpenCursor(state.cursor + 1, state.blocked)
  return { ...state, cursor, confirmedSteps: (state.confirmedSteps ?? 0) + 1, status: cursor === state.stepCount ? (state.blocked?.length ? 'partial' : 'completed') : 'building', needsRevalidation: false, liveScope,
    receipts: [...(state.receipts ?? []).slice(-7), { stepId: step.id, cursor: state.cursor, liveScope, serverConfirmed: true, receivedAir: true, walkConfirmed: true, finishConfirmed: true,
      ...(receipt.evidence?.retainedTorchSupport ? { retainedTorchSupport: copy(receipt.evidence.retainedTorchSupport) } : {}) }] }
}

// A branch is passed by for one of two reasons: its plan left the step out (plan.closed, mine-plan.js), or
// three attempts at it failed. Nothing else moves the cursor without a receipt.
function skipMineSegment (state, { segmentId, code, plan, liveScope, attempts = 0 } = {}) {
  const steps = mineSteps(plan, { layer: state.layer }), current = steps[state.cursor]
  const planned = !!current && plan.closed?.includes(current.id) === true
  if (plan.id !== state.planId || !liveScope || !Number.isInteger(attempts) || !planned && attempts < 3 || current?.segmentId !== segmentId || !['branch', 'main'].includes(current.kind) || typeof code !== 'string' || !code) fail('MINE_SEGMENT_SKIP_DENIED')
  // Progressive mains are interleaved with branches. Record every remaining
  // span of this segment, so later receipts never reopen a sealed main.
  const spans = []
  for (let index = state.cursor; index < steps.length; index++) {
    if (steps[index].segmentId !== segmentId) continue
    const fromCursor = index
    while (steps[index + 1]?.segmentId === segmentId) index++
    spans.push({ segmentId, code, attempts, ...(planned ? { planned: true } : {}), fromCursor, toCursor: index + 1, liveScope })
  }
  const blocked = [...(state.blocked ?? []), ...spans]
  let cursor = nextOpenCursor(state.cursor, blocked)
  // A shortened main can leave dozens of inaccessible branches. Keep one
  // span per segment but settle the contiguous, explicitly closed work in
  // the same checkpoint. Never infer a closure from a nearby hazard.
  if (planned && code === 'MINE_PLANNED_HAZARD') {
    const closed = new Set(plan.closed)
    while (cursor < steps.length && closed.has(steps[cursor].id) && ['branch', 'main'].includes(steps[cursor].kind)) {
      const fromCursor = cursor, id = steps[cursor].segmentId
      do { cursor++ } while (cursor < steps.length && steps[cursor].segmentId === id && closed.has(steps[cursor].id))
      blocked.push({ segmentId: id, code, attempts: 0, planned: true, fromCursor, toCursor: cursor, liveScope })
      cursor = nextOpenCursor(cursor, blocked)
    }
  }
  return { ...state, cursor, status: cursor === state.stepCount ? 'partial' : 'building', needsRevalidation: true, liveScope,
    blocked }
}

module.exports = { mineWorldScope, mineLiveScope, sameWorld, createMineState, resumeMineState, advanceMineState, skipMineSegment, extendMineProgress }
