'use strict'

// Walking a long excavated corridor can take several attempts. A
// combat handoff is not evidence that the far branch is inaccessible.
// These observations can defer a skip, never confirm arrival or a dig.
const LIMIT = 3
const INTERRUPT_MS = 120000
const TRANSIENT = /user_behavior|combat|\[threat\]|hot_reload|input timer stalled|Server correction|terrain changed/i

function exhausted (ctx, branch, stepId, target, origin, moved) {
  if (!['MINE_ROUTE_UNKNOWN', 'MINE_ROUTE_BLOCKED', 'MINE_WALK_REFUSED'].includes(moved?.code)) return false
  const miss = branch.approachMiss?.stepId === stepId ? branch.approachMiss : { stepId, count: 0, limit: LIMIT }
  branch.approachMiss = miss
  if (miss.count >= LIMIT) return true // Includes the explicit stall release.
  if (moved.code === 'MINE_WALK_REFUSED') {
    const now = (ctx.now ?? Date.now)()
    const distance = p => p ? Math.hypot(p.x - target.x, p.z - target.z) : Infinity
    const current = distance(ctx.getFeet?.())
    const closest = Math.min(miss.closest ?? Infinity, distance(origin))
    const advanced = Number.isFinite(closest) && current <= closest - 1
    const interrupted = TRANSIENT.test(moved.detail ?? '') || ctx.runtime?.combatOwns?.() === true ||
      require('../work-danger').hostileWithin(ctx, 8)
    if (Number.isFinite(closest)) miss.closest = closest
    if (advanced) {
      miss.closest = current
      delete miss.interruptedAt
    }
    if (advanced || (interrupted && now - (miss.interruptedAt ??= now) < INTERRUPT_MS)) {
      miss.count = 0
      return false
    }
  }
  return ++miss.count >= LIMIT
}

module.exports = { exhausted, LIMIT, INTERRUPT_MS }
