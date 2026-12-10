'use strict'

// A pearl on the ground that no walk leads to is gone to by the route that digs, stacks and lays a floor.
//
// The hunt's own pick-up (`retrieve`, dragon-nether-route.js) walks to a drop only when a cell a walk reaches lies
// beside it, and says nothing of one it leaves. An enderman is killed where it stood: on a ledge, across a gap, a
// level under the Bot. Live 2026-12-10 11:25:29 JST the second enderman died at the hole's mouth and the bag stayed
// at one pearl; the log could not tell "none dropped" (the drop is none or one) from "one lay out of a walk's reach".
// Every pearl item received is said once, with its place; the nearest is gone to (place-approach.js, a hop at a
// time), for SPENT_MS of this step's own time at most (NEAR_MS standing beside it), and then left for LEAVE_MS: no
// wait without an end. While one is gone to the hunt's other steps wait, so that two rules do not pull the Bot in turn.
const { approach } = require('./place-approach')

const RANGE = 40
const SPENT_MS = 90000
const STEP_MS = 3000
const LEAVE_MS = 10 * 60000
const KEEP = 32
const NEAR_M = 1.6
const NEAR_MS = 6000

const far = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)
const cellOf = p => ({ x: Math.floor(p.x), y: Math.floor(p.y + 0.05), z: Math.floor(p.z) })
const key = drop => String(drop.runtimeId ?? drop.uniqueId ?? Object.values(cellOf(drop.position)).join(','))

// drops: the pearl items received. → a pending result while one is gone to, else null.
async function step (ctx, at, drops, hunt, { pending, now = Date.now(), alive = () => true, build = null } = {}) {
  const state = ctx.shared ? ctx.shared.netherPearlDrop ??= {} : {}
  const feet = ctx.getFeet()
  const list = (drops ?? []).filter(d => d?.position && far(d.position, feet) <= RANGE).sort((a, b) => far(a.position, feet) - far(b.position, feet))
  for (const drop of list) {
    const k = key(drop), c = cellOf(drop.position)
    if (!state[k]) {
      const keys = Object.keys(state)
      if (keys.length >= KEEP) for (const old of keys.slice(0, keys.length - KEEP + 1)) delete state[old]
      state[k] = { spent: 0, last: now }
      hunt.dropsSeen = (hunt.dropsSeen ?? 0) + 1
      ctx.log?.(`プレイヤーモード: エンダーパールが落ちています（${c.x}, ${c.y}, ${c.z}・足から ${Math.round(far(drop.position, feet))}m）。歩いて届かなければ、掘る・積む道で取りに行きます`)
    }
  }
  for (const drop of list) {
    const s = state[key(drop)], c = cellOf(drop.position)
    if (s.leftUntil) { if (now < s.leftUntil) continue; s.leftUntil = 0; s.spent = 0; s.near = 0; s.nearLast = now }
    s.spent += Math.min(STEP_MS, Math.max(0, now - s.last))
    s.last = now
    const leave = why => {
      s.leftUntil = now + LEAVE_MS
      ctx.log?.(`プレイヤーモード: 落ちたエンダーパール（${c.x}, ${c.y}, ${c.z}）は${why}ため、${LEAVE_MS / 60000} 分は取りに行きません`)
    }
    if (s.spent > SPENT_MS) { leave(` ${SPENT_MS / 1000} 秒かけても持ち物に入らない`); continue }
    // Beside it the game takes it into the bag by itself; one that stays out (inside a block, under a slab) is left.
    if (far(drop.position, feet) <= NEAR_M) {
      s.near = (s.near ?? 0) + Math.min(STEP_MS, Math.max(0, now - (s.nearLast ?? now)))
      s.nearLast = now
      if (s.near > NEAR_MS) { leave('そばに立っても持ち物に入らない'); continue }
      return pending('落ちたエンダーパールを拾います')
    }
    const hop = await approach(ctx, at, c, { name: '落ちたエンダーパール', alive, now, build, upTo: 1 })
    if (hop === null) { leave('掘る・積む道でも近づけない'); continue }
    return pending('落ちたエンダーパールへ、掘る・積む道で近づきます')
  }
  return null
}

module.exports = { step, RANGE, SPENT_MS, NEAR_MS, LEAVE_MS }
