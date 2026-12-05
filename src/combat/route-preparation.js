'use strict'

const { setImmediate: nextTurn } = require('node:timers/promises')
const { finitePoint: finite } = require('../common/vec3')
const copy = value => structuredClone(value)
const samePoint = (a, b) => finite(a) && finite(b) && ['x', 'y', 'z'].every(axis => a[axis] === b[axis])
const actorKey = actor => actor && JSON.stringify([String(actor.runtimeId), String(actor.uniqueId), actor.entityType, actor.dimension])

// One bounded batch spans every stance candidate, including failed previews.
// The actual native previewAsync slices its A*/physics work; yielding only
// around synchronous preview would leave one long event-loop stall per stance.
function createCombatRoutePreparation ({ requireLease, getMovement, getTarget, scopeOf, avoidance, prepare, now = () => performance.now(), yieldControl = () => nextTurn() }) {
  return function batch (context, primary = null, { maxMs = 250, validate = () => {} } = {}) {
    if (!Number.isFinite(maxMs) || maxMs <= 0) throw new TypeError('Combat route budget must be positive')
    const initial = copy(requireLease(context)), scope = scopeOf(initial), movement = getMovement()
    const expectedActor = primary ? copy(primary) : null
    const expectedAvoidance = JSON.stringify(avoidance(initial, primary)), deadline = now() + maxMs
    const stale = message => Object.assign(new Error(message), { code: 'NAVIGATION_CONTEXT_CHANGED' })
    const check = () => {
      context.signal?.throwIfAborted()
      const state = requireLease(context)
      if (getMovement() !== movement || scopeOf(state) !== scope || state.health < initial.health || !samePoint(state.position, initial.position)) throw stale('Combat route origin, life or movement owner changed')
      let actor = null
      if (expectedActor) {
        actor = getTarget(expectedActor.runtimeId)
        if (actorKey(actor) !== actorKey(expectedActor) || actor.alive !== true || actor.positionKnown !== true || !samePoint(actor.position, expectedActor.position) || actor.primed !== expectedActor.primed) throw stale('Combat approach target changed during planning')
      }
      if (JSON.stringify(avoidance(state, actor)) !== expectedAvoidance) throw stale('Combat route avoidance changed during planning')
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

module.exports = { createCombatRoutePreparation }
