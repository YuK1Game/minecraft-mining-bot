'use strict'

const { walkableCells } = require('../player-drops')
const { cellsNear } = require('./tunnel-refuge')
const { toCover } = require('./fight-yield')
const { nearPost } = require('./blaze-spawner')
const { key, isAir } = require('./tunnel-cells')

const wall = /^minecraft:(?:nether_bricks?|red_nether_bricks?|netherrack|basalt|blackstone|cobblestone|stone|dirt|obsidian|soul_soil)$/
const mid = p => ({ x: p.x + 0.5, y: p.y, z: p.z + 0.5 })
const cell = p => ({ x: Math.floor(p.x), y: Math.floor(p.y + 0.001), z: Math.floor(p.z) })
const gap = (p, q) => Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z)

// Only a received full block actually between the bodies stops a shot.
// An unknown cell, fence, stair or slab does not prove cover.
function screened (get, from, feet, height) {
  const dx = feet.x - from.x, dy = feet.y + height - from.y - 1.4, dz = feet.z - from.z
  const steps = Math.ceil(Math.hypot(dx, dy, dz) * 5)
  for (let i = 1; i < steps; i++) {
    const t = i / steps
    const b = get(Math.floor(from.x + t * dx), Math.floor(from.y + 1.4 + t * dy), Math.floor(from.z + t * dz))
    if (b?.known && b.boundingBox === 'block' && !b.extra?.length && wall.test(b.name)) return true
  }
  return false
}

