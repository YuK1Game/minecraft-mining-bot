'use strict'

// The way to an enderman received in a cave, with a bound on changing its mind.
//
// Live 2026-12-10 08:26-08:33 JST, overworld cave at (15452,57,11665): the search walked one cell toward a received
// enderman, found no nearer cell to walk on the next step, went one cell toward its own "below" place, and so on,
// every ten seconds for seven minutes: two rules, each succeeding in its own direction, and no pearl.
//
// Here the walk is tried first and a stair step dug toward the enderman when no nearer cell can be walked (the same
// reversible step the search uses to go down). The nearest distance reached is kept by enderman: when it has not come
// down by a metre in NEARER_MS the enderman is left alone for REST_MS and the search goes on to other levels.
const { digStep, distance, navigate } = require('../dragon-stronghold-navigation')

const FAR_M = 9           // within this the lure draws it; no walk is needed
const NEARER_MS = 45000
const REST_MS = 5 * 60000

// → true when a step toward the enderman was taken.
async function chase (ctx, state, mob, { now = Date.now(), walk = navigate, dig = digStep } = {}) {
  const feet = ctx.getFeet()
  if (!mob?.position || !feet) return false
  const d = distance(mob.position, feet)
  if (d <= FAR_M) return false
  const memo = state.chase ??= {}
  for (const id of Object.keys(memo)) if (memo[id].restUntil && memo[id].restUntil <= now) delete memo[id]
  const key = String(mob.runtimeId ?? mob.uniqueId ?? 'enderman')
  const kept = memo[key] ??= { best: d, at: now }
  if (kept.restUntil) return false
  if (d < kept.best - 1) { kept.best = d; kept.at = now }
  if (now - kept.at > NEARER_MS) {
    memo[key] = { restUntil: now + REST_MS }
    ctx.log?.(`プレイヤーモード: 受信したエンダーマン（${Math.round(d)}m 先）へ ${Math.round(NEARER_MS / 1000)} 秒近づけないため、${Math.round(REST_MS / 60000)} 分はこの個体を追わず、洞窟のほかの階を探します`)
    return false
  }
  if (await walk(ctx, state, mob.position)) return true
  return Boolean(await dig(ctx, state, mob.position, mob.position.y < feet.y - 1))
}

module.exports = { chase, FAR_M, NEARER_MS, REST_MS }
