'use strict'

// Where the nearest stronghold should be, from the world seed alone (Bedrock: 200x200-chunk grid cells, centre
// a = 200g + 100, position a - 50 + nextInt(100), generated when nextFloat() < 0.25; salt 97858791). Same constants
// as /mnt/project-files/seed-tools/bedrock-structures.js. The three strongholds placed under villages near the world
// origin need the biomes and are not predicted; a guess there is not given.
//
// A guess to walk toward before the eyes are thrown: walking blind on one eye a 96 m leg spent an eye on every leg
// (dragon-stronghold.js `throwEye`, one in five breaks), and the eyes are made from blaze rods and pearls, the
// scarcest things of the run. Near the guess one throw says whether it is under the feet. Never a find: the
// stronghold counts only once its portal frames are received.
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
  if (seed == null || !Number.isFinite(at?.x) || !Number.isFinite(at?.z)) return []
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

const REACHED_M = 48, TRIES = 6, GAIN_M = 16

// The seed guess to walk to before any eye is thrown, or null once it is reached, given up or unknown. `s` is the
// stronghold record: a walk that brought the Bot no GAIN_M nearer counts as a miss, and TRIES misses give the guess
// up for the eyes. A ray already thrown wins over the guess.
function seedLeg (s, feet, seed) {
  if (!s || !feet || s.rays?.length || s.surface || s.portal) return null
  const guess = s.seedGuess ?? (s.seedGuess = predictedStrongholds(seed, feet, 1)[0] ?? null)
  if (!guess || s.seedDone) return null
  const left = Math.hypot(guess.x - feet.x, guess.z - feet.z)
  if (left <= REACHED_M) { s.seedDone = 'reached'; return null }
  if (s.seedLeft != null && left > s.seedLeft - GAIN_M) s.seedMisses = (s.seedMisses ?? 0) + 1
  else s.seedMisses = 0
  s.seedLeft = left
  if (s.seedMisses >= TRIES) { s.seedDone = 'given-up'; return null }
  return guess
}

module.exports = { predictedStrongholds, gridStronghold, seedLeg, REACHED_M, TRIES }
