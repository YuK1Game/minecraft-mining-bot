'use strict'

// The mine is not left for the surface at night.
// A Bot inside its mine works the night there: the night step does not walk it home from under the surface
// (dragon-runtime.js `inMine`), and the lit mine is no more dangerous at night than by day. A way out at night comes up
// into the dark instead. Live 2026-12-25 08:32 JST, received clock about 15500, the Bot climbed the shaft from Y48,
// came out among zombies a few blocks from the shaft's top with no armour and died in four seconds (hits of 5, 7 and 4);
// its walk back to the drops died again to a skeleton, and the stone pickaxes, the iron ingot and the bucket were lost.
// Every way out of a mine goes through mine-route.js leaveMine, which asks `hold` first: from dusk by the received clock
// (night-stop.js SHELTER_AT) until the morning it refuses and notes the night; the expedition then waits for the morning
// in the mine (`held`, a DAWN wait: the standstill answers and the goal's stall leave it alone). Work that stays in the
// mine goes on. An unknown clock holds nothing: a wait with no end is worse.
const { dayPhase } = require('../../travel/night-stop')
const { overworldClock } = require('../../runtime/world-clock')
const results = require('../return/return-result')

const round = clock => Math.floor(clock.time / 24000)

function night (ctx) {
  const dimension = (ctx.runtime?.mineState?.() ?? ctx.runtime?.raw?.())?.dimension
  if (dimension !== 'overworld') return null
  const clock = overworldClock(ctx.shared, dimension), phase = dayPhase(clock)
  return phase.known && phase.shelter ? { clock, phase } : null
}

// What leaveMine returns instead of the way out from inside a mine at night, or null.
function hold (ctx) {
  const dark = night(ctx)
  if (!dark) return null
  if (ctx.shared) ctx.shared.mineNightHold = { round: round(dark.clock), dayTime: dark.phase.dayTime }
  try { ctx.goal?.wait?.('DAWN') } catch { /* The expedition reads the hold on its next run. */ }
  return results.blocked('MINE_NIGHT_HOLD', { kind: 'time', ms: 30000 }, { detail: `夜のため、採掘場から地上へ出ず、朝まで採掘場の中で待ちます（受信した時計 ${dark.phase.dayTime}）。` })
}

// The expedition's night in a mine whose way out was refused this night: a DAWN wait until the morning, or null (and
// the note is let go once it is day).
function held (ctx) {
  const note = ctx.shared?.mineNightHold
  if (!note) return null
  const dark = night(ctx)
  if (!dark || note.round !== round(dark.clock)) { delete ctx.shared.mineNightHold; return null }
  return { phase: 'waiting', reason: '夜のため、採掘場の中で朝を待ちます。', wait: { code: 'DAWN' } }
}

module.exports = { hold, held, night }
