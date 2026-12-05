'use strict'

// Something the mine banked is taken back out of its layer's chests when the surface needs it (owner 2026-12-05 07:09
// JST: 「基本的にブランチマイニング時に掘れたものはチェストに預け、必要なときに取り出して使うようにして」).
// The chests on the surface are read by the supplies (dragon-stored-items.js), but a layer's room lies 100 m and more
// down the shaft, out of their reach: the 18 gravel stored with the mine's cargo at 12:10 lay in the lower room while
// the Bot walked six surface cells out of reach for flint (live 2026-12-05 12:10-12:40 JST, 「arrow 30/32 ← flint 0/1」,
// gravel 0, (15358,-55,11503) gravel 18).
//
// One trip: down the shaft, to the room, the chest's stock withdrawn up to the target, and back up. A room read once
// for this name, life and deposit revision is not read again (as the mine's own stock check, mine-stock.js).

const { count, received, pending, live, scope, save, blocked } = require('./mine-common')
const { reachLayer, leaveMine } = require('./mine-route')
const { ensureShaft } = require('./mine-shaft')
const { reachStorage } = require('./mine-stock')
const { insideMine } = require('./mine-location')

const bare = name => String(name ?? '').replace(/^minecraft:/, '')

// The layer whose recorded chests hold the most of `name`: { layer, stored } or null.
function storedLayer (ctx, branch, name) {
  const seen = ctx.shared?.playerChestMemory?.seen
  if (!seen || !Array.isArray(branch?.plan?.storage)) return null
  try { ctx.shared.playerChestMemory.ensure?.() } catch { /* read back on the next look */ }
  let best = null
  for (const room of branch.plan.storage) {
    let stored = 0
    for (const pair of room.pairs ?? []) {
      if (!branch.storage?.pairs?.[pair.id]) continue
      const slots = (pair.positions ?? []).map(p => seen.get(`${p.x},${p.y},${p.z}`)).find(Array.isArray)
      stored += (slots ?? []).filter(s => bare(s?.name) === name && s.count > 0).reduce((n, s) => n + s.count, 0)
    }
    if (stored > 0 && (!best || stored > best.stored)) best = { layer: room.layer, stored }
  }
  return best
}

const fetchKey = (ctx, branch, name, layer) => JSON.stringify([name, layer, scope(ctx), branch.storage?.lastDeposit?.revision ?? 0])

// A step of the trip, or null when the mine has none of it (or it was read already, or the mine is busy).
async function fetchMine (ctx, { name, target, prepare, enter } = {}) {
  name = bare(name)
  const branch = ctx.memory?.early?.mine?.branch
  if (!branch?.plan || branch.retiring || !ctx.minePorts?.storage?.withdraw || ctx.runtime.raw()?.dimension !== 'overworld') return null
  const request = branch.request
  // Never while the mine works a vein, a section or a sweep of its own. An order left open is no bar: a coal order met
  // (coal 1/1) but never marked delivered kept the trip from the 8 gravel in the upper room while the arrows waited on
  // flint (live 2026-12-05 13:36-13:43 JST, request {coal, targetHeld 1} with no delivered).
  if (branch.vein || branch.segmentTask || request?.sweep === true && request.delivered !== true) return null
  const trip = ctx.shared?.mineFetch
  const inside = insideMine(ctx, branch)
  if (count(ctx, name) >= target || trip?.done === true) {
    if (!trip || trip.name !== name) return null
    if (inside) {
      const left = await leaveMine(ctx, branch)
      if (!received(left)) return pending(`${name} を取り出したので、採掘場から地上へ戻ります。`, left)
    }
    delete ctx.shared.mineFetch
    return null
  }
  const found = storedLayer(ctx, branch, name)
  if (!found) return null
  const tripKey = fetchKey(ctx, branch, name, found.layer)
  if (branch.fetchChecked === tripKey) return null
  if (ctx.shared && trip?.key !== tripKey) {
    ctx.shared.mineFetch = { name, key: tripKey }
    ctx.log?.(`プレイヤーモード: ${name} は採掘場の収納室（${found.layer === 'lower' ? '下層' : '上層'}）のチェストに ${found.stored} 個あるため、取りに下ります（持ち物 ${count(ctx, name)}、必要 ${target}）`)
  }
  const layer = found.layer
  const y = branch.plan.layers?.find(l => l.id === layer)?.y
  if (!(inside && Number.isFinite(y) && Math.abs((ctx.getFeet()?.y ?? 1e9) - y) <= 2.5)) {
    const prepared = await prepare(ctx, branch, layer, { shaftOnly: true })
    if (!received(prepared)) return pending(`${name} を取りに下りる前に、縦坑の資材を確かめます。`, prepared)
    const entered = await enter(ctx, branch, layer)
    if (!received(entered)) return pending('採掘場へ入ります。', entered)
    const shaft = await ensureShaft(ctx, branch, layer)
    if (!received(shaft)) return pending('縦坑のはしごを確かめます。', shaft)
    const reached = await reachLayer(ctx, branch, layer)
    if (!received(reached)) return pending(`${name} のある層へ下ります。`, reached)
  }
  const reached = await reachStorage(ctx, branch, layer)
  if (!received(reached)) return pending(`${name} を採掘場のチェストへ取りに行きます。`, reached)
  const before = scope(ctx)
  const out = await ctx.minePorts.storage.withdraw(branch.plan, { layer, resource: name, targetHeld: target })
  if (!live(ctx, before)) return pending(`${name} を取り出します。`, out)
  if (!received(out)) return pending(`${name} を採掘場のチェストから取り出します。`, out)
  branch.fetchChecked = tripKey
  if (ctx.shared) ctx.shared.mineFetch = { name, key: tripKey, done: true }
  if (!await save(ctx, branch, before)) return pending('取り出した記録を保存します。', blocked('MINE_CHECKPOINT', '取り出した記録を保存します。', 'owner_released'))
  ctx.log?.(`プレイヤーモード: 採掘場のチェストから ${name} を取り出しました（持ち物 ${count(ctx, name)}）`)
  const left = await leaveMine(ctx, branch)
  if (!received(left)) return pending('採掘場から地上へ戻ります。', left)
  delete ctx.shared?.mineFetch
  return pending(`${name} を採掘場のチェストから取り出しました。`, { status: 'completed', code: 'MINE_FETCH_DONE', serverConfirmed: true })
}

module.exports = { fetchMine, storedLayer }
