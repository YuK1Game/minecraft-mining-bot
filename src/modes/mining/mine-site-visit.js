'use strict'

// A candidate centre is 48 m or more from the home. The server announces columns around the player only,
// and the survey walk is eight level steps on received ground, so a centre the Bot cannot receive from where
// it stands stays unknown: the search deferred it, came to its end, and waited for a terrain packet that
// nothing would bring (live 2026-11-22 17:50 JST - 2026-11-23 06:53 JST: 17 centres, 8 rejected, 9 deferred
// with MINE_OBSERVATION_DEFERRED / MINE_OBSERVATION_NO_SAFE_ROUTE, 「周囲17か所の観測候補を確認しました」
// for thirteen hours, the goal early.diamond held).
//
// When the search is spent, each deferred centre is visited once: the long trip (the one way to "go to a
// place": it comes up from underground and digs or stacks where there is no walk) takes the Bot to the
// centre itself, and the centre is opened again with its walk and request budgets new, because they were
// spent from another place. One visit per centre and search (a new life starts a new search), nearest first.
// A trip that did not arrive spends the visit too. Arriving proves nothing about the terrain: the centre is
// planned from what was received, as before.
const { at, scope, live, save, blocked, stopped, results } = require('./mine-common')
const SPACING = 48, MAX_VISITS = 1, ARRIVED_M = 32

const centreOf = (origin, [dx, dz]) => ({ x: Math.floor(origin.x + dx * SPACING), z: Math.floor(origin.z + dz * SPACING) })
const away = (ctx, p) => { const feet = ctx.getFeet(); return feet ? Math.hypot(feet.x - p.x, feet.z - p.z) : Infinity }
// Survey walks toward a centre are for one the Bot stands near. A far one is deferred after its requests and
// left to the visit.
const withinWalk = (ctx, search, offset) => !search.origin || !offset || away(ctx, centreOf(search.origin, offset)) <= SPACING

async function visitDeferred (ctx, search, offsets) {
  if (typeof ctx.travelTo !== 'function' || !search.origin) return null
  const before = scope(ctx), visited = search.visited ??= {}
  const next = Object.values(search.deferred ?? {}).filter(wait => offsets[wait.index] && (visited[wait.index] ?? 0) < MAX_VISITS)
    .map(wait => ({ wait, centre: centreOf(search.origin, offsets[wait.index]) })).sort((a, b) => away(ctx, a.centre) - away(ctx, b.centre) || a.wait.index - b.wait.index)[0]
  if (!next) return null
  const { wait, centre } = next, index = wait.index, name = `採掘候補 ${index + 1}/${offsets.length}`
  // The visit is spent before any input is sent, so a restart cannot repeat a trip without end.
  visited[index] = (visited[index] ?? 0) + 1
  if (!await save(ctx, null, before)) { visited[index]--; return { result: blocked('MINE_CHECKPOINT', '採掘候補へ行く予定を保存します。', 'owner_released') } }
  if (away(ctx, centre) > ARRIVED_M) {
    ctx.log?.(`プレイヤーモード: ${name} は、ここからは地形を受信できないため、その場所 (${centre.x}, ${centre.z}) へ行って調べます（残り ${Math.round(away(ctx, centre))}m）`)
    let trip
    try { trip = await ctx.travelTo({ destination: centre }, { aborted: () => !live(ctx, before) }) } catch (error) {
      if (!live(ctx, before)) return { result: stopped() }
      ctx.log?.(`プレイヤーモード: ${name} への長距離移動を始められません（${String(error?.code ?? error?.message ?? error).slice(0, 80)}）。ほかの候補を先に調べます`)
      return { result: blocked('MINE_SITE_VISIT_UNAVAILABLE', '採掘候補への長距離移動を始められません。', 'now') }
    }
    if (!live(ctx, before)) return { result: stopped() }
    if (away(ctx, centre) > ARRIVED_M) {
      ctx.log?.(`プレイヤーモード: ${name} の場所へ着けませんでした（残り ${Math.round(away(ctx, centre))}m、${trip?.reason ?? trip?.ended ?? '理由不明'}）。ほかの候補を先に調べます`)
      return { result: blocked('MINE_SITE_VISIT_INCOMPLETE', '採掘候補の場所へ着けませんでした。ほかの候補を先に調べます。', 'now') }
    }
  }
  search.index = index
  search.wait = { revision: null, requestKey: wait.requestKey, index, code: wait.code, cells: wait.cells, ...(wait.revisits ? { revisits: wait.revisits } : {}) }
  delete search.deferred[index]
  if (!await save(ctx, null, before)) return { result: blocked('MINE_CHECKPOINT', '採掘候補に着いた記録を保存します。', 'owner_released') }
  ctx.log?.(`プレイヤーモード: ${name} の場所に着きました。ここで受信した地形から採掘場を計画し直します`)
  return { result: results.partial('MINE_SITE_VISITED', { progress: { candidate: index } }) }
}

