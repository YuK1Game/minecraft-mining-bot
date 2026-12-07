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

const { received, pending, live, scope, save, blocked } = require('./mine-common')
const { enterMine, reachLayer, leaveMine } = require('./mine-route')
const { ensureShaft } = require('./mine-shaft')
const { reachStorage } = require('./mine-stock')
const { insideMine } = require('./mine-location')
const { mineWorldScope, sameWorld } = require('./mine-state')
const { matches, count: countMatching } = require('../dragon-supply-kit')

const bare = name => String(name ?? '').replace(/^minecraft:/, '')
const countOf = (ctx, name) => countMatching(name, ctx.runtime?.inventory?.()?.items ?? [])
const SITE_FAIL_LIMIT = 12
const SITE_TIMEOUT_MS = 5 * 60000

// The layer whose recorded chests hold the most of `name`: { layer, stored } or null.
function storedLayer (ctx, branch, name) {
  const seen = ctx.shared?.playerChestMemory?.seen
  if (!seen || !Array.isArray(branch?.plan?.storage)) return null
  try { ctx.shared.playerChestMemory.ensure?.() } catch { /* read back on the next look */ }
  const item = bare(name)
  let best = null
  for (const room of branch.plan.storage) {
    let stored = 0
    for (const pair of room.pairs ?? []) {
      if (!branch.storage?.pairs?.[pair.id]) continue
      const slots = (pair.positions ?? []).map(p => seen.get(`${p.x},${p.y},${p.z}`)).find(Array.isArray)
      stored += (slots ?? []).filter(s => matches(item, s)).reduce((n, s) => n + s.count, 0)
    }
    if (stored > 0 && (!best || stored > best.stored)) best = { layer: room.layer, stored }
  }
  return best
}

function mineCandidates (ctx, { excludeBranch = false } = {}) {
  const mine = ctx.memory?.early?.mine
  if (!mine) return []
  const raw = ctx.runtime?.mineState?.() ?? ctx.runtime?.raw?.()
  const worldScope = mineWorldScope(raw)
  const out = []
  const seenIds = new Set()
  const branch = mine.branch
  if (branch?.plan && !branch.retiring && Array.isArray(branch.plan.storage)) {
    if (!excludeBranch) out.push({ mine: branch, isBranch: true })
    if (branch.plan.id) seenIds.add(branch.plan.id)
  }
  for (const site of mine.sites ?? []) {
    if (!site?.plan || site.retireReason || !site.shaft || !site.plan.shaft?.approach) continue
    if (!Array.isArray(site.plan.storage) || !Object.keys(site.storage?.pairs ?? {}).length) continue
    if (site.plan.id && seenIds.has(site.plan.id)) continue
    if (worldScope && site.plan.scope && !sameWorld(site.plan.scope, worldScope)) continue
    // A retired site is kept frozen in the saved state; the trip writes its intent and route notes on the mine
    // it walks, so it walks a copy (live 2026-12-06 23:42 JST: 「Cannot add property intent, object is not
    // extensible」 at the old mine entrance (15317, 11495)).
    out.push({ mine: Object.isFrozen(site) || !Object.isExtensible(site) ? structuredClone(site) : site, isBranch: false })
    if (site.plan.id) seenIds.add(site.plan.id)
  }
  return out
}

function storedTargets (ctx, name, { excludeBranch = false } = {}) {
  const seen = ctx.shared?.playerChestMemory?.seen
  if (!seen) return []
  try { ctx.shared.playerChestMemory.ensure?.() } catch { /* read back on the next look */ }
  const item = bare(name)
  const feet = ctx.getFeet?.()
  const out = []
  for (const { mine, isBranch } of mineCandidates(ctx, { excludeBranch })) {
    const approach = mine.plan.shaft?.approach
    const distance = feet && approach ? Math.hypot(approach.x - feet.x, approach.z - feet.z) : 0
    const inside = insideMine(ctx, mine)
    for (const room of mine.plan.storage ?? []) {
      let stored = 0
      for (const pair of room.pairs ?? []) {
        if (!mine.storage?.pairs?.[pair.id]) continue
        const slots = (pair.positions ?? []).map(p => seen.get(`${p.x},${p.y},${p.z}`)).find(Array.isArray)
        stored += (slots ?? []).filter(s => matches(item, s)).reduce((n, s) => n + s.count, 0)
      }
      if (stored > 0) out.push({ mine, isBranch, layer: room.layer, stored, distance, inside })
    }
  }
  return out.sort((a, b) => Number(b.inside) - Number(a.inside) || Number(b.isBranch) - Number(a.isBranch) || a.distance - b.distance || b.stored - a.stored)
}

