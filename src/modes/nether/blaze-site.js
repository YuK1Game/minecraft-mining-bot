'use strict'

// Where a blaze was last seen: the place the walk goes to once the tunnel has brought the Bot to the fortress.
//
// It was the Bot's own cell at the first sight of a blaze within forty blocks, and with it set the fortress's tunnel
// was no longer dug (dragon-nether-route.js `survey`). Live 2026-12-10 00:38:42 JST the Bot stood on its stairs down
// at (1965, 71, 2077), thirty metres of rock short of the bricks seen at (1976, 69, 2105), when a blaze flew at
// (1965, 64, 2107): that stair became the place, the tunnel ended on it, and the walk by sectors took the Bot out of
// the open side of its stairs under two ghasts (health 19.5 → 7.8 by 00:42:40).
// So the place is the blaze's own cell, taken again at every sight of one, and a place inside the Bot's own tunnel
// (a record of the older rule) is no place to walk to.

const key = p => `${p.x},${p.y},${p.z}`

// `at`: when it was seen. A blaze in sight is walked up to; one seen before is only where the search begins
// (dragon-nether-route.js `survey`), and the wait by a spawner counts from the last one seen (blaze-spawner.js).
function seen (nether, blaze, now = Date.now()) {
  const p = blaze?.position
  if (!nether || !p || ![p.x, p.y, p.z].every(Number.isFinite)) return null
  nether.blazeSite = { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z), at: now }
  return nether.blazeSite
}

const IN_SIGHT_MS = 15000
const inSight = (nether, now = Date.now()) => { const at = Number(nether?.blazeSite?.at); return Number.isFinite(at) && now >= at && now - at < IN_SIGHT_MS }

function site (nether) {
  const place = nether?.blazeSite
  if (!place) return null
  const dug = nether.fortressTunnel?.dug
  return Array.isArray(dug) && dug.includes(key(place)) ? null : place
}

module.exports = { seen, site, inSight, IN_SIGHT_MS }
