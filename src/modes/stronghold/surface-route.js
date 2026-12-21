'use strict'

// Long travel can exhaust every local direction at a lake or a cliff and
// start over on the same bearing. On repeated failures turn across the
// obstacle, then aim past it. These are requests to the regular pathfinder,
// never waypoints to replay as inputs and never evidence of arrival.
const { observedScope } = require('../../movement/server-position-verifier')
const { flat } = require('../dragon-stronghold-navigation')
const { receipt } = require('./stand-receipt')
const blocked = new Set(['LONG_TRAVEL_BLOCKED', 'LONG_TRAVEL_NO_PROGRESS', 'LONG_TRAVEL_LEG_LIMIT'])
const radius = 0.2
const finite = p => p && [p.x, p.y, p.z].every(Number.isFinite)
const routes = new WeakMap()

function dogleg (origin, goal, side) {
  const left = flat(origin, goal)
  const dx = (goal.x - origin.x) / left, dz = (goal.z - origin.z) / left
  const offset = Math.min(96, left * 0.4) * side
  return [0.24, 0.8].map(fraction => {
    const ahead = Math.min(205, left) * fraction
    return { x: Math.round(origin.x + dx * ahead - dz * offset), z: Math.round(origin.z + dz * ahead + dx * offset) }
  })
}

function surfaceRoute (ctx, goal) {
  const scope = observedScope(ctx.runtime.mineState?.())
  if (!scope || ctx.runtime.raw()?.dimension !== 'overworld' || !ctx.shared || !finite(ctx.getFeet()) ||
      !Number.isFinite(goal?.x) || !Number.isFinite(goal?.z)) return null
  const key = JSON.stringify([scope, goal.x, goal.z])
  let state = routes.get(ctx.shared)
  if (state?.key !== key) {
    state = { key, origin: null, turns: 0, points: [] }
    routes.set(ctx.shared, state)
  }
  const here = ctx.getFeet()
  if (flat(here, goal) < 90 || (state.origin && flat(here, state.origin) > 275)) {
    state.points = []
    state.origin = null
  }
  const via = state.points[0]
  const target = via ?? goal
  const s = ctx.memory?.stronghold
  const surveyed = !via && s?.departed && s.triangulated && !s.surface && !s.portal &&
    goal.x === s.destination?.x && goal.z === s.destination?.z && !!ctx.hands?.bridge
  // Check for an actual crossing only after the walk has ceased to
  // make headway. The working pose can stop a search, not place a block.
  const clock = ctx.now ?? Date.now
  const afloat = require('./swim-shore').stalledSwim(ctx, clock)
  let best = Infinity, since = clock(), probeAt = 0, found = false
  const until = surveyed ? () => {
    const feet = ctx.getFeet(), now = clock()
    if (ctx.cancelled() || !finite(feet) || !ctx.shared.dragonSurfaceTrip) return false
    if (afloat(now, feet)) return true
    const left = flat(feet, goal)
    if (left < best - 8) { best = left; since = now }
    if (left < 90 || now - since < 70000 || now < probeAt) return false
    probeAt = now + 8000
    if (Math.abs(feet.y - Math.round(feet.y)) > 0.05 || ctx.runtime.combatOwns?.()) return false
    found = !!require('./water-crossing').crossing(ctx, goal) ||
      !!(ctx.operations.movement?.preview && require('./open-water').launch(ctx, goal))
    return found
  } : null
  const note = async out => {
    if (!out || ctx.cancelled() || routes.get(ctx.shared) !== state || observedScope(ctx.runtime.mineState()) !== scope) return
    if (out.ended === 'mine_exit') return
    const failed = out.ended === 'stalled' || out.ended === 'spent' || out.phase === 'stopped' && blocked.has(out.reason)
    const bank = found && out.ended === 'found'
    if (!failed && !via && !bank) return
    if (out.ended === 'cancelled' || out.busy) return
    if (via && out.phase === 'arrived' && out.ended === 'finished' && out.reason === 'LONG_TRAVEL_ARRIVED' &&
        out.destination?.x === target.x && out.destination?.z === target.z) {
      state.points.shift()
      if (!state.points.length) state.origin = null
      return
    }
    const p = (await receipt(ctx, scope, { radius, operationId: 'stronghold_route' }))?.feet
    if (!p || routes.get(ctx.shared) !== state) return
    if (via && flat(p, via) + radius <= 21) {
      state.points.shift()
      if (!state.points.length) state.origin = null
      return
    }
    if (!(failed || bank) || flat(p, goal) < 90) return
    // A stalled trip can be a walk back and forth on the same shore.
    // Only the already departed, surveyed journey can use a crossing.
    if (surveyed && (bank || out.ended === 'stalled' || out.ended === 'spent' || state.origin && flat(p, state.origin) <= 40)) {
      if (await require('./water-crossing').crossWater(ctx, goal, scope) ||
          await require('./open-water').enterWater(ctx, goal, scope)) {
        state.origin = null
        return true
      }
      if (ctx.cancelled() || routes.get(ctx.shared) !== state || observedScope(ctx.runtime.mineState()) !== scope) return
    }
    if (via) {
      // If this side too is impassable, return control to the direct
      // planner. A later verified stall uses the opposite side.
      state.points = []
      state.origin = p
      return
    }
    if ((!state.origin || flat(p, state.origin) > 40) && out.ended !== 'spent') {
      state.origin = p
      return
    }
    state.origin = p
    state.points = dogleg(p, goal, ++state.turns % 2 ? 1 : -1)
    const first = state.points[0]
    ctx.log?.(`要塞遠征: 同じ地帯で進めないため、(${first.x}, ${first.z}) 側から迂回します。要塞の推定地点は維持します。`)
  }
  return { target, via: !!via, note, until,
    swim: () => surveyed && require('./open-water').resumeWater(ctx, goal, scope) }
}

module.exports = { surfaceRoute }
