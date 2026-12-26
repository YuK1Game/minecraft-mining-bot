'use strict'

const { standClearOfLava } = require('../../actions/obsidian-mining-safety')
const { solid, open, standY, received, scope, live } = require('../mining/mine-common')
const { sameWorld, mineWorldScope } = require('../mining/mine-state')
const { insideMine } = require('../mining/mine-location')
const { firstFrameOrder } = require('./gate-excavation')

// The search often cuts a long, nearly horizontal tunnel. The ordinary
// surface exit looks for an uphill route. First try walking back through
// received open cells to the bottom landing, without cutting a shortcut.
async function dryReturn (get, feet, landing, enemies, cancelled) {
  const goal = p => Math.floor(landing.x) === p.x && Math.floor(landing.z) === p.z && Math.abs(landing.y - p.y) < 0.1
  const visited = new Set(), queue = []
  const add = (x, y, z, parent) => {
    const id = [x, y, z].join()
    if (visited.has(id) || Math.abs(y - feet.y) > 10) return
    const floor = get(x, y - 1, z)
    if (!solid(floor) || !open(get(x, y, z)) || !open(get(x, y + 1, z)) ||
        get(x, y - 2, z)?.known !== true || !standClearOfLava(get, { x, y, z })) return
    const at = standY(floor, y)
    if (Math.abs(at - (parent?.y ?? feet.y)) > (parent ? 1.01 : 0.13)) return
    if (enemies.some(e => !e.position || e.positionKnown === false ||
      Math.hypot(x + 0.5 - e.position.x, at - e.position.y, z + 0.5 - e.position.z) < (e.entityType === 'minecraft:warden' ? 32 : 9))) return
    visited.add(id)
    queue.push({ x, y: at, z, parent })
  }
  add(Math.floor(feet.x), Math.ceil(feet.y - 0.05), Math.floor(feet.z), null)
  for (let i = 0; i < queue.length && i < 4096; i++) {
    if (i && i % 64 === 0) await new Promise(resolve => setImmediate(resolve))
    if (cancelled()) return null
    const p = queue[i]
    if (goal(p)) {
      const path = []
      for (let node = p; node.parent; node = node.parent) path.push({ x: node.x + 0.5, y: node.y, z: node.z + 0.5 })
      return path.reverse()
    }
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      for (const dy of [0, 1, -1]) add(p.x + dx, Math.ceil(p.y) + dy, p.z + dz, p)
    }
  }
  return null
}

