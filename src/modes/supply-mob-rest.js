'use strict'

// An animal the gathering cannot walk to is left for a while.
//
// The gathering takes the nearest animal of the kind it needs. One the walk does not reach (across water, in a hole,
// on a ledge) stays the nearest: the step asked for the same walk on every look and stood where it was. For the third
// wool of the base's bed that was eighteen minutes at (15356, 80, 11524), until a skeleton killed the Bot there
// (live 2026-11-30 04:47-05:05 JST, 「wool を準備しています（2/3）」 and no other line).
// After MISSES walks that brought the Bot no nearer, the animal rests for REST_MS: the next nearest gets its turn,
// and with none left the search walks on to another place. The record is in `shared`, so a reload keeps it.
const MISSES = 3, REST_MS = 5 * 60000, KEEP = 32

function mobRest (shared, { now = Date.now } = {}) {
  const rows = shared.supplyMobRest ??= {}
  const resting = id => { const row = rows[String(id)]; return !!row && row.until > now() }
  // One walk that did not get nearer. True when the animal now rests.
  function miss (id) {
    const key = String(id), at = now()
    const row = rows[key] && at - rows[key].at < REST_MS ? rows[key] : { count: 0, until: 0, at }
    row.count++; row.at = at
    if (row.count >= MISSES) { row.until = at + REST_MS; row.count = 0 }
    rows[key] = row
    const keys = Object.keys(rows)
    if (keys.length > KEEP) for (const old of keys.sort((a, b) => rows[a].at - rows[b].at).slice(0, keys.length - KEEP)) delete rows[old]
    return row.until > at
  }
  return { resting, miss }
}

module.exports = { mobRest, MISSES, REST_MS }
