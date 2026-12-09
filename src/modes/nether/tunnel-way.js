'use strict'

// The cell of the Bot's own fortress tunnel nearest to where it stands, for a walk back that has no crumb to join.
//
// Out of the tunnel by the fortress with its crumbs cut, the walk back went over the open ground toward the gate
// 650 m away: 「帰路の記録がないため、受信済みの安全なマスをたどってゲートへ戻ります」 at (1966, 85, 2092), fifteen metres
// from its own stairs, burning under two ghasts (live 2026-12-10 00:42:43-00:43:26 JST). The tunnel is the way to
// the gate and the roof over a wait for health (tunnel-refuge.js), so it is walked to first.

const BACK_M = 48

function nearestDug (nether, at, max = BACK_M) {
  const list = nether?.fortressTunnel?.dug
  if (!Array.isArray(list) || !list.length || !at) return null
  let best = null, least = max
  for (const text of list) {
    const [x, y, z] = text.split(',').map(Number)
    if (Math.abs(x - at.x) > least || Math.abs(z - at.z) > least || Math.abs(y - at.y) > least) continue
    const d = Math.hypot(x - at.x, y - at.y, z - at.z)
    if (d <= least) { least = d; best = { x, y, z } }
  }
  return best
}

module.exports = { nearestDug, BACK_M }
