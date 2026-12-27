'use strict'

// Where the Bot steps out of the gate it arrived through in the nether, and whether it stands the gate's rest out.
//
// The Bot arrived, walked to the nearest cell two blocks from the gate, (1931, 73, 1454), and stood there sixteen
// seconds 「ゲートの外で再使用できるまで待機しています」. That cell is the rim of a drop: the first magma cube's knock
// sent it 25 blocks down (heights 73.4 → 72.4 → 64.3 → 48.8, health 17.7 → 0), 26 seconds after it came through
// (live 2026-12-09 17:32:46-17:33:12 JST). The walled, roofed corridor built for this, two cells the other side of the
// gate (dragon-nether.js `outpost`, entrance (1934, 73, 1456)), stood unused.
//
// - The corridor's entrance is the first choice, then the cells with the fewest open drops beside them, then the nearest.
// - The sixteen seconds are the gate's own rest before it takes the Bot back. A Bot that goes on into the nether does
//   not stand them out; one that turns back to the gate still does (dragon-nether.js `afterEntry`).
const DROP = 3
const RING = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]
const solid = b => b?.known === true && b.boundingBox === 'block'
const same = (a, b) => !!a && !!b && a.x === b.x && a.y === b.y && a.z === b.z
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)

// Sides of the feet cell `p` (of eight) with no block from feet level to DROP cells below: a knock that way is a fall.
// A side not received yet counts as open.
function dropSides (getBlock, p) {
  let open = 0
  for (const [dx, dz] of RING) {
    let held = false
    for (let down = 0; down <= DROP && !held; down++) held = solid(getBlock(p.x + dx, p.y - down, p.z + dz))
    if (!held) open++
  }
  return open
}

// `choices` (feet cells the Bot can walk to) in the order to try them.
function exitOrder (getBlock, choices, at, entrance = null, toward = null) {
  const goal = Number.isFinite(toward?.x) && Number.isFinite(toward?.z)
    ? { ...toward, y: Number.isFinite(toward.y) ? toward.y : at.y } : at
  return choices
    .map(p => ({ p, home: same(p, entrance) ? 0 : 1, drops: dropSides(getBlock, p), far: distance(p, goal) }))
    .sort((a, b) => a.home - b.home || a.drops - b.drops || a.far - b.far)
    .map(row => row.p)
}

// Whether the Bot goes on into the nether from here (its corridor stands, the first there-and-back is done, and it is
// not on its way back to the gate).
const goesOn = n => Boolean(n?.sheltered && n.roundTrip && !n.returning)

module.exports = { dropSides, exitOrder, goesOn, DROP }