function blazeCover (ctx, nether, actors) {
  const feet = ctx.getFeet()
  if (!nearPost(ctx.memory, feet, ctx.getBlock)) return null
  const shooters = actors.filter(a => a.entityType === 'minecraft:blaze' && a.alive !== false &&
    a.positionKnown !== false && a.position && gap(a.position, feet) <= 24)
  if (shooters.length < 2) return null
  const lines = new Map()
  const exposed = p => {
    const id = key(p)
    if (lines.has(id)) return lines.get(id)
    const stand = mid(p)
    const open = shooters.filter(a => gap(a.position, stand) <= 16 &&
      ![0.6, 1.2, 1.62].every(y => screened(ctx.getBlock, a.position, stand, y)))
    lines.set(id, open)
    return open
  }
  const exposure = p => exposed(p).length
  const allow = p => exposure(p) < 2
  let standsByCell
  const reached = () => standsByCell ??= new Map([...walkableCells(ctx.where(), ctx.getBlock,
    ctx.runtime.host?.()?.world?.revision?.()).values()].map(p => [key(p), p]))
  async function retreat () {
    const at = cell(feet), open = exposure(at), dug = nether.fortressTunnel?.dug
    if (open < 2 || !dug?.length || ctx.cancelled?.() || !ctx.hands?.walk) return null
    const stands = cellsNear(new Set(dug), at, ctx.getBlock)
      .filter(p => reached().has(key(p)) && gap(p, at) >= 2 && shooters.every(a => gap(a.position, mid(p)) > 3))
      .map(p => ({ p, risk: exposure(p) })).filter(row => row.risk < 2)
      .sort((a, b) => a.risk - b.risk || gap(a.p, at) - gap(b.p, at))
    if (!stands.length || ctx.cancelled?.()) return null
    const reason = '複数のブレイズの射線を避けるため、戦利品の回収を中断して通路へ下がります。'
    ctx.activity?.(reason)
    const moved = await toCover(ctx, mid(stands[0].p), 3000)
    return moved ? { done: false, reason } : null
  }
  // A safe endpoint on the other side of an exposed crossing does not
  // make a safe walk. Track the first step and re-evaluate after it.
  let local
  function routes () {
    if (local) return local
    const at = cell(feet), goal = nether.blazeSpawner
    const queue = [{ p: at, depth: 0 }], seen = new Set([key(at)])
    let blocked = !allow(at) || !allow(goal)
    for (let i = 0; i < queue.length; i++) {
      const { p, first, depth } = queue[i]
      if (depth >= 4) continue
      for (const [dx, dz] of [[1, 0], [0, 1], [-1, 0], [0, -1]]) {
        for (const dy of [0, 1, -1]) {
          const q = reached().get(key({ x: p.x + dx, y: p.y + dy, z: p.z + dz }))
          if (!q || seen.has(key(q))) continue
          const low = dy > 0 ? p : q
          if (dy && !isAir(ctx.getBlock(low.x, low.y + 2, low.z))) continue
          seen.add(key(q))
          if (!allow(q)) { blocked = true; continue }
          if (actors.some(a => a.hostile && a.entityType !== 'minecraft:blaze' && a.position && gap(a.position, mid(q)) <= 3)) continue
          queue.push({ p: q, first: first ?? q, depth: depth + 1 })
          break
        }
      }
    }
    return (local = { queue, blocked })
  }
  function pickupStep (p) {
    if (!allow(p)) return null
    const row = routes().queue.find(row => key(row.p) === key(p))
    return row?.first ?? row?.p ?? null
  }
  // After stepping back, ordinary survey could walk eight cells straight
  // back through the same opening. Only take a single checked step toward
  // a corner from which one blaze can be fought. Never suppress the sword.
  async function approach (bow, recordStep) {
    const goal = nether.blazeSpawner
    if (!goal || !ctx.hands?.walk || ctx.cancelled?.() || ctx.signal?.aborted ||
        shooters.filter(a => gap(a.position, feet) <= 16).length < 2) return null
    const { queue, blocked } = routes()
    if (!blocked) return null
    const score = p => {
      const line = exposed(p)
      if (line.length >= 2) return Infinity
      if (!line.length) return gap(p, goal)
      const range = gap(mid(p), line[0].position)
      return -16 + (bow ? Math.abs(range - 7) : Math.max(0, range - 2.5))
    }
    queue.sort((a, b) => score(a.p) - score(b.p) || a.depth - b.depth)
    const step = queue[0].first
    const now = (ctx.now ?? Date.now)(), id = key(goal)
    const last = ctx.shared.blazeCorner
    const state = ctx.shared.blazeCorner = { id, seen: now,
      since: last?.id === id && now - last.seen < 10000 ? last.since : now }
    if (now - state.since >= 45000) {
      delete ctx.shared.blazeCorner
      nether.returning = 'supplies'
      nether.returningFor = 'crossfire'
      return { done: false, reason: 'ブレイズの射線が重なり続けるため、通路を戻って再出撃します。' }
    }
    if (!step) return { done: false, reason: '複数のブレイズの射線を横切らず、今の足場から迎撃します。' }
    const reason = '複数のブレイズの射線を避けて、1体ずつ迎撃できる足場へ進みます。'
    ctx.activity?.(reason)
    if (await ctx.hands.walk(mid(step)) && !ctx.cancelled?.() && ctx.getFeet()) recordStep?.(nether, cell(ctx.getFeet()))
    return { done: false, reason }
  }
  return { exposure, allow, retreat, approach, pickupStep, target: exposed(cell(feet))[0] }
}

// A walk back begun only for the overlapping fire ends in the tunnel, out of the blazes' reach, while the health and the
// food are still there: the Bot had walked 500 m home and as far back at health 19.9 (live 2027-01-01 05:52-06:00 JST).
// AGAIN such turns a crossing; after that it goes home as before.
const CLEAR_M = 32, AGAIN = 3
function resumeHunting (ctx, n, { health, fed }) {
  if (n.returning !== 'supplies' || n.returningFor !== 'crossfire' || !n.blazeSpawner) return false
  const feet = ctx.getFeet(), crossing = n.departure?.sequence ?? null
  const turns = n.crossfireTurns?.crossing === crossing ? n.crossfireTurns.count : 0
  if (!feet || !(health >= 18) || !fed || turns >= AGAIN || !(gap(feet, mid(n.blazeSpawner)) >= CLEAR_M)) return false
  n.crossfireTurns = { crossing, count: turns + 1 }
  n.returning = null
  ctx.log?.(`プレイヤーモード: ブレイズから離れ、体力と食料も足りているため、ゲートへは戻らず通路から再出撃します（${turns + 1}/${AGAIN} 回目）`)
  return true
}

module.exports = { resumeHunting, blazeCover, screened, wall }
