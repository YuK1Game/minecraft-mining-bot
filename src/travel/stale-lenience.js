'use strict'

// A coarse plan thrown away because terrain it read changed meanwhile (COARSE_ROUTE_STALE) is made again. Under
// falling snow every section changes every few seconds: each plan of the trip was thrown away, the trip planned for
// 129 s and waited 244 s and walked no leg (live 2026-12-12 02:38-02:45 JST, snow field by (16777, 64, 12738)).
// Two in STALE_WINDOW_MS make the next plans for LENIENT_MS read the terrain as it is when read: the plan only
// chooses a direction, and each leg is checked again by the local preview and the walk on the terrain of the moment.
const STALE_WINDOW_MS = 10000
const LENIENT_MS = 120000

function noteStale (shared, now = Date.now()) {
  const last = shared.longTravelStaleAt
  shared.longTravelStaleAt = now
  if (Number.isFinite(last) && now - last <= STALE_WINDOW_MS) shared.longTravelLenientUntil = now + LENIENT_MS
}

const lenient = (shared, now = Date.now()) => now < (shared.longTravelLenientUntil ?? 0)

module.exports = { noteStale, lenient, STALE_WINDOW_MS, LENIENT_MS }
