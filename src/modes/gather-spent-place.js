'use strict'

// A place where a gathered material has not risen for SPENT_MS is left for another one, SPENT_TRIP_M off.
//
// The gathering takes the nearest blocks in view, and a block it fails rests (supply-cell-rest.js); the search for
// another place starts only when nothing is in view. Round the house a dozen trees in view were each refused in turn
// (sight blocked, water beside, crowns out of reach), and the log count stood at 0 of 10 for half an hour while the Bot
// walked between them (live 2026-12-08 15:57-16:27 JST, 「採掘場の資材を準備しています（log 0/10）」). Whatever the
// reason a block is refused, a count that does not rise for minutes says the place is spent: the Bot goes elsewhere,
// turning a quarter each time (the obsidian search's own leave, dragon-supply-gather.js, does the same for obsidian).
const { count } = require('./dragon-supply-kit')

const SPENT_MS = 8 * 60000
const SPENT_TRIP_M = 128
// The gathering's own walks to logs in view went 60 m round the house (15275..15382, live 2026-12-08 16:25-16:36 JST)
// and a 48 m place started the watch again on each of them.
const SAME_PLACE_M = 96
// A place left as spent is remembered: back there for the same material within LEFT_KEEP_MS the watch runs AGAIN_MS,
// not SPENT_MS. The trees round the house refused in turn for eight minutes at every need of a log, the same trees
// each time (live 2026-12-09 04:01, 08:39, 15:45 and 19:34 JST). A count that rises there clears the memory.
const LEFT_KEEP_MS = 2 * 60 * 60000
const AGAIN_MS = 2 * 60000
const LEFT_MAX = 8
const DIRS = [[1, 0], [0, 1], [-1, 0], [0, -1]]
const near = (a, b) => Math.hypot(a.x - b.x, a.z - b.z) <= SAME_PLACE_M

// The trip to take now, or null. `watch` is kept in shared state per material.
function spentPlace (shared, name, items, feet, now) {
  if (!feet) return null
  const watches = shared.gatherSpent ??= {}
  const have = count(name, items ?? [])
  const at = { x: Math.floor(feet.x), z: Math.floor(feet.z) }
  const w = watches[name]
  if (!w || have > w.have || Math.hypot(at.x - w.at.x, at.z - w.at.z) > SAME_PLACE_M || now - w.seen > SPENT_MS) {
    const rose = !!w && have > w.have
    const left = (w?.left ?? []).filter(p => now - p.at < LEFT_KEEP_MS && !(rose && near(p, at)))
    const again = left.some(p => near(p, at))
    watches[name] = { have, since: again ? now - (SPENT_MS - AGAIN_MS) : now, seen: now, at, turn: w?.turn ?? 0, ...(left.length ? { left } : {}) }
    return null
  }
  w.have = Math.min(w.have, have)
  w.seen = now
  if (now - w.since < SPENT_MS) return null
  w.turn = (w.turn + 1) % DIRS.length
  const [dx, dz] = DIRS[w.turn]
  const destination = { x: at.x + dx * SPENT_TRIP_M, z: at.z + dz * SPENT_TRIP_M }
  const again = (w.left ?? []).some(p => near(p, at))
  w.left = [...(w.left ?? []).filter(p => now - p.at < LEFT_KEEP_MS && !near(p, at)), { x: at.x, z: at.z, at: now }].slice(-LEFT_MAX)
  w.since = now
  w.at = destination
  return { destination, minutes: Math.round((again ? AGAIN_MS : SPENT_MS) / 60000), have }
}

// A successful pickup can be consumed before the next call to
// spentPlace. Record it when the bag changes, e.g. one flint going
// straight into four arrows. Do not reset an unrelated location.
function gathered (shared, name, before, after, feet, now) {
  const w = shared?.gatherSpent?.[name]
  if (!w || !feet || !Number.isSafeInteger(before) || !Number.isSafeInteger(after) || before < 0 || after <= before) return
  const at = { x: Math.floor(feet.x), z: Math.floor(feet.z) }
  if (w.left) w.left = w.left.filter(p => !near(p, at))
  if (near(w.at, at)) Object.assign(w, { have: after, since: now, seen: now, at })
}

// True at a place that was left as spent for `name` and is still remembered so. What is in view there does not count
// as a source: the supplies ask the chests of the mines and of the house first (dragon-supplies.js).
function knownSpent (shared, name, feet, now) {
  if (!feet) return false
  const at = { x: Math.floor(feet.x), z: Math.floor(feet.z) }
  return (shared?.gatherSpent?.[name]?.left ?? []).some(p => now - p.at < LEFT_KEEP_MS && near(p, at))
}

module.exports = { spentPlace, knownSpent, gathered, SPENT_MS, SPENT_TRIP_M, AGAIN_MS, LEFT_KEEP_MS }