// The lower layer of a standing mine is planned from cells as far as the far end of its 128-block rectangle, and from
// the shaft those are never received: the survey walk stays on the surface within eight steps, and the search waited
// for a terrain packet that nothing would bring (live 2026-12-02 19:57-20:43 JST, goal early.diamond: 48 probe cells
// at y -56/-40/-24, 85-130 m south of the shaft, all unknown, 「既設の上層を保持しています。下層の受信が変わるまで観測
// 移動を繰り返しません」 for 45 minutes). The Bot goes once over the middle of the cells still unknown, by the long trip;
// the mine's own way back (observeExtension `enterMine`) brings it home, and the plan is made again from what was received.
// One visit per place (rounded to 32 m) and mine.
async function visitUnknownCells (ctx, branch, cells) {
  if (typeof ctx.travelTo !== 'function' || !branch || !Array.isArray(cells)) return null
  const unknown = cells.filter(p => at(ctx, p)?.known !== true)
  if (!unknown.length) return null
  const centre = { x: Math.floor(unknown.reduce((sum, p) => sum + p.x, 0) / unknown.length), z: Math.floor(unknown.reduce((sum, p) => sum + p.z, 0) / unknown.length) }
  if (away(ctx, centre) <= ARRIVED_M) return null
  const before = scope(ctx), visits = branch.unknownVisits ??= {}, id = `${Math.round(centre.x / 32)},${Math.round(centre.z / 32)}`
  if ((visits[id] ?? 0) >= MAX_VISITS) return null
  visits[id] = (visits[id] ?? 0) + 1
  if (!await save(ctx, branch, before)) { visits[id]--; return blocked('MINE_CHECKPOINT', '下層の地形を受信しに行く予定を保存します。', 'owner_released') }
  ctx.log?.(`プレイヤーモード: 下層の地形 ${unknown.length} マスはここから受信できないため、その上 (${centre.x}, ${centre.z}) へ行って受信します（残り ${Math.round(away(ctx, centre))}m）`)
  let trip
  try { trip = await ctx.travelTo({ destination: centre }, { aborted: () => !live(ctx, before) }) } catch (error) {
    if (!live(ctx, before)) return stopped()
    return blocked('MINE_SITE_VISIT_UNAVAILABLE', '下層の地形を受信しに行く長距離移動を始められません。', 'now')
  }
  if (!live(ctx, before)) return stopped()
  // Arriving sends the columns' surface only: the deep sections come when asked for (live 2026-12-02 20:53 JST, over
  // the cells and still 48 of 48 unknown). Asked for here, with the observation's own short waits.
  for (let i = 0; i < 3 && unknown.some(p => at(ctx, p)?.known !== true); i++) {
    try { await ctx.minePorts?.observe?.({ cells: unknown.filter(p => at(ctx, p)?.known !== true), reason: 'MINE_TERRAIN_UNKNOWN' }) } catch { break }
    if (!live(ctx, before)) return stopped()
    if (unknown.some(p => at(ctx, p)?.known !== true)) await new Promise(resolve => setTimeout(resolve, 1000))
  }
  const left = unknown.filter(p => at(ctx, p)?.known !== true).length
  ctx.log?.(`プレイヤーモード: 下層の地形を受信しに行きました（残り ${Math.round(away(ctx, centre))}m、未受信 ${unknown.length} → ${left} マス${trip?.reason ? `、${String(trip.reason).slice(0, 60)}` : ''}）`)
  return results.partial('MINE_OBSERVATION_RECEIVED', { progress: { unknownBefore: unknown.length, unknownAfter: left } })
}

module.exports = { visitDeferred, visitUnknownCells, centreOf, withinWalk, SPACING, MAX_VISITS, ARRIVED_M }
