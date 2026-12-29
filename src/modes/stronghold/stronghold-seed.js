'use strict'

// Grid candidates for ordinary strongholds from the seed alone (Bedrock: 200x200-chunk grid cells, centre
// a = 200g + 100, position a - 50 + nextInt(100), generated when nextFloat() < 0.25; salt 97858791). Same constants
// as /mnt/project-files/seed-tools/bedrock-structures.js. The three village strongholds and individual portal
// rooms are modelled separately in frame-search.js with the local biome and layout generator.
//
// A prediction is only a travel goal. A portal requires a complete
// ring of frames in the terrain received from the server.
const { MT, low32 } = require('../nether/fortress-seed')

const NEAR_ORIGIN = 1500

function gridStronghold (low, gx, gz) {
  const a = 200 * gx + 100, b = 200 * gz + 100
  const mt = new MT((Math.imul(a, -1683231919) + Math.imul(b, -1100435783) + low + 97858791) | 0)
  const cx = a - 50 + mt.int(100), cz = b - 50 + mt.int(100)
  return { cx, cz, ok: mt.float() < 0.25 }
}

// Overworld block coordinates of the predicted strongholds nearest to `at`, nearest first.
function predictedStrongholds (seed, at, count = 3) {
  if (!Number.isFinite(at?.x) || !Number.isFinite(at?.z)) return []
  if (typeof seed !== 'bigint' && !Number.isSafeInteger(seed) &&
      !(typeof seed === 'string' && /^-?\d{1,20}$/.test(seed))) return []
  let low
  try { low = low32(seed) } catch { return [] }
  const gx0 = Math.floor(Math.floor(at.x / 16) / 200), gz0 = Math.floor(Math.floor(at.z / 16) / 200)
  const found = []
  for (let gx = gx0 - 3; gx <= gx0 + 3; gx++) for (let gz = gz0 - 3; gz <= gz0 + 3; gz++) {
    const r = gridStronghold(low, gx, gz)
    const p = { x: r.cx * 16 + 8, z: r.cz * 16 + 8 }
    if (r.ok && Math.hypot(p.x, p.z) > NEAR_ORIGIN) found.push(p)
  }
  return found.sort((a, b) => Math.hypot(a.x - at.x, a.z - at.z) - Math.hypot(b.x - at.x, b.z - at.z)).slice(0, count)
}

const TRIES = 6, GAIN_M = 16, MOVED_M = 4, STILL_TRIES = 18

// Count completed travel attempts, never survey batches. Several short swims
// can add up to one successful leg. A different target starts a fresh budget.
function makingProgress (s, feet, goal) {
  const left = Math.hypot(goal.x - feet.x, goal.z - feet.z)
  let leg = s.surveyTravel
  if (!leg || leg.x !== goal.x || leg.z !== goal.z || left <= leg.best - GAIN_M) {
    leg = s.surveyTravel = { x: goal.x, z: goal.z, best: left, misses: 0, still: 0 }
  } else if (Math.hypot(feet.x - leg.feet.x, feet.z - leg.feet.z) >= MOVED_M) {
    leg.misses++
    leg.still = 0
  } else leg.still++
  leg.feet = { x: feet.x, z: feet.z }
  return leg.misses < TRIES && leg.still < STILL_TRIES
}

// A single legacy bearing only marked a temporary waypoint for a second
// throw. Keep completed estimates, including records predating the flags.
function savedEstimate (s) {
  return !s.rays?.length || s.triangulated ? s.destination : null
}

// A seed candidate, an adjacent survey or a saved complete estimate can
// guide local supplies. None of these is evidence of a portal.
function fieldTarget (s) {
  if (!s || s.surface || s.portal) return null
  const point = s.frameSearch?.point ?? (s.triangulated ? s.destination : null) ??
    (s.seedDone === 'given-up' ? null : s.seedGuess)
  return Number.isFinite(point?.x) && Number.isFinite(point?.z) ? point : null
}

function travelGoal (s, goal) {
  if (!s?.departed || s.surface || s.portal || !Number.isFinite(goal?.x) || !Number.isFinite(goal?.z)) return false
  const target = fieldTarget(s)
  return !!(s.kitReady || s.triangulated) && target?.x === goal.x && target?.z === goal.z
}

module.exports = { predictedStrongholds, gridStronghold, makingProgress, savedEstimate, fieldTarget, travelGoal, TRIES, STILL_TRIES }
