'use strict'

// Fire first, whatever the expedition is doing.
//
// The health wait (dragon-heal.js) steps out of fire, but only from health 12 down. While the fortress tunnel was the
// work, a ghast's fire under the Bot burned it from 19.6 to 9.4 at 1 per 0.5 s with the tunnel step still choosing its
// way, then the wait turned to the walk back to the gate, and the Bot died ten seconds after the first hit (live
// 2026-12-09 01:21:41-51 JST, nether (1946, 85, 1496), the 4th death of this shape). Every expedition step now begins
// here: a body in fire, or burning beside a fire, steps out to a safe cell (never by lava) before the work goes on.
const { inFireHazard, isOnFire, nearFire, escapeHazard } = require('./dragon-heal-escape')

async function fireGuard ({ ctx, shared, raw, host = null }) {
  const feet = ctx.getFeet?.()
  if (!feet || typeof ctx.getBlock !== 'function') return null
  const inFire = inFireHazard(ctx.getBlock, feet)
  const onFire = !inFire && isOnFire(raw, shared, host)
  if (!inFire && !(onFire && nearFire(ctx.getBlock, { x: Math.floor(feet.x), y: Math.floor(feet.y + 0.001), z: Math.floor(feet.z) }))) return null
  return escapeHazard({ ctx, shared, feet, inFire, onFire, losingHealth: false })
}

module.exports = { fireGuard }
