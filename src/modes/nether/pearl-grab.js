'use strict'

// A pearl lying close by is picked up before the walk away for health.
//
// The heal comes before the hunt's own steps, and so before its pick-up: live 2026-12-11 03:15:59 JST an enderman
// died 2.4 m from the Bot at health 11.1, and three seconds later the heal walked it 11 m off to its tunnel; the drop
// (none or one) was never looked at. A pearl within GRAB_M is walked to first while the health is not too low and no
// blow has come in HIT_MS, for SPENT_MS a pearl at most; then it is left for LEAVE_MS (the hunt's own pick-up and
// pearl-drop.js have it after the heal).
const { nearby } = require('../dragon-nether-route')

const PEARL = 'minecraft:ender_pearl'
const GRAB_M = 8
const MIN_HEALTH = 8
const HIT_MS = 3000
const FOE_M = 4
const SPENT_MS = 12000
const LEAVE_MS = 5 * 60000
const KEEP = 16

const far = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)
const key = d => String(d.runtimeId ?? d.uniqueId ?? `${Math.floor(d.position.x)},${Math.floor(d.position.y)},${Math.floor(d.position.z)}`)
const NEUTRAL = /^minecraft:(?:enderman|zombie_pigman|zombified_piglin|strider|item|xp_orb)$/

// → a heal result while a pearl close by is walked to, else null.
async function grab (ctx, feet, { health, hitAt = 0, hostiles = [], now = Date.now() } = {}) {
  if (!feet || !(health >= MIN_HEALTH) || now - hitAt < HIT_MS) return null
  if ((hostiles ?? []).some(a => a?.position && !NEUTRAL.test(a.entityType ?? '') && far(a.position, feet) <= FOE_M)) return null
  let drops = []
  try { drops = nearby(ctx, GRAB_M).filter(a => a.kind === 'item' && a.name === PEARL) } catch { return null }
  const state = ctx.shared ? ctx.shared.netherPearlGrab ??= {} : {}
  const drop = drops
    .filter(d => !(state[key(d)]?.leftUntil > now))
    .sort((a, b) => far(a.position, feet) - far(b.position, feet))[0]
  if (drop) require('./warped-forest').seenPearl(ctx, [drop], now)
  if (!drop) return null
  const k = key(drop)
  const keys = Object.keys(state)
  if (!state[k] && keys.length >= KEEP) for (const old of keys.slice(0, keys.length - KEEP + 1)) delete state[old]
  let mark = state[k] ??= { since: now }
  if (mark.leftUntil) mark = state[k] = { since: now, said: mark.said }
  if (now - mark.since > SPENT_MS) { mark.leftUntil = now + LEAVE_MS; return null }
  if (!mark.said) {
    mark.said = true
    const p = drop.position
    ctx.log?.(`プレイヤーモード: 回復の前に、すぐそばのエンダーパール（${Math.floor(p.x)}, ${Math.floor(p.y)}, ${Math.floor(p.z)}・${Math.round(far(p, feet))}m）を拾います`)
  }
  const walked = await ctx.hands.walk({ x: drop.position.x, y: Math.floor(drop.position.y + 0.05), z: drop.position.z })
  if (!walked) { mark.leftUntil = now + LEAVE_MS; return null }
  return { phase: 'recovering', reason: '回復の前に、すぐそばのエンダーパールを拾います。' }
}

module.exports = { grab, GRAB_M, MIN_HEALTH, HIT_MS, SPENT_MS, LEAVE_MS }
