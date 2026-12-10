'use strict'

// A levelling cell the build cannot fill (no floor within reach under a hole, or a block that is not the build's own)
// holds the build, and with it every later step of the trip: the Bot stood on a tree top over 「拠点の地盤を確認して
// います」 while the log, the food and the nether all waited behind it (live 2026-12-10 16:03-16:07 JST,
// (15342,75,11518) open down to y 69 under the rim's cobblestone, WATERGUARD_GROUND_UNSUPPORTED).
// The same blocked cell seen for HOLD_MS lets the Bot go on for REST_MS without the build; then it is looked at again.
// Unreceived cells (WATERGUARD_SITE_UNKNOWN) are not rested: they come by walking near, which the build does itself.
const HOLD_MS = 3 * 60 * 1000
const REST_MS = 10 * 60 * 1000

const cellKey = p => p ? `${p.x},${p.y},${p.z}` : ''

// Returns true while the build must not hold the Bot for this blocked levelling.
function siteBlockRest (state, prep, now = Date.now(), log) {
  if (!state) return false
  if (!prep?.blocked || prep.code === 'WATERGUARD_SITE_UNKNOWN') { delete state.siteBlock; return false }
  const at = cellKey(prep.blocked)
  const seen = state.siteBlock
  if (!seen || seen.at !== at || seen.code !== prep.code) {
    state.siteBlock = { at, code: prep.code, since: now, restUntil: 0 }
    return false
  }
  if (now < (seen.restUntil ?? 0)) return true
  if (seen.restUntil && now >= seen.restUntil) { seen.since = now; seen.restUntil = 0; return false }
  if (now - seen.since < HOLD_MS) return false
  seen.restUntil = now + REST_MS
  log?.(`水守の倉庫: 拠点の地盤（${at}）を ${Math.round(HOLD_MS / 60000)} 分埋められないため（${prep.code}）、${Math.round(REST_MS / 60000)} 分は拠点の工事を待たずに次の作業へ進みます。`)
  return true
}

module.exports = { siteBlockRest, HOLD_MS, REST_MS }