const fetchKey = (ctx, targetMine, name, layer) =>
  JSON.stringify([name, targetMine.plan?.id ?? 'mine', layer, scope(ctx), targetMine.storage?.lastDeposit?.revision ?? 0])

function isChecked (ctx, targetMine, isBranch, tripKey) {
  if (isBranch && targetMine.fetchChecked === tripKey) return true
  return ctx.shared?.mineFetchChecked?.has?.(tripKey) === true
}

function markChecked (ctx, targetMine, isBranch, tripKey) {
  if (ctx.shared) {
    if (!(ctx.shared.mineFetchChecked instanceof Set)) ctx.shared.mineFetchChecked = new Set()
    ctx.shared.mineFetchChecked.add(tripKey)
  }
  if (isBranch) targetMine.fetchChecked = tripKey
}

// A step of the trip, or null when no mine holds it (or it was read already, or the active mine is busy).
async function fetchMine (ctx, { name, target, prepare, enter, excludeBranch = false } = {}) {
  name = bare(name)
  const branch = ctx.memory?.early?.mine?.branch
  if (!ctx.minePorts?.storage?.withdraw || ctx.runtime.raw()?.dimension !== 'overworld') return null
  const request = branch?.request
  // Never while the mine works a vein, a section or a sweep of its own. An order left open is no bar: a coal order met
  // (coal 1/1) but never marked delivered kept the trip from the 8 gravel in the upper room while the arrows waited on
  // flint (live 2026-12-05 13:36-13:43 JST, request {coal, targetHeld 1} with no delivered).
  // When excludeBranch is set (called during mine-supplies for an active mine), archived sites may still supply
  // materials even while a segmentTask is open, without recursing into the active mine's prepare().
  if (branch && (branch.vein || (!excludeBranch && branch.segmentTask) || request?.sweep === true && request.delivered !== true)) return null
  let trip = ctx.shared?.mineFetch
  const activeMine = trip?.mine ?? branch
  if (countOf(ctx, name) >= target || trip?.done === true) {
    if (!trip || trip.name !== name) return null
    if (activeMine && insideMine(ctx, activeMine)) {
      const left = await leaveMine(ctx, activeMine)
      if (!received(left)) return pending(`${name} を取り出したので、採掘場から地上へ戻ります。`, left)
    }
    delete ctx.shared.mineFetch
    trip = null
    if (countOf(ctx, name) >= target) return null
  }
  const candidates = storedTargets(ctx, name, { excludeBranch })
  const found = candidates.find(entry => !isChecked(ctx, entry.mine, entry.isBranch, fetchKey(ctx, entry.mine, name, entry.layer)))
  if (!found) return null
  const { mine: targetMine, isBranch, layer } = found
  const tripKey = fetchKey(ctx, targetMine, name, layer)
  const now = (ctx.now ?? Date.now)()
  if (ctx.shared && trip?.key !== tripKey) {
    ctx.shared.mineFetch = { name, target, key: tripKey, mine: targetMine, isBranch, startedAt: now, fails: 0 }
    const where = isBranch ? '採掘場' : `過去の採掘場 (${Math.floor(targetMine.plan.shaft.approach.x)}, ${Math.floor(targetMine.plan.shaft.approach.z)})`
    ctx.log?.(`プレイヤーモード: ${name} は${where}の収納室（${layer === 'lower' ? '下層' : '上層'}）のチェストに ${found.stored} 個あるため、取りに下ります（持ち物 ${countOf(ctx, name)}、必要 ${target}）`)
  }
  const inside = insideMine(ctx, targetMine)
  const failRetired = async (reason, result) => {
    if (isBranch || !ctx.shared?.mineFetch) return pending(reason, result)
    if (result?.status === 'blocked' || result?.status === 'failed') {
      ctx.shared.mineFetch.fails = (ctx.shared.mineFetch.fails ?? 0) + 1
    } else if (result?.status === 'partial') {
      ctx.shared.mineFetch.fails = 0
    }
    const elapsed = now - (ctx.shared.mineFetch.startedAt ?? now)
    if ((ctx.shared.mineFetch.fails ?? 0) < SITE_FAIL_LIMIT && elapsed < SITE_TIMEOUT_MS) return pending(reason, result)
    if (insideMine(ctx, targetMine)) {
      const left = await leaveMine(ctx, targetMine)
      if (!received(left)) return pending('過去の採掘場から地上へ戻ります。', left)
    }
    markChecked(ctx, targetMine, false, tripKey)
    delete ctx.shared.mineFetch
    ctx.log?.(`プレイヤーモード: 過去の採掘場 (${Math.floor(targetMine.plan.shaft.approach.x)}, ${Math.floor(targetMine.plan.shaft.approach.z)}) の収納室へ到達できないため、ほかのチェスト・手段へ切り替えます（${result?.code ?? 'UNREACHABLE'}）`)
    return null
  }
  const y = targetMine.plan.layers?.find(l => l.id === layer)?.y
  if (!(inside && Number.isFinite(y) && Math.abs((ctx.getFeet()?.y ?? 1e9) - y) <= 2.5)) {
    if (isBranch) {
      const prepared = await prepare(ctx, targetMine, layer, { shaftOnly: true })
      if (!received(prepared)) return pending(`${name} を取りに下りる前に、縦坑の資材を確かめます。`, prepared)
      const entered = await enter(ctx, targetMine, layer)
      if (!received(entered)) return pending('採掘場へ入ります。', entered)
      const shaft = await ensureShaft(ctx, targetMine, layer)
      if (!received(shaft)) return pending('縦坑のはしごを確かめます。', shaft)
    } else {
      if (branch && branch !== targetMine && insideMine(ctx, branch)) {
        const left = await leaveMine(ctx, branch)
        if (!received(left)) return pending(`ほかの採掘場へ ${name} を取りに行くため、現在の採掘場から地上へ戻ります。`, left)
      }
      const entered = await enterMine(ctx, targetMine)
      if (!received(entered)) return failRetired('過去の採掘場へ入ります。', entered)
    }
    const reached = await reachLayer(ctx, targetMine, layer)
    if (!received(reached)) return failRetired(`${name} のある層へ下ります。`, reached)
  }
  const reached = await reachStorage(ctx, targetMine, layer)
  if (!received(reached)) return failRetired(`${name} を採掘場のチェストへ取りに行きます。`, reached)
  const before = scope(ctx)
  const out = await ctx.minePorts.storage.withdraw(
    targetMine.plan,
    isBranch ? { layer, resource: name, targetHeld: target } : { layer, resource: name, targetHeld: target, pairs: targetMine.storage?.pairs }
  )
  if (!live(ctx, before)) return pending(`${name} を取り出します。`, out)
  if (!received(out)) return failRetired(`${name} を採掘場のチェストから取り出します。`, out)
  markChecked(ctx, targetMine, isBranch, tripKey)
  if (ctx.shared) ctx.shared.mineFetch = { name, target, key: tripKey, mine: targetMine, isBranch, done: true }
  if (isBranch && !await save(ctx, targetMine, before)) return pending('取り出した記録を保存します。', blocked('MINE_CHECKPOINT', '取り出した記録を保存します。', 'owner_released'))
  ctx.log?.(`プレイヤーモード: 採掘場のチェストから ${name} を取り出しました（持ち物 ${countOf(ctx, name)}）`)
  const left = await leaveMine(ctx, targetMine)
  if (!received(left)) return pending('採掘場から地上へ戻ります。', left)
  delete ctx.shared?.mineFetch
  return pending(`${name} を採掘場のチェストから取り出しました。`, { status: 'completed', code: 'MINE_FETCH_DONE', serverConfirmed: true })
}

module.exports = { fetchMine, storedLayer, storedTargets }
