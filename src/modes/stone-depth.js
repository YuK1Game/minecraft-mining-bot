'use strict'

// How far down the gathering of cobblestone may go.
//
// The gathering takes the nearest stone with an open face and then stands in the cell it emptied. With stone under
// every floor that is a stair straight down: for 192 cobblestone the Bot went from y 78 to y 57, there the open
// faces ran out (「射程内の採掘面への視線が遮られている」), the search for another place asked for a long trip, and
// the trip first climbed 47 blocks to the surface through rock: seven minutes, and the stone pickaxe broke on the
// way (live 2026-11-30 03:52-03:59 JST; the pocket ten below the plot at 01:01 JST was the same stair).
// A player quarries a hillside: sideways and into it, a few blocks down at most. So the gathering keeps a floor:
// DEPTH below the highest place it stood at while gathering round here. Stone under that floor is not a candidate;
// when the stone above it is used up the search walks on over the surface, which costs seconds.
const DEPTH = 5, NEAR_M = 32, IDLE_MS = 10 * 60000

// The lowest y a stone may be taken at, from where the Bot stands now. The record is in `shared`, so a reload keeps it.
function stoneFloor (ctx, { now = ctx.now ?? Date.now, update = true } = {}) {
  const feet = ctx.getFeet?.()
  if (!feet || ![feet.x, feet.y, feet.z].every(Number.isFinite)) return -Infinity
  const at = now(), x = Math.floor(feet.x), y = Math.floor(feet.y + 0.001), z = Math.floor(feet.z)
  const dimension = ctx.runtime?.raw?.().dimension ?? null
  let top = ctx.shared?.stoneGatherTop
  // Another place, another dimension or another errand: counted from here again.
  if (!top || top.dimension !== dimension || Math.hypot(top.x - x, top.z - z) > NEAR_M || at - top.at > IDLE_MS) top = { x, y, z, dimension, at }
  top = { ...top, y: Math.max(top.y, y), at }
  if (update && ctx.shared) ctx.shared.stoneGatherTop = top
  return top.y - DEPTH
}

module.exports = { stoneFloor, DEPTH, NEAR_M, IDLE_MS }
