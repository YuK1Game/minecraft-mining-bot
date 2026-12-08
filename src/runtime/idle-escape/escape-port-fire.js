'use strict'

// The first step of the idle escape when the body stands in fire: out of the fire to the nearest safe cell, before
// any escape from enemies. The enemy escape needs a standing origin the route checks accept, and a cell on fire is
// none: the Bot hit by a ghast's fireball stood in the fire it lit, with a magma cube 1.2 m off, the escape answered
// no_known_escape_origin, the defence stopped (DEFENSE_UNAVAILABLE), and health ran from 16 to 0 in nine seconds
// without a step (live 2026-12-08 04:17:55-04:18:04 JST, nether (1935, 74, 1481); the same shape 2026-12-07 03:10).
// The navigation lets only the first connector out of fire cells the body already occupies (origin-fire-escape.js).
// Cells are the expedition's own safe cells (received solid floor, two received open cells, no lava beside).
const { inFireHazard, findSafeEscapeCells } = require('../../modes/dragon-heal-escape')

async function stepOutOfFire (rt, st, initial) {
  const p = initial?.position
  if (!p || ![p.x, p.y, p.z].every(Number.isFinite) || typeof rt.host?.world?.getBlock !== 'function') return null
  const getBlock = (x, y, z) => rt.host.world.getBlock(x, y, z)
  const feet = { x: p.x, y: p.y - 1.62, z: p.z }
  if (!inFireHazard(getBlock, feet)) return null
  const cells = findSafeEscapeCells(getBlock, feet, { radius: 4, inFire: true })
  for (const cell of cells.slice(0, 6)) {
    await new Promise(resolve => setImmediate(resolve)); st.ensure(); rt.motionOrigin = rt.working()
    const target = { x: cell.x + 0.5, y: cell.y, z: cell.z + 0.5 }
    const options = { emergency: true, allowWater: false, maxDistance: 6, maxTicks: 120 }
    const preview = rt.generationMovement.preview(target, options)
    if (!preview?.ready) continue
    const stop = () => { if (st.safetyCurrent()) rt.routeMovement.stop('Fire step interrupted') }
    st.signal.addEventListener('abort', stop, { once: true })
    try {
      rt.routeMovement.start(target, options)
      for (;;) {
        await rt.delay(50, undefined, { signal: st.signal }); st.ensure()
        const motion = rt.generationMovement.snapshot()
        if (['failed', 'stopped', 'replan_required'].includes(motion.phase)) break
        if (['awaiting_server_confirmation', 'completed', 'idle'].includes(motion.phase)) {
          rt.host.log?.(`待機保護: 足元の火から (${cell.x}, ${cell.y}, ${cell.z}) へ出ました`)
          return { value: { supported: true, arrived: true, escaped: false, partialEscape: true, serverConfirmed: false, code: 'FIRE_STEP' } }
        }
      }
    } finally {
      st.signal.removeEventListener('abort', stop)
      if (st.safetyCurrent()) rt.routeMovement.stop('Fire step finished')
    }
  }
  return null
}

// A body in fire is no route origin, so the idle escape (whose first step is stepOutOfFire) is let run anyway
// (safety/escape/escape-choice.js). `state.position` is the eye.
function bodyInFire (rt, state) {
  const p = state?.position
  if (!p || ![p.x, p.y, p.z].every(Number.isFinite) || typeof rt.host?.world?.getBlock !== 'function') return false
  return inFireHazard((x, y, z) => rt.host.world.getBlock(x, y, z), { x: p.x, y: p.y - 1.62, z: p.z })
}

module.exports = { stepOutOfFire, bodyInFire }
