'use strict'

// Neutral idle frames keep the player floating in water or sneaking on a ladder
// while airborne so mid-ladder stops and placements never slide down between operations.
//
// The hold on a ladder ends. Between operations it is a pause of seconds; one that goes on for HOLD_MS is no pause:
// the Bot hung on the shaft ladder's last rung, two blocks over the floor, sneaking, for fifteen minutes, every way out
// planned from a cell that is no stand refused (live 2026-12-06 02:59-03:14 JST, (15360,-53,11501)). After HOLD_MS the
// sneak is let go when the fall below the ladder is at most SAFE_DROP blocks onto received ground: the body slides
// down the rungs and stands on the floor, and the next plan starts from there.
const HOLD_MS = 30000, SAFE_DROP = 3
// Only one unbroken idle hold counts: frames of an operation between (a climb, a placement) or a move start it again.
const GAP_MS = 1000
const hold = { key: null, since: 0, last: 0, free: null }

const LIQUID = /^minecraft:(?:flowing_)?(?:lava|water)$/
// The fall from the lowest rung of this ladder down to received ground: blocks of air under the ladder, or null when
// the ground is not received, is liquid, or is further than SAFE_DROP.
function dropBelow (world, x, y, z) {
  let cell = y
  for (let n = 0; n < 128; n++, cell--) {
    const b = world.getBlock(x, cell, z)
    if (b?.name !== 'minecraft:ladder') break
  }
  let air = 0
  for (; air <= SAFE_DROP; air++, cell--) {
    const b = world.getBlock(x, cell, z)
    if (b?.known === false || !b?.name) return null
    if (LIQUID.test(b.name)) return null
    if (b.name === 'minecraft:air' || b.name === 'minecraft:cave_air') continue
    return b.boundingBox === 'empty' ? null : air
  }
  return null
}

function idleFrameControls (physicsState, world, floating, { now = Date.now } = {}) {
  const fp = physicsState.position
  const x = Math.floor(fp.x), y = Math.floor(fp.y + 1e-4), z = Math.floor(fp.z)
  let onLadder = !floating && !physicsState.onGround && world.getBlock(x, y, z)?.name === 'minecraft:ladder'
  if (onLadder) {
    const key = `${x},${y},${z}`, column = `${x},${z}`, at = now()
    const unbroken = at - hold.last <= GAP_MS
    hold.last = at
    // Let go, the slide down the same column goes on to the floor.
    if (unbroken && hold.free === column) onLadder = false
    else {
      hold.free = null
      if (hold.key !== key || !unbroken) { hold.key = key; hold.since = at }
      if (at - hold.since >= HOLD_MS && dropBelow(world, x, y, z) != null) { hold.free = column; onLadder = false }
    }
  } else if (!floating && physicsState.onGround) { hold.key = null; hold.free = null }
  const wasJumping = physicsState.controls?.jump === true
  const wasSneaking = physicsState.controls?.sneak === true
  const controls = onLadder ? { sneak: true } : { jump: !!floating }
  const inputFlags = [
    ...(floating ? ['jumping', 'want_up', ...(!wasJumping ? ['start_jumping'] : [])] : []),
    ...(onLadder
      ? ['sneaking', 'sneak_down', ...(!wasSneaking ? ['start_sneaking'] : [])]
      : wasSneaking ? ['stop_sneaking'] : [])
  ]
  return { controls, inputFlags }
}

module.exports = { idleFrameControls, HOLD_MS, SAFE_DROP }
