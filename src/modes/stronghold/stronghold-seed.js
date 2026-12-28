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

const REACHED_M = 48, TRIES = 6, GAIN_M = 16, AGREE_DEG = 5, MOVED_M = 4, STILL_TRIES = 18
// With the eyes down to what the portal may need (twelve frames), a guess the last eye agreed with is not given up for
// another throw: it is taken up again after RETRY_MS. Each stall that gave the guess up cost an eye for the ray that
// took it up again, and the eyes could fall under the portal's need 3.7 km from the blaze powder at home.
const KEEP_EYES = 12, RETRY_MS = 2 * 60000

// Whether the last eye thrown flew toward the guess (within AGREE_DEG). A throw made on a stall said the same as the
// seed (live 2026-12-12 02:17 JST, snow at (16771, 12743): the eye flew 33.85 deg east of south, the guess lay at
// 33.89), yet the guess was dropped for 96 m eye legs, one eye each, 2,100 m short of it.
function agrees (ray, guess) {
  if (!ray || !guess) return false
  const gx = guess.x - ray.x, gz = guess.z - ray.z, len = Math.hypot(gx, gz)
  if (!(len > 0)) return false
  const cos = (gx * ray.dx + gz * ray.dz) / len
  return cos >= Math.cos(AGREE_DEG * Math.PI / 180)
}

// The seed guess to walk to, or null once it is reached, given up or unknown. `s` is the stronghold record: a walk
// that brought the Bot no GAIN_M nearer counts as a miss (not when the Bot did not move at all: a stall is not the
// guess's fault, though STILL_TRIES of them in a row also give it up), and TRIES misses give the guess up for the eyes. A ray thrown wins over the guess unless it agrees
// with it; each newly agreeing ray takes the guess up again once.
function seedLeg (s, feet, seed, { eyes = Infinity, now = Date.now() } = {}) {
  if (!s || !feet || s.surface || s.portal) return null
  const guess = s.seedGuess ?? (s.seedGuess = predictedStrongholds(seed, feet, 1)[0] ?? null)
  if (!guess) return null
  const left = Math.hypot(guess.x - feet.x, guess.z - feet.z)
  // The grid omits village strongholds around spawn. Check the bearing
  // before committing to a trip longer than the entire omitted region.
  // Keep twelve eyes for frames and allow a second observation.
  if (s.departed && s.kitReady && !s.rays?.length && !s.seedFeet && !s.seedDone &&
      Number.isFinite(eyes) && eyes >= KEEP_EYES + 2 && Math.hypot(feet.x, feet.z) <= NEAR_ORIGIN &&
      left > 2 * NEAR_ORIGIN) return null
  if (s.rays?.length) {
    if (s.triangulated || !agrees(s.rays.at(-1), guess)) return null
    if ((s.seedAgreed ?? 0) < s.rays.length && s.seedDone !== 'reached') { s.seedAgreed = s.rays.length; s.seedDone = null; s.seedMisses = 0; s.seedStill = 0; s.seedLeft = null }
  }
  if (s.seedDone === 'given-up' && holding(s, guess, eyes) && now - (s.seedGaveUpAt ?? 0) >= RETRY_MS) { s.seedDone = null; s.seedMisses = 0; s.seedStill = 0; s.seedLeft = null }
  if (s.seedDone) return null
  if (left <= REACHED_M) { s.seedDone = 'reached'; return null }
  const moved = !s.seedFeet || Math.hypot(feet.x - s.seedFeet.x, feet.z - s.seedFeet.z) >= MOVED_M
  // One verified swim step is shorter than the normal overland leg.
  // Accumulate net distance so circling in place still consumes attempts.
  if (s.seedLeft == null || left <= (s.seedProgressLeft ?? s.seedLeft) - GAIN_M) {
    s.seedProgressLeft = left
    s.seedMisses = 0
    s.seedStill = 0
  } else {
    s.seedProgressLeft ??= s.seedLeft
    if (moved) s.seedMisses = (s.seedMisses ?? 0) + 1
    s.seedStill = moved ? 0 : (s.seedStill ?? 0) + 1
  }
  s.seedLeft = left
  s.seedFeet = { x: feet.x, z: feet.z }
  if (s.seedMisses >= TRIES || s.seedStill >= STILL_TRIES) { s.seedDone = 'given-up'; s.seedGaveUpAt = now; return null }
  return guess
}

// The eyes are few and the last one agreed with a guess given up on a stall: no eye is thrown, the guess comes back.
function holding (s, guess, eyes) {
  return eyes <= KEEP_EYES && !!guess && !!s?.rays?.length && !s.triangulated && agrees(s.rays.at(-1), guess)
}
// True while step() should wait for the guess to come back instead of throwing an eye.
function holdEye (s, eyes) {
  return s?.seedDone === 'given-up' && holding(s, s.seedGuess, eyes)
}

// Navigation may use a live seed prediction. Only observed frames can
// advance portal work, and a conflicting eye still overrides the seed.
function travelGoal (s, goal) {
  if (!s?.departed || s.surface || s.portal || !Number.isFinite(goal?.x) || !Number.isFinite(goal?.z)) return false
  if (s.triangulated) return s.destination?.x === goal.x && s.destination?.z === goal.z
  return !!s.kitReady && !s.seedDone && s.seedGuess?.x === goal.x && s.seedGuess?.z === goal.z &&
    (!s.rays?.length || agrees(s.rays.at(-1), s.seedGuess))
}

module.exports = { predictedStrongholds, gridStronghold, seedLeg, agrees, holdEye, travelGoal, KEEP_EYES, RETRY_MS, REACHED_M, TRIES, STILL_TRIES }
