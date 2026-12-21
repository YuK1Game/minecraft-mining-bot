'use strict'

// Long travel can exhaust every local direction at a lake or a cliff and
// start over on the same bearing. On repeated failures turn across the
// obstacle, then aim past it. These are requests to the regular pathfinder,
// never waypoints to replay as inputs and never evidence of arrival.
const { observedScope } = require('../../movement/server-position-verifier')
const { flat, distance } = require('../dragon-stronghold-navigation')
const blocked = new Set(['LONG_TRAVEL_BLOCKED', 'LONG_TRAVEL_NO_PROGRESS', 'LONG_TRAVEL_LEG_LIMIT'])
const radius = 0.2
const finite = p => p && [p.x, p.y, p.z].every(Number.isFinite)
const routes = new WeakMap()

async function witness (ctx, scope) {
  const at = ctx.getFeet()
  if (!finite(at) || !scope || ctx.cancelled() || !ctx.runtime.mineConfirmPosition) return null
  const point = { ...at }, start = Date.now()
  let proof
  try {
    proof = await ctx.runtime.mineConfirmPosition(point, { radius, signal: ctx.signal, operationId: 'stronghold_route' })
  } catch { return null }
  const now = Date.now(), feet = ctx.getFeet()
  if (ctx.cancelled() || observedScope(ctx.runtime.mineState()) !== scope || proof?.scope !== scope ||
      proof.serverConfirmed !== true || proof.kind !== 'server_position_volume' || proof.radius !== radius ||
      typeof proof.requestId !== 'string' || !proof.requestId ||
      !Number.isFinite(proof.receivedAt) || proof.receivedAt < start || proof.receivedAt > now ||
      now - proof.receivedAt > 1500 || !finite(feet) || !finite(proof.feet) ||
      distance(point, proof.feet) > 0.015 || distance(feet, point) > 0.045) return null
  return proof.feet
}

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
  const note = async out => {
    if (!out || ctx.cancelled() || routes.get(ctx.shared) !== state || observedScope(ctx.runtime.mineState()) !== scope) return
    if (out.ended === 'mine_exit') return
    const failed = out.ended === 'stalled' || out.ended === 'spent' || out.phase === 'stopped' && blocked.has(out.reason)
    if (!failed && !via) return
    if (out.ended === 'cancelled' || out.busy) return
    if (via && out.phase === 'arrived' && out.ended === 'finished' && out.reason === 'LONG_TRAVEL_ARRIVED' &&
        out.destination?.x === target.x && out.destination?.z === target.z) {
      state.points.shift()
      if (!state.points.length) state.origin = null
      return
    }
    const p = await witness(ctx, scope)
    if (!p || routes.get(ctx.shared) !== state) return
    if (via && flat(p, via) + radius <= 21) {
      state.points.shift()
      if (!state.points.length) state.origin = null
      return
    }
    if (!failed || flat(p, goal) < 90) return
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
  return { target, via: !!via, note }
}

module.exports = { surfaceRoute }