async function returnGateLoad (ctx) {
  const branch = ctx.memory?.early?.mine?.branch, plan = branch?.plan, feet = ctx.getFeet()
  if (!ctx.shared?.expeditionStarterOnly || !firstFrameOrder(ctx.memory) || !ctx.minePorts?.walk ||
      !feet || !branch?.shaft || branch.retiring || branch.segmentTask || branch.pendingAction || branch.vein ||
      !sameWorld(plan?.scope, mineWorldScope(ctx.runtime.mineState?.() ?? ctx.runtime.raw()))) return null
  const before = scope(ctx)
  if (!live(ctx, before)) return null
  if (insideMine(ctx, branch)) {
    const reason = '黒曜石を持って採掘場のはしごで地上へ戻ります。'
    ctx.activity?.(reason)
    const result = await require('../mining/mine-route').leaveMine(ctx, branch)
    return { done: false, reason: result.detail || reason, result }
  }
  // Once the surface destination is within 64 m the local approach takes
  // over. It cannot reach a frame almost directly above a deep cave.
  const site = ctx.memory.nether.site
  const below = site.y - feet.y > 8 && Math.hypot(site.x - feet.x, site.y - feet.y, site.z - feet.z) <= 64
  if (below && typeof ctx.climbUp === 'function' &&
      !require('../player-surface').openAbove(ctx.getBlock, Math.floor(feet.x), Math.floor(feet.y), Math.floor(feet.z))) {
    const reason = '黒曜石を持ってゲート建築地点の近くまで上っています。'
    ctx.activity?.(reason)
    const up = await ctx.climbUp({ force: true })
    if (!live(ctx, before) || up?.rose || up?.code === 'MINE_SHAFT_EXIT' || Math.abs(ctx.getFeet().y - feet.y) >= 1) return { done: false, reason }
  }
  if (below && ctx.hands?.block && ctx.hands?.feet) {
    // Open sky at the bottom of a ravine does not mean surface height.
    // Take a short stair to a received ledge, or a lift toward the rim.
    const build = require('../player-build-walk').createBuildWalk({ hands: ctx.hands, getHouse: () => ctx.shared.playerHouse, log: ctx.log })
    const ledge = require('../player-stair-out').climbTarget({ block: ctx.getBlock, feet, minRise: 3, maxRise: 8, range: 10 })
    const rise = Math.floor(feet.y) + 5
    const target = ledge?.target ?? { x: Math.floor(feet.x) + Math.sign(site.x - feet.x) * 3, y: rise, z: Math.floor(feet.z) + Math.sign(site.z - feet.z) * 3 }
    const reason = '黒曜石を持って谷底からゲートに向かい、足場を作って上ります。'
    ctx.activity?.(reason)
    const out = await build(target, { done: ledge?.done ?? (cell => cell.y >= rise), aborted: ctx.cancelled,
      limits: { pad: 4, rise: 6, maxMs: 450, maxNodes: 1800, greed: 5 } })
    if (!live(ctx, before) || out?.ok || out?.moved > 0) return { done: false, reason }
  }
  if (feet.y >= 0 || Math.abs(feet.y - plan.shaft.bottomY) > 8) return null
  const lower = plan.layers.find(l => l.y === plan.shaft.bottomY)
  const landing = lower && branch.shaft.landings?.[lower.id] && branch.lobbyReady?.[lower.id] &&
    plan.shaft.landings.find(l => l.layer === lower.id)?.stand
  const enemies = ctx.runtime.hostiles?.()
  if (!landing || !Array.isArray(enemies)) return null
  const key = [before, plan.id].join('/')
  const state = ctx.shared.gateReturn?.key === key ? ctx.shared.gateReturn : (ctx.shared.gateReturn = { key, misses: 0 })
  if (state.misses >= 2) return null
  const path = await dryReturn(ctx.getBlock, feet, landing, enemies, ctx.cancelled)
  if (!path?.length || !live(ctx, before)) return null
  const reason = `黒曜石を持って採掘場のはしごへ戻っています（残り${path.length}マス）。`
  ctx.activity?.(reason)
  const result = await ctx.minePorts.walk(path[Math.min(path.length, state.misses ? 1 : 8) - 1])
  state.misses = received(result) ? 0 : state.misses + 1
  return { done: false, reason, result }
}

// Walking the last few metres may end on a cliff or in a tree. A long
// trip will already consider a target within 20 horizontal metres reached.
async function reachFrame (ctx, site) {
  const distance = p => Math.hypot(p.x - site.x, p.y - site.y, p.z - site.z)
  const from = ctx.getFeet()
  const stop = () => ctx.cancelled?.() || ctx.aborted?.() || ctx.signal?.aborted
  if (stop() || await ctx.hands.approach({ x: site.x + 0.5, y: site.y, z: site.z + 0.5 }, 5) || stop()) return
  const feet = ctx.getFeet()
  if (!feet || distance(feet) <= 12 || distance(from) - distance(feet) > 2) return
  if (Math.round(Math.hypot(feet.x - site.x, feet.z - site.z)) > 20 && typeof ctx.travelTo === 'function') {
    const trip = await ctx.travelTo({ destination: { x: site.x, y: site.y, z: site.z } }, { aborted: ctx.aborted })
    if (stop() || trip?.ended !== 'spent') return
  }
  if (!ctx.hands.block || !ctx.hands.feet || stop()) return
  const walk = require('../player-build-walk').createBuildWalk({ hands: ctx.hands, getHouse: () => ctx.shared?.playerHouse, log: ctx.log })
  await walk({ x: site.x, y: site.y, z: site.z + 2 }, {
    done: cell => distance(cell) < 7 && Math.abs(cell.y - site.y) <= 2, aborted: stop,
    limits: { rise: 8, pad: 6, maxNodes: 3200, maxMs: 600, greed: 4 }
  })
}

module.exports = { returnGateLoad, reachFrame }
