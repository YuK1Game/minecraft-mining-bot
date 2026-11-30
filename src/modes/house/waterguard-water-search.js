'use strict'

// The search for water the expansion refills its bucket from.
//
// The survey (waterguard-stages.js `surveyWater`) looks for a renewable source within 32 m of the feet and of the
// base, and where there is none it went on the gathering's search for 「water」. That search knows no water: nothing
// is "in view" for it, and its trips go 48 m east, south, west and north of where the Bot stands in turn, which is
// a square back to the start. With one spring in 60 m of the base the Bot walked that square for 35 minutes
// (live 2026-11-30 14:41-15:17 JST: (15363, 11528), (15365, 11488), (15328, 11541), (15282, 11543) and again).
//
// Here the search goes out from the base in rings: eight headings at RING_M, then at twice that, and so on. The
// turn is kept with the build's saved state, so a restart or another errand goes on with the next heading. A trip
// ends as soon as a renewable source is received near the feet (`found`), which the survey then records.
const RING_M = 64, RINGS = 8
const HEADINGS = [[1, 0], [0, 1], [-1, 0], [0, -1], [1, 1], [-1, 1], [-1, -1], [1, -1]]

function nextDestination (origin, turn) {
  const ring = 1 + Math.floor(turn / HEADINGS.length) % RINGS, [dx, dz] = HEADINGS[turn % HEADINGS.length]
  const far = ring * RING_M / Math.hypot(dx, dz)
  return { x: Math.round(origin.x + 8 + dx * far), z: Math.round(origin.z + 8 + dz * far), ring }
}

// One trip of the search. True when a trip was made (or cut short by `found`).
async function searchWater (ctx, state, { found }) {
  const upgrade = state.starter.upgrade, search = upgrade.waterSearch ??= { turn: 0 }
  if (typeof ctx.travelTo !== 'function' || ctx.cancelled()) return false
  const destination = nextDestination(state.origin, search.turn)
  search.turn++
  // Kept before the trip: a restart or a death on the way went back to the same heading (「5 回目」 four times, live 15:56-16:13 JST).
  try { await ctx.saveMine?.() } catch { /* the turn is asked again at worst */ }
  ctx.log?.(`水守の倉庫: 補水できる水場を探して、拠点から ${destination.ring * RING_M}m の (${destination.x}, ${destination.z}) へ向かいます（${search.turn} 回目）`)
  try { await ctx.travelTo({ destination: { x: destination.x, z: destination.z } }, { aborted: ctx.cancelled, until: found }); return true } catch (error) {
    ctx.log?.(`水守の倉庫: 水場を探す移動を始められません（${String(error?.message ?? error).slice(0, 80)}）`)
    return false
  }
}

module.exports = { searchWater, nextDestination, RING_M, HEADINGS }
