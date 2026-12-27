'use strict'

// At a cliff, a skeleton can knock a player across the portal and off
// the far edge. Extend the existing shelter along the approach side.
// Work from the stairs or the existing corridor. Keep both routes open.
const { cell, center, distance, live, pending } = require('../dragon-nether-portal')
const { checkStep, cellIssue, isAir, key } = require('./tunnel-cells')
const { full, read, available, put } = require('./shelter-blocks')
const portal = b => b?.known === true && /^minecraft:(?:nether_)?portal$/.test(b.name)
const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]]

function screen (get, n) {
  const a = n.shelter?.entrance, tunnel = n.gateMouth
  if (!a || !tunnel || a.y !== n.gate?.y || Math.abs(a.y - tunnel.y) > 1 ||
      Math.abs(a.x - tunnel.x) + Math.abs(a.z - tunnel.z) !== 1) return null
  const exit = checkStep(get, a, tunnel)
  if (!exit.ok || !exit.open.every(p => isAir(read(get, p)))) return null
  for (const [dx, dz] of dirs) for (const side of [1, -1]) {
    const at = (d, s, h = 0) => ({ x: a.x + d * dx + side * s * dz, y: a.y + h, z: a.z + d * dz - side * s * dx })
    const openings = [at(1, 1), at(2, 1)]
    if (!openings.some(p => key(p) === key(n.gate)) ||
        !openings.every(p => portal(read(get, p)) && portal(read(get, p, 1)) && full(read(get, p, -1)))) continue
    const path = [a, at(1, 0), at(2, 0)]
    if (!path.every(p => isAir(read(get, p)) && isAir(read(get, p, 1))) ||
        !path.slice(1).every(p => full(read(get, p, -1)))) continue
    // Climbing back from the low side can leave one hole exactly where
    // the shelter met its stairs. Only repair this received missing floor.
    const gap = full(read(get, a, -1)) ? null : { ...a, y: a.y - 1 }
    if (gap && (!isAir(read(get, gap)) || read(get, gap).protected || read(get, gap).protectionSource ||
        cellIssue(get, gap) || n.fortressTunnel?.dug?.includes(key(gap)) || !full(read(get, tunnel, -1)))) continue
    // Skip a level gate. Require the two air blocks below a drop to be received.
    if (![at(1, 2), at(2, 2)].some(p => isAir(read(get, p, -1)) && isAir(read(get, p, -2)))) continue
    const bases = [at(3, 0), at(2, -1), at(1, -1)]
    const wall = bases.flatMap(p => [p, { ...p, y: p.y + 1 }])
    if (!bases.every(p => full(read(get, p, -1))) || wall.some(p =>
      p.x === tunnel.x && p.z === tunnel.z || n.fortressTunnel?.dug?.includes(key(p)) ||
      !full(read(get, p)) && (!isAir(read(get, p)) || cellIssue(get, p) || read(get, p).protected || read(get, p).protectionSource))) continue
    return { path, wall, gap }
  }
  return null
}

async function step (ctx, n, at, now = Date.now()) {
  const arrival = n.arrival
  const homebound = n.returning === 'secure_pearls' || n.returning === 'pearls'
  if (!arrival?.leftAt || !n.roundTrip || (n.returning && !homebound) || !n.sheltered || !n.shelter?.entrance ||
      (!homebound && now - arrival.leftAt > 15000) || arrival.screenSkipped || !ctx.shared?.expeditionStarterOnly ||
      distance(at, n.shelter.entrance) > (homebound ? 5 : 2) || !ctx.operations?.interactions?.previewPlaceAgainst ||
      portal(read(ctx.getBlock, at))) return null
  const active = () => live(ctx) && !ctx.cancelled?.() && ctx.runtime.raw()?.dimension === 'nether' &&
    ctx.runtime.raw()?.health >= 18 && now - (ctx.shared.travelLastDamageAt ?? -Infinity) > 10000 &&
    ctx.getFeet() && key(cell(ctx.getFeet())) === key(at) && ctx.runtime.inventory()?.known &&
    !ctx.runtime.inventory().uncertain && !ctx.shared.inventoryUncertain
  if (!active()) return null
  const plan = screen(ctx.getBlock, n)
  if (!plan) return null
  const todo = plan.gap ? [plan.gap] : plan.wall.filter(p => !full(read(ctx.getBlock, p)))
  if (!todo.length || available(ctx) < todo.length) return null
  const actors = ctx.runtime.host?.()?.entities?.snapshot?.({ kind: 'all' })
  if (!Array.isArray(actors) || actors.some(a => a.alive !== false && a.dimension === 'nether' &&
    (a.hostile || a.kind === 'player') && (!a.positionKnown || !a.position || distance(a.position, at) < 9))) return null
  if (!plan.path.some(p => key(p) === key(at)) && key(n.gateMouth) !== key(at)) {
    if (!homebound || !plan.gap || arrival.triedMouth || !n.fortressTunnel?.dug?.includes(key(at))) return null
    arrival.triedMouth = true
    if (await ctx.hands.walk(center(n.gateMouth))) return pending('帰りのゲートへ続く通路の床を、地下通路の入口から確認します')
    return null
  }
  let placed = false
  try { placed = await put(ctx, {}, todo[0], active) } catch (error) { if (ctx.signal?.aborted) throw error }
  if (!placed) {
    arrival.screenSkipped = true
    return pending('ゲート脇の防壁は次の往復で再確認します')
  }
  if (plan.gap) return pending('ゲートの囲いと階段の間に足場を置き、床の復旧を確認しました')
  return pending(`ゲートで矢を受けないよう通路の外側に壁を設置しました（${plan.wall.length - todo.length + 1}/${plan.wall.length}）`)
}

module.exports = { screen, step }
