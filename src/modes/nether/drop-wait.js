'use strict'

// A drop that does not come into the bag is left for a while. Live 2026-12-10 04:00:31-04:02 JST the Bot stood on its
// stairs by the gate (1934, 72, 1461) answering 「足場のあるドロップに近づき…」 for a magma cream it never received:
// the walk had arrived, the item stayed in the list, and nothing bounded the wait.
// Only the time of the steps spent on the drop is counted (a fight in between is not the drop's fault).
const SPENT_MS = 12000 // steps spent on one drop before it is left
const STEP_MS = 3000 // one step counts for no more than this
const LEAVE_MS = 10 * 60000
const KEEP = 48

const key = drop => String(drop.runtimeId ?? drop.uniqueId ?? [drop.position.x, drop.position.y, drop.position.z].map(Math.floor).join(','))

function wanted (ctx, drop, now = Date.now()) {
  const shared = ctx.shared
  if (!shared) return true
  const state = shared.netherDropWait ??= {}
  const k = key(drop)
  let s = state[k]
  if (s?.leftUntil) {
    if (now < s.leftUntil) return false
    s = null
  }
  if (!s) {
    const keys = Object.keys(state)
    if (keys.length >= KEEP) for (const old of keys.slice(0, keys.length - KEEP + 1)) delete state[old]
    state[k] = { spent: 0, last: now }
    return true
  }
  s.spent += Math.min(STEP_MS, Math.max(0, now - s.last))
  s.last = now
  if (s.spent < SPENT_MS) return true
  s.leftUntil = now + LEAVE_MS
  const p = drop.position, name = String(drop.name ?? '').replace('minecraft:', '') || 'ドロップ'
  ctx.log?.(`プレイヤーモード: ${name}（${Math.floor(p.x)}, ${Math.floor(p.y)}, ${Math.floor(p.z)}）は ${SPENT_MS / 1000} 秒かけても持ち物に入らないため、${LEAVE_MS / 60000} 分は取りに行きません`)
  return false
}

module.exports = { wanted, SPENT_MS, STEP_MS, LEAVE_MS }
