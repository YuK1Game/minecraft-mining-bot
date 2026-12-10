'use strict'

// What a felled tree dropped and the Bot did not walk into is gone to once the tree is down.
//
// finishTree (dragon-tree.js) steps into a log's cell after mining it only when that cell can be stood in; a trunk in
// shallow water leaves water there, and the logs float off beside it. Live 2026-12-10 22:39:11-22:39:37 JST a tree of 7
// logs at the water's edge (15322, 62, 11637) gave none to the bag: two oak logs still floated at (15322.4, 62.6,
// 11636.6) and (15322.0, 62.6, 11638.7), and the Bot walked 128 m off to look for wood. Each drop within RANGE of the
// trunk's foot is walked to once (a walk into its cell, then near it), at most MAX_DROPS, and the gain in logs is said.
const RANGE = 7
const MAX_DROPS = 8
const NEAR_M = 1.2

const far = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)
const logsHeld = ctx => {
  try { return (ctx.runtime.inventory()?.items ?? []).filter(i => /_(?:log|stem|wood|hyphae)$/.test(i?.name ?? '') && i.count > 0).reduce((n, i) => n + i.count, 0) } catch { return 0 }
}
function dropsNear (ctx, foot) {
  try {
    return ctx.runtime.host().entities.snapshot().filter(d => d?.position && Number.isFinite(d.position.x) && far(d.position, { x: foot.x + 0.5, y: foot.y, z: foot.z + 0.5 }) <= RANGE)
  } catch { return [] }
}

// After the tree's last log: walk to what lies round its foot. Returns the number of drops gone to.
async function pickTreeDrops (ctx, tree) {
  if (!tree?.logs?.length || ctx.cancelled?.() || typeof ctx.hands?.walk !== 'function') return 0
  const foot = tree.logs.reduce((low, p) => p.y < low.y ? p : low)
  const feet = ctx.getFeet?.()
  const drops = dropsNear(ctx, foot).sort((a, b) => feet ? far(a.position, feet) - far(b.position, feet) : 0).slice(0, MAX_DROPS)
  if (!drops.length) return 0
  const before = logsHeld(ctx)
  ctx.log?.(`プレイヤーモード: 伐った木のそばに落ちた物が ${drops.length} 個あるため、拾いに行きます`)
  let went = 0
  for (const drop of drops) {
    if (ctx.cancelled?.()) break
    const still = dropsNear(ctx, foot).find(d => (d.runtimeId ?? d.uniqueId) === (drop.runtimeId ?? drop.uniqueId))
    if (!still) continue
    const at = { x: Math.floor(still.position.x) + 0.5, y: Math.floor(still.position.y + 0.05), z: Math.floor(still.position.z) + 0.5 }
    try { await ctx.hands.walk(at) } catch { /* the next way is tried */ }
    const now = ctx.getFeet?.()
    if ((!now || far(now, still.position) > NEAR_M) && !ctx.cancelled?.() && typeof ctx.hands.approach === 'function') {
      try { await ctx.hands.approach(still.position, NEAR_M) } catch { /* left */ }
    }
    went++
  }
  const gained = logsHeld(ctx) - before
  ctx.log?.(`プレイヤーモード: 伐った木の落とし物を拾いました（原木 +${Math.max(0, gained)}・${went} 個へ寄りました）`)
  return went
}

module.exports = { pickTreeDrops, RANGE, MAX_DROPS }
