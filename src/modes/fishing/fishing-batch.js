'use strict'

// When the Bot stays at the water for the next fish instead of carrying one raw fish to the furnace.
//
// The fishing water lies by the house, so the kitchen rule (cook-trip.js: cook when at home) sent every single fish
// to the furnace: live 2026-12-09 15:03-15:07 JST, one cod was caught at 15:03:59, cooked at 15:04:59, the next
// cod came at 15:06:18 and was cooked at 15:07:16. Each fish cost a walk in through the doors, a cook and a walk
// back, 2 min 20 s for one piece of food while the casts themselves took about 10 s each.
// While the last catch is fresh, the Bot fishes on until a batch of raw fish is carried, then cooks them in one
// visit. A hurt Bot cooks what it has at once; so does one whose water stopped giving fish.
// Hunger alone is not a reason to leave the water: a Bot below hunger 18 ate each fish as it was cooked, so the
// cooked count stayed at 0 or 1 and every fish was still a trip of its own, with one coal fetched from the chest
// for each (live 2026-12-09 15:11-15:23 JST: four fish in twelve minutes, coal in the chest 7 to 5). Only a Bot
// with no cooked food at hunger STARVING or less (no sprint, health about to fall) cooks the single fish first.
const STARVING = 6
const BATCH = 6
const FRESH_MS = 3 * 60000

const cell = p => p && { x: p.x, y: p.y, z: p.z }
const same = (a, b) => !!a && !!b && a.x === b.x && a.y === b.y && a.z === b.z

// A catch is remembered with the stand and the water it came from.
function noteCatch (state, at, spot = null) {
  if (!state) return
  state.caughtAt = at
  if (spot?.stand && spot?.water) state.caughtFrom = { stand: cell(spot.stand), water: cell(spot.water) }
}

// The stand and water of the last catch come before every stand the survey only judged from the terrain: of the
// first casts into the water by the house on 2026-12-09, the same aim once landed in the water and once on the
// stone behind it. The survey has already dropped a stand that rests or stands by an enemy, so a remembered one
// that is no longer in the list is not used.
function provenFirst (spots, state) {
  const from = state?.caughtFrom
  const i = from ? spots.findIndex(spot => same(spot.stand, from.stand) && same(spot.water, from.water)) : -1
  return i > 0 ? [spots[i], ...spots.slice(0, i), ...spots.slice(i + 1)] : spots
}

// Only at the water: a Bot that is in the house for another reason cooks what it carries. Live 2026-12-09
// 15:29-15:31 JST it stood by the furnace with five raw cod, walked out for the sixth, found no way down to the
// water from the platform by the door and came back a minute later to cook.
const AT_WATER_M = 8

function atWater (state, feet) {
  const from = state?.caughtFrom?.stand
  return !!from && !!feet && Math.hypot(feet.x - from.x - 0.5, feet.z - from.z - 0.5) <= AT_WATER_M && Math.abs(feet.y - from.y) <= 3
}

function fishOn ({ state, feet = null, raw = 0, wanted = 0, cooked = 0, at, hurt = false, hungry = false } = {}) {
  if (hurt || hungry || !(raw > 0) || !atWater(state, feet)) return false
  if (!Number.isFinite(state?.caughtAt) || !(at - state.caughtAt < FRESH_MS) || at < state.caughtAt) return false
  if (Number.isFinite(state.restUntil) && at < state.restUntil) return false
  return raw < Math.min(BATCH, Math.max(1, wanted - cooked))
}

module.exports = { fishOn, noteCatch, provenFirst, BATCH, FRESH_MS, STARVING, AT_WATER_M }
