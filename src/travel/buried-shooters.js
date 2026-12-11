'use strict'

// A shooter in a cave under the trip does not guard the surface road. The long trip counted every skeleton within
// 48 m across, whatever its height, and fenced 20-32 m round it: skeletons at y 34-56 under a bay at y 64 changed
// in number and place every few seconds, each plan took another way, and the Bot walked back and forth ten minutes
// (live 2026-12-12 01:53-02:04 JST, (16092-16158, 63, 12406-12436)). One DROP_M or more below the feet with a
// received roof over its head, it is left out; one above, level, or under the open sky is still avoided.
const { skyOver, roofed } = require('./open-sky')
const DROP_M = 6

function buried (getBlock, position, feet) {
  if (!position || !feet || !(position.y <= feet.y - DROP_M)) return false
  // Read as the route reads a stand (skyOver, SKY_KNOWN): terrain is received only some 16-31 cells over the Bot, so
  // openSky's "unreceived under y 128 is not the sky" made every shooter in an open valley below count as buried.
  return !skyOver(getBlock, Math.floor(position.x), Math.floor(position.y + 0.2), Math.floor(position.z), roofed)
}

module.exports = { buried, DROP_M }
