'use strict'

// The Bot's own tunnel is its way back to the gate, walked by the rule that led out along it (fortress-tunnel.js).
//
// With no crumb to join, the walk back had two rules: toward the nearest cell of the tunnel when that lay more than
// two blocks off, else toward the received cell nearest the gate in a straight line. At the mouth of the tunnel to
// the warped forest the two undo each other: the tunnel comes down its stairs from the east, so from its mouth the
// cell nearest the gate is the ledge outside to the north, and from the ledge the nearest dug cell is the mouth.
// Live 2026-12-10 07:19:54-08:0x JST the Bot went between (1934, 71, 1811) and (1931, 73, 1812) every 1.7 s for
// forty minutes, 356 m from the gate, with two meals left; the standstill watch saw a Bot that moved.
// A straight line says nothing of a way that first leads off; the dug record does. So the walk back asks the tunnel's
// own step with the gate as its goal: the dug cells as a graph (tunnel-trunk.js), a refused walk asked again and then
// searched round, a missing cell opened, a to and fro counted and rested (fortress-tunnel.js TURNS).
// Farther than JOIN_M from the record the place to join is fixed first and approached by the route that digs and
// stacks (place-approach.js). So is the far side of a break in the record: the stairs down to that mouth turn back
// under themselves at (1944, 90-92, 1811), so the upper step's floor is the lower step's headroom and the way up is
// not there; the record from the mouth is 22 cells with nothing gained, and 389 cells to the gate begin one step above
// it (the live record, read 08:04 JST). Asked without this, the tunnel's rule would dig new stairs to its height from
// the mouth. When the tunnel has no way (no pickaxe for a cell that needs one, walled in, the join not
// reached) the open ground is the way for HOLD_MS, and only then is the tunnel asked again: one change of mind in
// five minutes, where there were two in four seconds.
const { BACK_M } = require('./tunnel-way')
const { tunnelStep, leftTo } = require('./fortress-tunnel')
const { trunkSearch, trunkWay, feetCells, MIN_GAIN } = require('./tunnel-trunk')
const { key, isAir, floorOk } = require('./tunnel-cells')
const { approach } = require('./place-approach')

const BEGUN = 16 // dug cells: a tunnel that has left the gate
const JOIN_M = 8 // nearer than this the tunnel's own search joins the record (tunnel-trunk.js REJOIN)
const HOLD_MS = 5 * 60000
const BACK_OPEN = 32 // cells a walk back along its own tunnel may have to open (headroom on stairs dug downward, a fallen cell)

const BEYOND = 24 // cells of the record asked for a way on past a break

const far = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)

// Where the record leads nowhere from `at`: the nearest of its cells the search did not come to from which it leads
// MIN_GAIN nearer the gate than here.
// `standable`: open cells with a floor join the record near the Bot, as in the tunnel's own search.
function beyondBreak (dug, cells, at, left, standable = null) {
  const { path, seen } = trunkSearch(dug, at, left, standable)
  if (path.length) return null
  const beyond = cells.filter(p => !seen.has(key(p)) && far(p, at) <= BACK_M).sort((a, b) => far(a, at) - far(b, at)).slice(0, BEYOND)
  for (const p of beyond) {
    const way = trunkWay(dug, p, left)
    if (way.length && left(way.at(-1)) <= left(at) - MIN_GAIN) return { x: p.x, y: p.y, z: p.z, lead: left(way.at(-1)) }
  }
  return null
}

// → a pending result while the tunnel is the way, null when the walk back is the open ground's (by the gate, no
// tunnel near, or the tunnel held).
// `nearer(place)`: the received cell a walk reaches that lies nearest the place and nearer than here, if any.
// `build`: the route walk's maker, for a test (place-approach.js).
async function tunnelBack (ctx, nether, at, { pending, walk, alive = () => true, now = Date.now(), nearer = null, build = null }) {
  const gate = nether?.gate, plan = nether?.fortressTunnel
  if (!gate || !at || !Array.isArray(plan?.dug) || plan.dug.length < BEGUN) return null
  const state = nether.tunnelBack ??= {}
  if (state.heldUntil > now) return null
  const own = plan.goal?.x === gate.x && plan.goal?.z === gate.z
  // Out of it by the gate: the last steps are the open ground's.
  if (own && plan.done && !plan.walled) return null
  const hold = why => {
    state.heldUntil = now + HOLD_MS
    delete state.join
    ctx.log?.(`プレイヤーモード: 自分で掘った地下通路ではゲートへ戻れないため、${Math.round(HOLD_MS / 60000)} 分は地上の道で戻ります（足 ${at.x}, ${at.y}, ${at.z}・${why}）`)
    return null
  }
  // The place to join is kept until it is reached: the nearest cell asked anew on each step changes with the step.
  // Let go once the Bot stands on it, or has come as near the gate as it led (other rules walked on meanwhile).
  const goal = { x: gate.x, z: gate.z, level: gate.y }, left = leftTo(nether, goal)
  let join = state.join
  if (join && (far(join, at) <= 1.5 || far(join, at) > 2 * BACK_M || Number.isFinite(join.lead) && join.lead > left(at) - MIN_GAIN)) join = null
  if (!join) {
    // A cell to stand in (the record also holds the cells over each).
    const dug = new Set(plan.dug), cells = [...feetCells(dug).values()]
    const near = cells.reduce((best, p) => far(p, at) <= BACK_M && (!best || far(p, at) < far(best, at)) ? p : best, null)
    if (!near) { delete state.join; return null }
    const getBlock = ctx.getBlock
    const standable = p => isAir(getBlock(p.x, p.y, p.z)) && isAir(getBlock(p.x, p.y + 1, p.z)) && floorOk(getBlock(p.x, p.y - 1, p.z))
    join = far(near, at) > JOIN_M ? near : beyondBreak(dug, cells, at, left, standable)
  }
  if (join) {
    state.join = join
    // A walk first, where one leads nearer: under fire by its own stairs the Bot runs (tunnel-way.js).
    const cell = nearer?.(join)
    if (cell && await walk(cell)) return pending(`ゲートへ戻るため、近くの自分で掘った地下通路（${join.x}, ${join.y}, ${join.z}）へ戻ります`)
    const hop = await approach(ctx, at, join, { name: '自分で掘った地下通路', alive, now, build, upTo: 1 })
    if (hop === null) return hold('掘る・積む・足場を置く道でも地下通路へ近づけません')
    return pending(`ゲートへ戻るため、近くの自分で掘った地下通路（${join.x}, ${join.y}, ${join.z}）へ掘る・積む道で近づきます`)
  }
  delete state.join
  if (!state.said) {
    state.said = true
    ctx.log?.(`プレイヤーモード: 帰路の記録がないため、自分で掘った地下通路をゲートまで戻ります（足 ${at.x}, ${at.y}, ${at.z}・ゲートまで約 ${Math.round(Math.hypot(at.x - gate.x, at.z - gate.z))}m）`)
  }
  let noPick = false
  const step = await tunnelStep(ctx, nether, at, goal, {
    pending, walk, recordStep: () => {}, now: () => now, to: 'ゲート', returning: true, toOpen: BACK_OPEN, noPick: () => { noPick = true; return null }
  })
  if (step) return step
  if (noPick) return hold('岩に使えるツルハシがありません')
  if (nether.fortressTunnel?.done && nether.fortressTunnel.walled) return hold('地下通路の先に道が見つかりません')
  return null
}

module.exports = { tunnelBack, beyondBreak, BEGUN, JOIN_M, HOLD_MS, BACK_OPEN }
