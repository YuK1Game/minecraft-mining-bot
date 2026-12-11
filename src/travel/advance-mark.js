'use strict'

// How far a far trip's coarse plan reaches before it stops (coarse-route advanceM).
//
// The mark is a distance to the goal, kept until the Bot comes within REACHED_M of it. Measured afresh from the feet
// at every plan, "48 m nearer" moved with the Bot, each plan picked a different sky stand, and on an ice sea (water
// cost x200) the Bot walked back and forth for four minutes and was killed there (live 2026-12-12 01:30:50-01:35:19
// JST, (16935-16993, 63, 13031-13053)). A goal that changes, or a body far behind the mark (a respawn), sets it anew.
const STEP_M = 48
const REACHED_M = 6
const BEHIND_M = 200

const keyOf = goal => `${Math.floor(goal.x)},${Math.floor(goal.z)}`
const distance = (from, goal) => Math.hypot(Math.floor(goal.x) - Math.floor(from.x), Math.floor(goal.z) - Math.floor(from.z))

function advanceFor (shared, from, goal) {
  const here = distance(from, goal), key = keyOf(goal)
  let mark = shared.longTravelAdvance
  if (!mark || mark.key !== key || here <= mark.to + REACHED_M || here > mark.to + BEHIND_M) mark = shared.longTravelAdvance = { key, to: here - STEP_M }
  return Math.max(REACHED_M, here - mark.to)
}

module.exports = { advanceFor, STEP_M, REACHED_M, BEHIND_M }
