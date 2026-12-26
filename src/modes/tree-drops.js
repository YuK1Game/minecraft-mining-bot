'use strict'

// What a felled tree dropped and the Bot did not walk into is gone to once the tree is down.
//
// finishTree (dragon-tree.js) steps into a log's cell after mining it only when that cell can be stood in; a trunk in
// shallow water leaves water there, and the logs float off beside it. Live 2026-12-10 22:39:11-22:39:37 JST a tree of 7
// logs at the water's edge (15322, 62, 11637) gave none to the bag: two oak logs still floated at (15322.4, 62.6,
// 11636.6) and (15322.0, 62.6, 11638.7), and the Bot walked 128 m off to look for wood. Each drop within RANGE of the
// trunk's foot is walked to once (a walk into its cell, then near it), at most MAX_DROPS, and the gain in logs is said.
const RANGE = 9
const MAX_DROPS = 8
const NEAR_M = 1.2

const far = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)
const logsHeld = ctx => {
  try {
    const bag = ctx.runtime.inventory()
    if (!bag?.known || bag.uncertain || ctx.shared?.inventoryUncertain || !Array.isArray(bag.items)) return null
    return bag.items.filter(i => LOG_ITEM.test(i?.name ?? '') && i.count > 0).reduce((n, i) => n + i.count, 0)
  } catch { return null }
}
function reportLogs (ctx, before, went) {
  const after = logsHeld(ctx)
  if (before == null || after == null || after <= before || ctx.cancelled?.()) return
  ctx.log?.(`プレイヤーモード: 落ちていた原木を拾いました（原木 +${after - before}・${went} 個へ寄りました）`)
}
// Measured flat (logs fall off the crown and roll: 3-8 m from the foot, a few cells lower, live 22:57-22:59 JST).
function dropsNear (ctx, foot, range = RANGE, rise = 8) {
  try {
    return ctx.runtime.host().entities.snapshot().filter(d => d?.position && Number.isFinite(d.position.x) && Math.hypot(d.position.x - foot.x - 0.5, d.position.z - foot.z - 0.5) <= range && Math.abs(d.position.y - foot.y) <= rise)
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
  reportLogs(ctx, before, went)
  return went
}

// Logs lying on the ground near the Bot are taken before another tree is looked for: eight logs of three trees lay
// 3-8 m off while the Bot asked 「log 0/1」 and went to the next tree (live 2026-12-10 22:57-22:59 JST). A drop whose item
// is not named (its kind not received) counts too. Each drop is gone to once (shared.looseDropsTried).
const LOOSE_M = 16, LOOSE_MAX = 4
const { WOOD: LOG_ITEM } = require('./wood-names')
async function pickLooseLogs (ctx) {
  const feet = ctx.getFeet?.()
  if (!feet || ctx.cancelled?.() || typeof ctx.hands?.walk !== 'function') return false
  const tried = ctx.shared ? (ctx.shared.looseDropsTried ??= {}) : {}
  const id = d => String(d.runtimeId ?? d.uniqueId ?? '')
  const loose = dropsNear(ctx, { x: feet.x - 0.5, y: feet.y, z: feet.z - 0.5 }, LOOSE_M, 6)
    .filter(d => (d.name == null || LOG_ITEM.test(d.name)) && id(d) && !tried[id(d)])
    .sort((a, b) => far(a.position, feet) - far(b.position, feet)).slice(0, LOOSE_MAX)
  if (!loose.length) return false
  const keys = Object.keys(tried); if (keys.length > 64) for (const k of keys.slice(0, keys.length - 64)) delete tried[k]
  const before = logsHeld(ctx)
  ctx.log?.(`プレイヤーモード: 新しい木を探す前に、近くの落とし物 ${loose.length} 個を確認します`)
  for (const drop of loose) {
    if (ctx.cancelled?.()) break
    tried[id(drop)] = true
    const at = { x: Math.floor(drop.position.x) + 0.5, y: Math.floor(drop.position.y + 0.05), z: Math.floor(drop.position.z) + 0.5 }
    try { await ctx.hands.walk(at) } catch { /* the next */ }
    const now = ctx.getFeet?.()
    if ((!now || far(now, drop.position) > NEAR_M) && !ctx.cancelled?.() && typeof ctx.hands.approach === 'function') { try { await ctx.hands.approach(drop.position, NEAR_M) } catch { /* left */ } }
  }
  reportLogs(ctx, before, loose.length)
  return true
}

module.exports = { pickTreeDrops, pickLooseLogs, RANGE, MAX_DROPS }
