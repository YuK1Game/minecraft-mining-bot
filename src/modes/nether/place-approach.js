'use strict'

// To a place no walk leads to, by the route that digs, stacks and lays a floor (player-build-walk.js), a hop at a time.
//
// The walk by sectors (dragon-nether-route.js `survey`) takes received cells a walk reaches, and the tunnel
// (fortress-tunnel.js) opens rock with a floor under it. Neither crosses a cavern. Live 2026-12-10 03:43 JST the
// tunnel came out 8 m from the fortress's bricks at (1976, 69, 2094) with no floor ahead (「床なし 2398・溶岩 110」), the
// blazes' spawner was read at (1995, 67, 2117), 27 m off, and the only cells a walk reached lay back in the tunnel:
// the walk went three cells back 「ブレイズのスポナーへ近づきます」, the tunnel three cells forward, every three seconds.
// The planned route (user 2026-11-18: where no walk leads, dig and stack) has a floor laid over a gap as one of its
// steps and keeps off lava. Asked for the whole way it would search the cavern; asked for HOP_M nearer, it plans
// over what is received round the Bot and is asked again from where it ends.
const HOP_M = 8
// Round the Bot first; with no way in that box, the next try looks wider. Live 2027-01-01 17:12 and 17:17 JST: from the
// ledge (-390, 112, 56) to the endermen at (-398, 83, 44), 28 below, the same plan was asked three times and answered
// NO_BUILD_ROUTE, twice over, while the way down began 20 m off at z 75, outside the box (62 steps, found in it wide).
const NEAR_LIMITS = { pad: 10, rise: 6 }
const WIDE_LIMITS = { pad: 24, rise: 6, maxNodes: 40000, maxMs: 4000 }
const AT_M = 3.5 // within the wait's reach of a spawner (blaze-spawner.js WAIT_AT_M 5)
const FAILS = 3 // hops in a row that brought the Bot no nearer
const REST_MS = 60000
const RESTS = 3 // rests in a row: then the place is left to the older rules for LEAVE_MS
const LEAVE_MS = 5 * 60000

const far = (p, place) => Math.hypot(p.x - place.x, p.y - place.y, p.z - place.z)
const cellOf = feet => ({ x: Math.floor(feet.x), y: Math.floor(feet.y + 0.05), z: Math.floor(feet.z) })

// → true: a hop was walked. false: none this time (asked again, or resting). null: left to the caller's older rules.
// `build`: the route walk's maker, for a test (player-build-walk.js `createBuildWalk` when left out).
// `upTo`: how near the place counts as there (a cell to stand on, tunnel-return.js: 1).
async function approach (ctx, at, place, { name = '目的地', alive = () => true, now = Date.now(), build = null, upTo = AT_M } = {}) {
  if (!place || !at || typeof ctx.hands?.walk !== 'function') return null
  const state = ctx.shared ? ctx.shared.netherApproach ??= {} : {}
  const key = `${place.x},${place.y},${place.z}`
  if (state.key !== key) { for (const k of Object.keys(state)) delete state[k]; state.key = key }
  if (state.leftUntil > now) return null
  if (state.restUntil > now) return false
  const from = far(at, place)
  const done = p => far(p, place) <= upTo || far(p, place) <= from - HOP_M
  let out = null
  try {
    const walk = (build ?? require('../player-build-walk').createBuildWalk)({ hands: ctx.hands, getHouse: () => ctx.shared?.playerHouse, log: ctx.log })
    out = await walk(place, { done, aborted: () => !alive(), limits: state.wide ? { ...WIDE_LIMITS } : { ...NEAR_LIMITS } })
  } catch (error) { out = { ok: false, code: String(error?.message ?? error).slice(0, 80) } }
  state.wide = out?.ok !== true && /^(?:NO_BUILD_ROUTE|BUILD_ROUTE_SEARCH_LIMIT)$/.test(out?.code ?? '')
  const feet = ctx.getFeet?.()
  const after = feet ? far(cellOf(feet), place) : from
  if (after <= from - 2) { state.fails = 0; state.rests = 0; return true }
  state.fails = (state.fails ?? 0) + 1
  if (state.fails < FAILS) return false
  state.fails = 0
  state.rests = (state.rests ?? 0) + 1
  const why = String(out?.code ?? out?.reason ?? '理由不明').slice(0, 80)
  if (state.rests >= RESTS) {
    state.rests = 0
    state.leftUntil = now + LEAVE_MS
    ctx.log?.(`プレイヤーモード: ${name}（${place.x}, ${place.y}, ${place.z}）へ掘る・積む・足場を置く道でも近づけないため、${Math.round(LEAVE_MS / 60000)} 分はまわりを歩いて別の道を探します（足 ${at.x}, ${at.y}, ${at.z}・${why}）`)
    return null
  }
  state.restUntil = now + REST_MS
  ctx.log?.(`プレイヤーモード: ${name}（${place.x}, ${place.y}, ${place.z}）へ近づく掘る・積む・足場を置く道が ${FAILS} 回続けて進まなかったため、${Math.round(REST_MS / 1000)} 秒後に計画し直します（足 ${at.x}, ${at.y}, ${at.z}・あと ${Math.round(from)}m・${why}）`)
  return false
}

module.exports = { approach, HOP_M, AT_M, FAILS, REST_MS, RESTS, LEAVE_MS }
