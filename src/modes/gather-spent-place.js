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
const DIRS = [[1, 0], [0, 1], [-1, 0], [0, -1]]

// The trip to take now, or null. `watch` is kept in shared state per material.
function spentPlace (shared, name, items, feet, now) {
  if (!feet) return null
  const watches = shared.gatherSpent ??= {}
  const have = count(name, items ?? [])
  const at = { x: Math.floor(feet.x), z: Math.floor(feet.z) }
  const w = watches[name]
  if (!w || have > w.have || Math.hypot(at.x - w.at.x, at.z - w.at.z) > SAME_PLACE_M || now - w.seen > SPENT_MS) {
    watches[name] = { have, since: now, seen: now, at, turn: w?.turn ?? 0 }
    return null
  }
  w.have = Math.min(w.have, have)
  w.seen = now
  if (now - w.since < SPENT_MS) return null
  w.turn = (w.turn + 1) % DIRS.length
  const [dx, dz] = DIRS[w.turn]
  const destination = { x: at.x + dx * SPENT_TRIP_M, z: at.z + dz * SPENT_TRIP_M }
  w.since = now
  w.at = destination
  return { destination, minutes: Math.round(SPENT_MS / 60000), have }
}

module.exports = { spentPlace, SPENT_MS, SPENT_TRIP_M }
