'use strict'

// Player mode: from under ground to the open sky, the cheapest way first
// (shared by the recovery, the trip to the base and the search for food).
// 1. the tunnel it dug itself, on foot (player-tunnel-exit.js);
// 2. a walk to the open sky where one exists: under an overhang, at a cave's
//    mouth (player-sky-walk.js);
// 3. straight up by mining and the pillar step (player-climb.js), moving
//    sideways under water, gravel or leaves (player-climb-side.js). That climb
//    ends where it has come out of the ground and a walk leads to the sky;
//    the walk is taken then. Only when that walk fails does the climb go on
//    to the ground overhead, as it did before.
// 4. a stair mined to the nearest ground under the open sky, when the climb
//    ended for a reason of its own (nothing to stack, no pillar step, rock it
//    may not mine): player-stair-out.js, the shared way that digs and stacks.
const { walkOut } = require('./player-tunnel-exit')
const { skyWay, walkToSky } = require('./player-sky-walk')
const { climbOut } = require('./player-climb')
const { sidestep } = require('./player-climb-side')
const { stairOut } = require('./player-stair-out')

// ports: the scaffold's hands. `sky()`: whether the Bot stands under the open sky now.
// `build`: the way that digs and stacks (player-build-walk.js), for the stair.
// `dry`: optional async step to leave water onto a dry ledge before climbing.
// `force`: true when known to be deep underground even if an overhead cave ceiling is unreceived.
// `minY`: with `force`, the lowest height that can be the surface. On the floor of a ravine 70 high everything received
// over the head is open: it was taken for the open sky at y 10, and the trip to the gate at y 110 went round in the
// cave (live 2027-01-01 01:58-02:05 JST, (11,10,17)). Lower than this no walk, tunnel or stair ends the rise.
const DEEP_Y = 32
const SIDESTEP_REASONS = /^(?:CANNOT_MINE|LEAVES_ABOVE|UNKNOWN_ABOVE|MINE_FAILED|PILLAR_)/
async function riseToSky ({ ports, floors = [], log = () => {}, aborted = () => false, sky = () => false, sleep, build = null, dry = null, force = false, minY = force ? DEEP_Y : -Infinity }) {
  const low = () => { const y = ports.feet?.()?.y; return Number.isFinite(y) && y < minY }
  if (typeof dry === 'function' && !aborted()) { try { await dry() } catch {} }
  if (aborted()) return { ok: false, reason: 'INTERRUPTED' }
  const walked = await walkOut({ ports, floors, log, aborted, open: sky })
  if (walked.ok && sky() && !low()) return { ok: true, steps: 0, walked: walked.walked }
  const onFoot = () => walkToSky({ ports, log, aborted, minY }), wayOut = () => skyWay({ block: ports.block, feet: ports.feet(), minY }).ready
  if (!aborted()) { const foot = await onFoot(); if (foot.ok && sky() && !low()) return { ok: true, steps: 0, walked: foot.walked } }
  if (aborted()) return { ok: false, reason: 'INTERRUPTED' }
  const surfaced = () => force && !low() && sky()
  const climb = extra => climbOut({ ports, log, aborted, force: force && low(), ...(sleep ? { sleep } : {}), ...extra })
  let out = await climb({ wayOut })
  for (let i = 0; i < 3 && !out.ok && SIDESTEP_REASONS.test(out.reason ?? '') && !aborted(); i++) {
    if (out.reason === 'PILLAR_ASCENT_POSITION_UNCONFIRMED' && build && ports.placeStep) break
    // Out under a tree's crown: that is the surface. With `force` the next climb stacked 96 blocks into the open air
    // (live 2027-01-01 02:24-02:26 JST, LEAVES_ABOVE at y 104, then up to y 200).
    if (surfaced()) return { ...out, ok: true, reason: null }
    if (!(await sidestep({ ports, log, aborted })).ok) break
    if (surfaced()) return { ...out, ok: true, reason: null }
    out = await climb({ wayOut })
  }
  if (out.ok && out.walkable && !(await onFoot()).ok && !aborted()) out = await climb({})
  const feetY = ports.feet?.()?.y
  const deep = force === true || (Number.isFinite(feetY) && feetY < 32)
  if (!out.ok && build && !aborted() && (!sky() || deep) && !/INTERRUPTED/.test(out.reason ?? '') && (out.reason !== 'NOT_UNDER_COVER' || low())) {
    const stair = await stairOut({ ports, build, log, aborted, allowClimb: deep, minY,
      sideSteps: out.reason === 'PILLAR_ASCENT_POSITION_UNCONFIRMED' && typeof ports.placeStep === 'function' })
    if (stair.ok) return { ...stair, steps: out.steps ?? 0, walked: stair.steps }
  }
  return out
}

module.exports = { riseToSky }
