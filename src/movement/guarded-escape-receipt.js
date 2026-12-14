'use strict'

// Return true for a full new preview, false for normal interruption handling.
// A refused start is not an attack, a failed path search or an executed leg.
async function retryPreparedEscape ({ run, status, error, report, read, near, GuardedRouteError }) {
  const pending = run.startingEscape
  run.startingEscape = null
  const refused = run.escaping && error.code === 'NAVIGATION_CONTEXT_CHANGED'
  if (refused && pending) {
    // The attempt still consumes its original start budget, but its plan is
    // not a receipt, even if an unrelated correction lands beside the goal.
    run.lastEscapePolicy = null
    status.preparedRefusals = (status.preparedRefusals ?? 0) + 1
  }
  if (run.constrainedRequested || error.code === 'ESCAPE_START_REJECTED' || run.retryingEscape && !refused) throw error
  if (run.signal.aborted || ['DEAD', 'SESSION_CHANGED', 'SCOPE_UNKNOWN', 'INVENTORY_UNKNOWN', 'THREAT_OBSERVATION_UNKNOWN', 'TIMEOUT', 'CLEANUP_UNCONFIRMED', 'SWORD_REQUIRED', 'EQUIPMENT_UNCONFIRMED', 'START_LIMIT', 'ARRIVAL_UNCONFIRMED', 'SUPPORT_UNKNOWN', 'CONTAINER_OPEN', 'ESCAPE_PROGRESS_REPLAN'].includes(error.code)) throw error
  status.interruptions++
  status.routeInterruption ??= { code: error.code ?? 'ROUTE_INTERRUPTED', reason: String(error.message).slice(0, 500) }
  status.reason = error.message
  status.outwardCompleted = false
  report(run, 'interrupted', { code: error.code, urgent: true, threats: error.threats ?? [] })
  if (status.interruptions > 3) throw new GuardedRouteError('No safe bounded retreat remains', 'RETREAT_BLOCKED')
  if (!refused) return false
  if (!pending || run.boundedJump || status.interruptions !== 1 || status.movementStarts >= run.maxMovementStarts) throw error
  // Do not reset the damage baseline or promote outside actors to threats.
  const fresh = await read(run, { ...pending, trackEscapeIds: null, escapePath: null, preparing: true })
  checkLife(run, fresh.state, GuardedRouteError)
  if (!fresh.threats.threats.length || near(fresh.state, pending.escapeTarget)) throw error
  run.retryingEscape = pending
  return true
}

function checkRetryStart (run, state, observe, near, GuardedRouteError) {
  checkLife(run, state, GuardedRouteError)
  // Use the pre-refusal identities, not those seen for the first time
  // during the retry. Do not move if danger cleared during preview.
  const pending = run.retryingEscape
  const fresh = observe(state, run, { ...pending, trackEscapeIds: null, escapePath: null, preparing: true })
  if (!fresh.threats.threats.length || fresh.threats.threats.some(actor => pending.escapeActors.get(actor.runtimeId)?.uniqueId == null) || near(state, pending.escapeTarget)) {
    throw new GuardedRouteError('Prepared escape no longer has the same active danger', 'NAVIGATION_CONTEXT_CHANGED')
  }
}

function checkLife (run, state, GuardedRouteError) {
  if (state.lifecycle?.deathId !== run.origin.lifecycle?.deathId || state.runtimeEntityId !== run.origin.runtimeEntityId) throw new GuardedRouteError('Escape life changed', 'SESSION_CHANGED')
}

// A synchronous first-frame veto returns a failed snapshot, not a throw.
// sent is cumulative; use the per-activation queue evidence, not its count.
function acceptEscapeStart (run, activation, GuardedRouteError) {
  if (['failed', 'stopped'].includes(activation?.phase)) throw new GuardedRouteError('Escape movement was rejected at activation', 'ESCAPE_START_REJECTED')
  run.lastEscapePolicy = run.startingEscape
  run.startingEscape = null
  run.retryingEscape = null
  noteQueued(run.lastEscapePolicy, activation)
}

const sameTarget = (a, b) => ['x', 'y', 'z'].every(axis => a?.[axis] === b[axis])
function noteQueued (policy, motion) {
  if (motion?.queuedReceiptConfirmed === true && motion.queuedTick != null && motion.queuedAt >= policy.progressReplanContext.nativeNotBefore && sameTarget(motion.target, policy.escapeTarget)) policy.queued = true
}

function verifyEscapeReceipt ({ run, state, target, authoritativePose, near, newer, serverConfirmed, GuardedRouteError }) {
  const executed = run.lastEscapePolicy
  const receipt = authoritativePose(state)
  checkLife(run, state, GuardedRouteError)
  if (!executed?.queued || !sameTarget(executed.escapeTarget, target) || !serverConfirmed(state) || !receipt || !near(receipt, target) || !newer(receipt.stamp, executed.progressReplanContext.pose?.stamp)) {
    throw new GuardedRouteError('Retried escape needs a fresh received landing for this start', 'ARRIVAL_UNCONFIRMED')
  }
}

module.exports = { retryPreparedEscape, checkRetryStart, acceptEscapeStart, noteQueued, verifyEscapeReceipt }
