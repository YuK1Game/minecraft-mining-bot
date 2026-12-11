'use strict'

// Whether a walk that ended failed or stopped says the cell itself is bad, so the trip keeps it out of later routes
// (shared.longTravelBadCells, travel-cost-policy.js). Only the terrain's answer counts. A stop for a threat (frame
// guard), for the fight or the safety taking the input, for a hot reload or a timeout says nothing about the cell:
// nine such stops (none for terrain) closed the way north of the house to the mine, the trip went round east and
// south with 20 s legs, and 280 s of its 13 minutes were planning (live 2026-12-11 20:41-20:58 JST); the cells were
// cleared only when no route was left at all.
const NOT_TERRAIN = /replan|correction|stalled|ticks were missed|frame guard|threat|user_behavior|User movement step ended|hot_reload|reload|timeout|cancel|preempt|damage|combat|owner|lease|generation|dispos/i

function badCellReason (phase, reason) {
  if (!['failed', 'stopped'].includes(phase)) return false
  return !NOT_TERRAIN.test(String(reason ?? ''))
}

module.exports = { badCellReason, NOT_TERRAIN }
