'use strict'

// When the Bot stays at the water for the next fish instead of carrying one raw fish to the furnace.
//
// The fishing water lies by the house, so the kitchen rule (cook-trip.js: cook when at home) sent every single fish
// to the furnace: live 2026-12-09 15:03-15:07 JST, one cod was caught at 15:03:59, cooked at 15:04:59, the next
// cod came at 15:06:18 and was cooked at 15:07:16. Each fish cost a walk in through the doors, a cook and a walk
// back, 2 min 20 s for one piece of food while the casts themselves took about 10 s each.
// While the last catch is fresh, the Bot fishes on until a batch of raw fish is carried, then cooks them in one
// visit. A hurt or hungry Bot cooks what it has at once; so does one whose water stopped giving fish.
const BATCH = 6
const FRESH_MS = 3 * 60000

const noteCatch = (state, at) => { if (state) state.caughtAt = at }

function fishOn ({ state, raw = 0, wanted = 0, cooked = 0, at, hurt = false, hungry = false } = {}) {
  if (hurt || hungry || !(raw > 0)) return false
  if (!Number.isFinite(state?.caughtAt) || !(at - state.caughtAt < FRESH_MS) || at < state.caughtAt) return false
  if (Number.isFinite(state.restUntil) && at < state.restUntil) return false
  return raw < Math.min(BATCH, Math.max(1, wanted - cooked))
}

module.exports = { fishOn, noteCatch, BATCH, FRESH_MS }
