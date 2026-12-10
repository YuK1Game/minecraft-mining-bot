'use strict'

// A count the kit waits on is given up for a while when it has not risen for STALL_MS of the kit's own time.
//
// The time is the time the kit stood on that line, a look at a time (STEP_GAP_MS at most between two looks), not the
// time on the wall since the watch was first made:
// - A watch looked at long ago gave up at once. The food watch was last looked at with 15 carried at 16:22; an hour
//   later the food came back up to 12 and the line said 「ネザー用の food が 10 分増えないため、今ある 12 個で進みます」
//   in the second the cook ended, with 1 → 12 gained in those ten minutes (live 2026-12-09 17:21:56 JST).
// - A step that other steps interrupt (a fight, a heal, the scaffold sweep) is not charged for their minutes; the same
//   shape as the chest walk of dragon-stored-items.js.
// A rise starts the count again. Given up, the line is passed for SKIP_MS and then watched from a fresh start.
//
// `budget: true` makes the ten minutes a share instead: a rise does not start them again. The iron for a chestplate came
// one raw iron at a time from a mine whose near sites were spent (17:55-18:07 JST, raw_iron 0 → 1 of 8 in twelve
// minutes), and each one gave the armour ten more minutes while the nether waited; eight would have been over an hour.
// What was gathered stays in the bag for the next share.
const STALL_MS = 10 * 60000
const SKIP_MS = 30 * 60000
const STEP_GAP_MS = 60000

// `watch`: the saved map (shared.netherTopUp). Returns true while `name` is passed.
// `stallMs`: a shorter time for a line that has another place to be filled (the sword, nether/hunt-sword.js).
function stalled (watch, name, have, now = Date.now(), { budget = false, stallMs = STALL_MS } = {}) {
  const w = watch[name]
  if (!w || w.skipUntil && now >= w.skipUntil || now < (w.seen ?? w.since ?? 0)) { watch[name] = { last: have, since: now, seen: now, spent: 0 }; return false }
  if (w.skipUntil) return true
  w.spent = (w.spent ?? 0) + Math.min(STEP_GAP_MS, now - (w.seen ?? w.since ?? now))
  w.seen = now
  if (have > w.last && !budget) { w.spent = 0; w.since = now }
  w.last = have
  if (w.spent < stallMs) return false
  w.skipUntil = now + SKIP_MS
  return true
}

module.exports = { stalled, STALL_MS, SKIP_MS, STEP_GAP_MS }
