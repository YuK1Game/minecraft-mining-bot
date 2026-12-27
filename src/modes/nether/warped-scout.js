'use strict'

// When the fortress trip revealed no warped forest, sample new Nether
// columns from the existing protected tunnel. The waypoints are search
// limits only. Only noteWarped() can turn a biome receipt into a site.
const { TUNNEL_Y, tunnelStep } = require('./fortress-tunnel')
const { center, live, pending } = require('../dragon-nether-portal')
const { recordStep } = require('../dragon-nether-route')
const LEGS = 3
const RANGE = 224
const STALL = 8 * 60000
const flat = (a, b) => Math.hypot(b.x - a.x, b.z - a.z)
const finite = p => Number.isFinite(p?.x) && Number.isFinite(p?.z)

function available (ctx, n) {
  return !!(ctx.shared?.expeditionStarterOnly && n?.roundTrip && n.firstReturned && n.barterExhausted &&
    !n.warped && !n.unsafeExit && finite(n.gate) && finite(n.homeGate) && finite(n.fortress) &&
    (n.forestSearch?.tried?.length ?? 0) < LEGS && typeof ctx.runtime.host?.()?.world?.biomeColumns === 'function')
}

function prepare (ctx, n) {
  if (!available(ctx, n)) return false
  const state = n.forestSearch ??= { tried: [] }
  if (finite(state.goal)) return true
  const gate = n.gate, fort = n.fortress
  const scores = [[1, 0], [0, 1], [-1, 0], [0, -1]].map(([dx, dz]) => ({
    x: gate.x + RANGE * dx, z: gate.z + RANGE * dz, level: TUNNEL_Y,
    score: (gate.x - fort.x) * dx + (gate.z - fort.z) * dz
  })).sort((a, b) => b.score - a.score)
  const choice = scores.find(p => !state.tried.some(q =>
    Math.sign(q.x - gate.x) === Math.sign(p.x - gate.x) && Math.sign(q.z - gate.z) === Math.sign(p.z - gate.z)))
  if (!choice) return false
  // Travelling a shared section of the fortress tunnel is not new
  // terrain. Count its high, near-axis prefix only once per direction.
  const dx = Math.sign(choice.x - gate.x), dz = Math.sign(choice.z - gate.z)
  const covered = new Set()
  for (const text of n.fortressTunnel?.dug ?? []) {
    const [x, y, z] = text.split(',').map(Number)
    const along = (x - gate.x) * dx + (z - gate.z) * dz
    if (along >= 0 && along <= RANGE && Math.abs(y - TUNNEL_Y) <= 12 &&
        Math.abs((x - gate.x) * dz - (z - gate.z) * dx) <= 24) covered.add(Math.floor(along / 16))
  }
  let prefix = 0
  for (let i = 1; i * 16 <= RANGE && covered.has(i); i++) prefix = i * 16
  state.goal = { x: choice.x + prefix * dx, z: choice.z + prefix * dz, level: TUNNEL_Y }
  state.left = RANGE + prefix
  state.idle = 0
  ctx.log?.(`プレイヤーモード: 歪んだ森を探すため、既設の通路${prefix}mの先を最大${RANGE}m調べます（${state.tried.length + 1}/${LEGS}）。`)
  return true
}

function supply (n) {
  const search = n?.forestSearch
  if (!n?.pearlGoal || n.warped || !finite(search?.goal)) return null
  // Budget a two-high corridor and a later descent into the forest.
  return Math.ceil(2 * Math.min(RANGE, Math.max(0, search.left ?? RANGE)) + 144)
}

async function search (ctx, n, at, { now = Date.now(), tunnel = tunnelStep } = {}) {
  if (!n?.pearlGoal || n.warped || n.returning || !live(ctx) || ctx.cancelled?.() ||
      ctx.runtime.raw()?.dimension !== 'nether' || !prepare(ctx, n)) return null
  const s = n.forestSearch, goal = s.goal, distance = flat(at, goal)
  if (distance <= s.left - 4) {
    s.left = Math.ceil(distance)
    s.idle = 0
  } else if (s.seen != null && now > s.seen && now - s.seen < 30000) s.idle += now - s.seen
  s.seen = now
  if (distance > 12 && s.idle < STALL) {
    const result = await tunnel(ctx, n, at, goal, {
      walk: q => live(ctx) && !ctx.cancelled?.() && ctx.hands.walk(center(q)),
      pending, recordStep, to: '歪んだ森の調査地点'
    })
    if (result || !live(ctx) || ctx.cancelled?.() || n.returning) return result ?? pending('地下通路と帰路を再確認します。')
  }
  s.tried.push({ ...goal, left: s.left })
  delete s.goal
  delete s.seen
  n.returning = 'supplies'
  return pending('この方向では歪んだ森を確認できなかったため、記録した通路でゲートへ戻ります。')
}

module.exports = { available, prepare, supply, search, LEGS }
