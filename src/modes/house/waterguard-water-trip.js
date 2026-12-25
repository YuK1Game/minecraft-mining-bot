'use strict'
// When a bucket use is far from the Bot, the long trip goes there first, to the use's height.
//
// The refill travelled only when its water was more than WATER_TRIP_M along the ground or not received, and to the
// water's column, not to its height; every other use went by the walk to a stand, which climbs 16 at most
// (waterguard-starter-approach.js buildTo). On a hill 55 blocks over the sea, with the only water 23-41 m from the
// plot, neither the way down to the water nor the way back up to the pit was walked (live 2026-12-25 JST: base at
// y 117, sea at y 62). Long travel arrives within 10 blocks of a destination's height (travel/long-travel.js ARRIVE_DY).
//
// On the plot the walk, the doors and the ladders move the Bot, as before: no trip is asked from there but to water
// far along, not received, or farther up or down than any height of the build (PLOT_CLIMB_M). Off the plot the trip
// goes to the use when it is far along, or, for the water, far up or down; for any other use, when the Bot is far
// under the plot (on its way back up from the water).
const site = require('./waterguard-site')
const WATER_TRIP_M = 36, CLIMB_M = 8, PLOT_CLIMB_M = 16

function onPlot (origin, at) {
  const b = site.siteBounds(origin), x = Math.floor(at.x), z = Math.floor(at.z)
  return x >= b.minX && x <= b.maxX && z >= b.minZ && z <= b.maxZ
}

// The trip { destination, line } a use at `position` asks for first, or null.
function bucketTrip ({ action, here, position, known, origin }) {
  if (!here || !position || ![here.x, here.y, here.z, position.x, position.y, position.z].every(Number.isFinite)) return null
  const along = Math.hypot(position.x + 0.5 - here.x, position.z + 0.5 - here.z), height = position.y + 1
  const destination = { x: position.x, y: height, z: position.z }
  const plot = !!origin && onPlot(origin, here)
  if (action === 'refill') {
    if (!known || along > WATER_TRIP_M || Math.abs(here.y - height) > (plot ? PLOT_CLIMB_M : CLIMB_M)) return { destination, line: `水守の倉庫: 補水する水場 (${position.x}, ${position.y}, ${position.z}) へ向かいます` }
    return null
  }
  if (!origin || plot) return null
  if (along > WATER_TRIP_M || here.y < Math.min(origin.y, position.y) - CLIMB_M) return { destination, line: `水守の倉庫: 水を使う場所 (${position.x}, ${position.y}, ${position.z}) へ、その高さまで戻ります` }
  return null
}

module.exports = { bucketTrip, onPlot, WATER_TRIP_M, CLIMB_M, PLOT_CLIMB_M }
