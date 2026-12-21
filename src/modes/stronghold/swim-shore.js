'use strict'

const { wetColumn } = require('../../movement/water-ledges')
const { way } = require('../../movement/water-swim')
const { observedScope } = require('../../movement/server-position-verifier')
const { flat, distance } = require('../dragon-stronghold-navigation')
const { shoreStand } = require('../shore-stand')

const journeys = new WeakMap()

// The water exit belongs to the normal player controller. Offer it a
// heading only during this one scoped surface trip, never during rescue.
async function withHeading (ctx, goal, run) {
  const s = ctx.memory?.stronghold
  if (!s?.departed || !s.triangulated || s.surface || s.portal || ctx.shared?.dragonSurfaceTrip !== true ||
      goal.x !== s.destination?.x || goal.z !== s.destination?.z) return run()
  const scope = observedScope(ctx.runtime.mineState?.())
  if (!scope) return run()
  const trip = { ctx, scope, goal }
  journeys.set(ctx.shared, trip)
  try { return await run() } finally { if (journeys.get(ctx.shared) === trip) journeys.delete(ctx.shared) }
}

function forwardSwim (shared, getBlock, feet) {
  const trip = journeys.get(shared)
  if (!trip || !feet || !shared.dragonSurfaceTrip) return null
  const { ctx, scope, goal } = trip
  if (ctx.cancelled() || ctx.runtime.combatOwns?.() || observedScope(ctx.runtime.mineState()) !== scope) return null
  const raw = ctx.runtime.raw(), air = raw.breath, enemies = ctx.runtime.hostiles?.()
  if (!(raw.dimension === 'overworld' && raw.health >= 18 && air?.maximum > 0 && air.current >= 0.9 * air.maximum) ||
      !Array.isArray(enemies) || !enemies.every(e => e.alive === false || e.positionKnown !== false && e.position && distance(feet, e.position) > 12)) return null
  const left = flat(feet, goal)
  if (left < 48) return null
  return way(getBlock, feet, { range: 36, acceptShore: p => flat(p, goal) < left - 6 && shoreStand(getBlock, p) })
}

// Long travel waits for a stable planning origin. On water the body bobs
// forever. Stop that leg and let the usual water exit take the input.
function stalledSwim (ctx, clock) {
  let start = null
  return (at, feet) => {
    if (!wetColumn(ctx.getBlock, feet)) { start = null; return false }
    if (!start || flat(start, feet) >= 1.5) { start = { ...feet, at }; return false }
    return clock() - start.at >= 20000
  }
}

module.exports = { withHeading, forwardSwim, stalledSwim }
