'use strict'

// Before a crossing of the waterguard's doors, the working position must be the Bot's real one. Coming home, the
// prediction stood in the outer door's cell while the server's last word put the Bot outside, 2-3 blocks away, and
// every crossing planned from the door cell failed (live 2026-12-04 12:26-12:46 and 13:44-13:48 JST, prediction
// (15341.4, 79, 11519.5), received (15343.6, 79, 11522.0) and (15339.5, 75.2, 11523.9)). Both places have a floor,
// so the move-origin check (which looks only where one has none) never asked. Here a gap of a block or more is
// always put to the server: when only the received position is confirmed, the disproved prediction is dropped.
const { reconcileMoveOrigin } = require('../../movement/move-origin')

const EYE = 1.62
const feet = p => p && ['x', 'y', 'z'].every(k => Number.isFinite(p[k])) ? { x: p.x, y: p.y - EYE, z: p.z } : null

function crossingOriginGap (state) {
  const working = feet(state?.position), received = feet(state?.rawServerPosition)
  if (!working || !received || state.positionServerConfirmed !== false) return null
  const apart = Math.hypot(working.x - received.x, working.y - received.y, working.z - received.z)
  return apart >= 1 ? apart : null
}

async function reconcileCrossingOrigin (runtime, { log = () => {}, now = Date.now() } = {}) {
  if (typeof runtime?.mineState !== 'function' || typeof runtime.mineConfirmPosition !== 'function' || typeof runtime.discardPrediction !== 'function') return { checked: false }
  let state
  try { state = runtime.mineState() } catch { return { checked: false } }
  if (crossingOriginGap(state) == null) return { checked: false }
  return reconcileMoveOrigin({ state, now, confirm: (at, options) => runtime.mineConfirmPosition(at, options), discardPrediction: runtime.discardPrediction, hasSupport: () => false, log })
}

module.exports = { crossingOriginGap, reconcileCrossingOrigin }
