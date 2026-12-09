'use strict'

const { setImmediate: nextTurn } = require('node:timers/promises')
const { finitePoint: finite } = require('../common/vec3')
const copy = value => structuredClone(value)
const actorKey = actor => actor && JSON.stringify([String(actor.runtimeId), String(actor.uniqueId), actor.entityType, actor.dimension])
// A moving body is planned around where it was when the batch began, while it has not moved DRIFT_M since. Exact
// positions were asked: a walking creeper (about 0.25 m a tick) moved within every plan, and each retreat ended
// 「Combat approach target changed during planning」 (19 times in 100 s, then a zombie and the creeper killed the
// Bot in the mine, live 2026-12-08 17:30:31-17:32:16 JST, (15304, -20, 11442)). The same for the other bodies the
// route keeps clear of.
// 1.5 m since 2026-12-09 00:15-00:17 JST: two skeletons strafing 2-5 m off ended 6 of 12 approaches 「Combat route
// avoidance changed during planning」 / 「Combat approach target changed during planning」 and their arrows killed
// the Bot south-east of the house (15341, 71, 11521); a strafing archer moves more than 0.75 m in one plan.
const DRIFT_M = 1.5
// The Bot's own body: half a block, so a step to the next cell (or a fall) still plans again.
const ORIGIN_DRIFT_M = 0.5
const near = (a, b, m = DRIFT_M) => finite(a) && finite(b) && Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) <= m
function sameAvoidance (a, b) {
  if (!Array.isArray(a) || !Array.isArray(b)) return JSON.stringify(a) === JSON.stringify(b)
  if (a.length !== b.length) return false
  return a.every((circle, i) => {
    const other = b[i]
    const { position: p, ...rest } = circle ?? {}, { position: q, ...restOther } = other ?? {}
    if (JSON.stringify(rest) !== JSON.stringify(restOther)) return false
    return p === q || near(p, q)
  })
}

// One bounded batch spans every stance candidate, including failed previews.
// The actual native previewAsync slices its A*/physics work; yielding only
// around synchronous preview would leave one long event-loop stall per stance.
function createCombatRoutePreparation ({ requireLease, getMovement, getTarget, scopeOf, avoidance, prepare, now = () => performance.now(), yieldControl = () => nextTurn() }) {
  return function batch (context, primary = null, { maxMs = 250, validate = () => {} } = {}) {
    if (!Number.isFinite(maxMs) || maxMs <= 0) throw new TypeError('Combat route budget must be positive')
    const initial = copy(requireLease(context)), scope = scopeOf(initial), movement = getMovement()
    const expectedActor = primary ? copy(primary) : null
    const expectedAvoidance = copy(avoidance(initial, primary)), deadline = now() + maxMs
    const stale = message => Object.assign(new Error(message), { code: 'NAVIGATION_CONTEXT_CHANGED' })
    const check = () => {
      context.signal?.throwIfAborted()
      const state = requireLease(context)
      // A hit during planning is not a new origin: the life is the scope's (deathId), and an arrow's knockback moves the
      // body less than ORIGIN_DRIFT_M. Both started every plan again: under three skeletons the approach ended
      // 「Combat route origin, life or movement owner changed」 12 times in 7 min and reached one of them once, while
      // their arrows took the Bot from 19.6 to 10.1 (live 2026-12-09 16:29-16:36 JST, south of the outer door).
      if (getMovement() !== movement || scopeOf(state) !== scope || !near(state.position, initial.position, ORIGIN_DRIFT_M)) throw stale('Combat route origin, life or movement owner changed')
      let actor = null
      if (expectedActor) {
        actor = getTarget(expectedActor.runtimeId)
        if (actorKey(actor) !== actorKey(expectedActor) || actor.alive !== true || actor.positionKnown !== true || !near(actor.position, expectedActor.position) || actor.primed !== expectedActor.primed) throw stale('Combat approach target changed during planning')
      }
      if (!sameAvoidance(avoidance(state, actor), expectedAvoidance)) throw stale('Combat route avoidance changed during planning')
      validate(state)
      if (now() >= deadline) throw Object.assign(new Error('Combat route candidate time budget exhausted'), { code: 'COMBAT_ROUTE_BUDGET' })
      return true
    }
    async function preview (target, options = {}) {
      check()
      if (typeof movement?.previewAsync !== 'function') throw new Error('Combat movement requires cooperative native planning')
      // A cache hit can resolve without yielding. Release the event loop between
      // candidates as well, then recheck actors/ownership before starting work.
      await yieldControl(); check(); prepare()
      const callerCheck = options.check
      const result = await movement.previewAsync(target, { ...options, signal: context.signal, check: () => {
        check()
        const value = callerCheck?.()
        if (value === false || value?.then) throw stale('Combat route caller rejected the planning context')
        return true
      } })
      check()
      return result
    }
    return { preview, check }
  }
}

module.exports = { createCombatRoutePreparation, sameAvoidance, DRIFT_M, ORIGIN_DRIFT_M }
