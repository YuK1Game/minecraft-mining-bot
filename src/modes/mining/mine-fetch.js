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
const roomLevel = ({ mine, layer }) => {
  const y = mine.plan.layers?.find(row => row.id === layer)?.y
  return Number.isFinite(y) ? `Y${y}` : layer === 'upper' ? '上層' : layer === 'lower' ? '下層' : layer
}
const SITE_FAIL_LIMIT = 12
const SITE_TIMEOUT_MS = 5 * 60000

// The layer whose recorded chests hold the most of `name`: { layer, stored } or null.
function storedLayer (ctx, branch, name, eligible = () => true) {
  const seen = ctx.shared?.playerChestMemory?.seen
  if (!seen || !Array.isArray(branch?.plan?.storage)) return null
  try { ctx.shared.playerChestMemory.ensure?.() } catch { /* read back on the next look */ }
  const item = bare(name)
  let best = null
  for (const room of branch.plan.storage) {
    if (!eligible(room.layer)) continue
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

function mineCandidates (ctx) {
  const mine = ctx.memory?.early?.mine
  if (!mine) return []
  const raw = ctx.runtime?.mineState?.() ?? ctx.runtime?.raw?.()
  const worldScope = mineWorldScope(raw)
  const out = []
  const seenIds = new Set()
  const branch = mine.branch
  if (branch?.plan && !branch.retiring && Array.isArray(branch.plan.storage)) {
    out.push({ mine: branch, isBranch: true })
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

function storedTargets (ctx, name, want = 0) {
  const seen = ctx.shared?.playerChestMemory?.seen
  if (!seen) return []
  try { ctx.shared.playerChestMemory.ensure?.() } catch { /* read back on the next look */ }
  const item = bare(name)
  const feet = ctx.getFeet?.()
  const out = []
  for (const { mine, isBranch } of mineCandidates(ctx)) {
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
  // A room that alone holds what is missing goes before nearer ones that do not: for 7 diamonds the old mine's upper
  // room with 1 was walked to first, its entrance refused after three minutes, and the room with 7 came after (live
  // 2026-12-11 12:07:39-12:11:05 JST, (15358, 11501) MINE_ENTRY_UNREACHABLE, then (15337, 11466)).
  const covers = entry => Number(want > 0 && entry.stored >= want)
  return out.sort((a, b) => Number(b.inside) - Number(a.inside) || covers(b) - covers(a) || Number(b.isBranch) - Number(a.isBranch) || a.distance - b.distance || b.stored - a.stored)
}

const fetchKey = (ctx, targetMine, name, layer) =>
  JSON.stringify([name, targetMine.plan?.id ?? 'mine', layer, scope(ctx), require('./mine-deposits').depositRevision(targetMine.storage, layer)])

// A site given up as unreachable is tried again after FAILED_RETRY_MS: the trip to the old mine's raw_gold was given
// up from a floating island (live 2026-12-07 12:28 JST), and an hour later the Bot walked past that mine's entrance
// with raw_gold 0/2 while it dug a new mine for gold.
const FAILED_RETRY_MS = 15 * 60000
// A site given up is given up for every item: whether its room can be reached does not depend on what is fetched.
// Keyed by the item, the old shaft with the hole under its ladder was tried again at once for feather after raw_iron
// (live 2026-12-08 05:57 and 06:18 JST, (15282, 89, 11543), MINE_SHAFT_LANDING_UNSUPPORTED, six times that night).
const siteKey = (ctx, targetMine, layer) => { let world = null; try { world = scope(ctx) } catch {} return JSON.stringify(['site', targetMine.plan?.id ?? 'mine', layer ?? null, world]) }
function isChecked (ctx, targetMine, isBranch, tripKey, layer) {
  if (isBranch && targetMine.fetchChecked === tripKey) return true
  // The site's own record (saved with the expedition) counts too: kept only in the session, it was lost on each rejoin
  // and death, and the shaft with the hole under its ladder was walked to again and again (live 2026-12-08 05:57, 06:18,
  // 08:58, 20:25, 22:16 and 23:52 JST, (15282, 89, 11543)).
  const given = keptGiveUp(ctx, targetMine)
  const kept = given && (given.layer == null || given.layer === layer) ? given : null
  const session = ctx.shared?.mineFetchFailed?.get?.(siteKey(ctx, targetMine, layer)) ?? ctx.shared?.mineFetchFailed?.get?.(siteKey(ctx, targetMine, null)) ??
    ctx.shared?.mineFetchFailed?.get?.(tripKey)
  const failed = kept && !(Number.isFinite(session?.at ?? session) && (session?.times ?? 1) > kept.times) ? kept : session
  const failedAt = Number.isFinite(failed) ? failed : failed?.at, times = Number.isFinite(failed) ? 1 : failed?.times ?? 1
  if (Number.isFinite(failedAt)) return (ctx.now ?? Date.now)() - failedAt < retryAfter(times)
  return ctx.shared?.mineFetchDone?.has?.(tripKey) === true
}

// The same site given up again waits four times longer each time: an old shaft with a hole under its ladder sent the
// Bot back to its top every fifteen minutes for one raw_iron, five minutes lost each time (live 2026-12-07 20:25-20:28
// and 20:45 JST, (15282, 89, 11543), MINE_SHAFT_LANDING_UNSUPPORTED).
const retryAfter = times => FAILED_RETRY_MS * 4 ** Math.max(0, Math.min(3, times - 1))
// `site` ({ mine, layer }): the give-up is also kept on the mine's own record, which the expedition saves.
function markFailed (ctx, tripKey, site = null) {
  if (!ctx.shared) return
  if (!(ctx.shared.mineFetchFailed instanceof Map)) ctx.shared.mineFetchFailed = new Map()
  const before = ctx.shared.mineFetchFailed.get(tripKey)
  const kept = keptGiveUp(ctx, site?.mine)
  const times = Math.max(Number.isFinite(before) ? 1 : before?.times ?? 0, kept?.times ?? 0) + 1
  const at = (ctx.now ?? Date.now)()
  ctx.shared.mineFetchFailed.set(tripKey, { at, times })
  if (site?.mine) {
    site.mine.fetchGivenUp = { at, times, layer: site.layer ?? null }
    const saved = ctx.memory?.early?.mine, id = site.mine.plan?.id
    if (saved && id) {
      const all = { ...(saved.fetchGivenUps ?? {}), [id]: { at, times, layer: site.layer ?? null } }
      for (const old of Object.keys(all).sort((a, b) => all[a].at - all[b].at).slice(0, -GIVEN_UP_KEPT)) delete all[old]
      try { saved.fetchGivenUps = all } catch { /* a record that takes no new key keeps the session's own note */ }
    }
  }
}

// The give-up of a site, from the mine walked or from the expedition's saved record. A retired site is frozen in the
// saved state and the trip walks a copy of it (`mineCandidates`): the give-up written on the copy went with the
// session, the count began at one again, and the shaft that asks for three ladders was walked to at 17:00 and again
// at 17:37 (live 2026-12-09 JST, (15282, 89, 11543), MINE_LADDER_SUPPLY, five minutes each; the saved site carried no
// `fetchGivenUp` at all). The saved record's own list, keyed by the plan's id, is written and read beside it.
const GIVEN_UP_KEPT = 16
function keptGiveUp (ctx, mine) {
  const own = mine?.fetchGivenUp ?? null
  const saved = mine?.plan?.id ? ctx?.memory?.early?.mine?.fetchGivenUps?.[mine.plan.id] ?? null : null
  if (!own || !saved) return own ?? saved
  return (saved.times ?? 0) > (own.times ?? 0) || (saved.times ?? 0) === (own.times ?? 0) && saved.at > own.at ? saved : own
}

function markChecked (ctx, targetMine, isBranch, tripKey) {
  if (ctx.shared) {
    if (!(ctx.shared.mineFetchDone instanceof Set)) ctx.shared.mineFetchDone = new Set()
    ctx.shared.mineFetchDone.add(tripKey)
  }
  if (isBranch) targetMine.fetchChecked = tripKey
}

// A step of the trip, or null when no mine holds it (or it was read already, or the active mine is busy).
// A room behind a shaft that asked for ladders the Bot does not carry is not walked to (mine-needs.js laddersPending):
// the log for those ladders sat in that very room (live 2026-12-09 10:19 JST, log 6 in the upper room of dc8ed48e).
const shaftWaits = (ctx, mine) => require('./mine-needs').laddersPending(mine, countOf(ctx, 'ladder')) || require('./mine-needs').entryShut(mine, (ctx.now ?? Date.now)())

// An ore the mine can dig is not gone for at night in another mine's room: the way there is over the surface. The night
// step holds only near the bed; from the tunnels the Bot, without armour, climbed out at the received time 19500 for 4
// raw_iron 130 m away, with 16/24 dug here in ten minutes (live 2026-12-31 19:59:05 JST, (43,31,-23) to (-83,75)).
// A trip already begun goes on; an unknown clock changes nothing.
function nightKeepsIn (ctx, entry) {
  if (entry.inside) return false
  const { dayPhase } = require('../../travel/night-stop')
  return dayPhase(require('../../runtime/world-clock').overworldClock(ctx.shared, 'overworld')).shelter
}

async function fetchMine (ctx, { name, target, prepare, enter, stockFirst = false } = {}) {
  name = bare(name)
  const branch = ctx.memory?.early?.mine?.branch
  if (!ctx.minePorts?.storage?.withdraw || ctx.runtime.raw()?.dimension !== 'overworld') return null
  const request = branch?.request
  // Never while the mine works a vein, a section or a sweep of its own. An order left open is no bar: a coal order met
  // (coal 1/1) but never marked delivered kept the trip from the 8 gravel in the upper room while the arrows waited on
  // flint (live 2026-12-05 13:36-13:43 JST, request {coal, targetHeld 1} with no delivered).
  // An ore the active mine was ordered to dig, already banked in a mine's chests (`stockFirst`, dragon-supplies.js), is
  // taken while the Bot stands outside the mine: the open order is met by the stock (live 2026-12-07 11:51 JST,
  // raw_gold 4 + 1 in the old mine's rooms while 「golden_boots ← raw_gold」 waited on the new mine's entrance).
  // A finished trip for another item is no trip: its own caller is gone once that item was had or no longer wanted, and
  // its record turned every later fetch away. A finished log trip from 17:17 kept raw_gold 4 in the parked mine's upper
  // room while the Bot dug another mine for gold (live 2026-12-08 19:05-19:32 JST, 「site:upper:4・stockFirst,trip:log」).
  if (ctx.shared?.mineFetch?.done === true && ctx.shared.mineFetch.name !== name) delete ctx.shared.mineFetch
  const busy = branch && (branch.vein || branch.segmentTask || request?.sweep === true && request.delivered !== true)
  const otherTrip = ctx.shared?.mineFetch ? ctx.shared.mineFetch.isBranch !== true : !insideMine(ctx, branch)
  // Outside the mine a vein's fill is not under way either: the ore for the pickaxe it waits on is fetched (live
  // 2026-12-07 22:06-22:17 JST, the Bot on the surface with raw_iron 4 in the lower room).
  if (busy && !(stockFirst && otherTrip && (!branch.vein || !insideMine(ctx, branch)))) return null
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
  const candidates = storedTargets(ctx, name, target - countOf(ctx, name))
  const found = candidates.find(entry => !isChecked(ctx, entry.mine, entry.isBranch, fetchKey(ctx, entry.mine, name, entry.layer), entry.layer) && !shaftWaits(ctx, entry.mine))
  if (!found || stockFirst && !trip && nightKeepsIn(ctx, found)) return null
  const { mine: targetMine, isBranch, layer } = found
  const level = roomLevel(found)
  ctx.activity?.(`${level}の収納室へ ${name} を取りに行きます（所持 ${countOf(ctx, name)}/${target}）。`)
  const tripKey = fetchKey(ctx, targetMine, name, layer)
  const now = (ctx.now ?? Date.now)()
  if (ctx.shared && trip?.key !== tripKey) {
    ctx.shared.mineFetch = { name, target, key: tripKey, mine: targetMine, isBranch, startedAt: now, fails: 0 }
    const where = isBranch ? '採掘場' : `過去の採掘場 (${Math.floor(targetMine.plan.shaft.approach.x)}, ${Math.floor(targetMine.plan.shaft.approach.z)})`
    ctx.log?.(`プレイヤーモード: ${name} は${where}の収納室（${level}）に ${found.stored} 個ある記録です。取りに行きます（持ち物 ${countOf(ctx, name)}、必要 ${target}）`)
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
    // Not in the mine when given up: the way to its entrance failed, which holds for every room of it (live 2026-12-08
    // 06:09 and 06:44 JST, (15318, 11384) given up from the same pond for its upper room, then tried again for its lower).
    const outside = !insideMine(ctx, targetMine)
    if (!outside) {
      const left = await leaveMine(ctx, targetMine)
      if (!received(left)) return pending('過去の採掘場から地上へ戻ります。', left)
    }
    markFailed(ctx, siteKey(ctx, targetMine, outside ? null : layer), { mine: targetMine, layer: outside ? null : layer })
    try { await ctx.saveMine?.() } catch { /* saved with the next step */ }
    delete ctx.shared.mineFetch
    ctx.log?.(`プレイヤーモード: 過去の採掘場 (${Math.floor(targetMine.plan.shaft.approach.x)}, ${Math.floor(targetMine.plan.shaft.approach.z)}) の収納室へ到達できないため、ほかのチェスト・手段へ切り替えます（${result?.code ?? 'UNREACHABLE'}）`)
    return null
  }
  const y = targetMine.plan.layers?.find(l => l.id === layer)?.y
  if (!(inside && Number.isFinite(y) && Math.abs((ctx.getFeet()?.y ?? 1e9) - y) <= 2.5)) {
    if (isBranch) {
      // A trip down a finished shaft to a built room only carries out: the mine's own supply list (cobblestone 88,
      // torches) is not gathered for it. It sent the Bot between the home's chest and its door every five seconds
      // with feather wanted for arrows (live 2026-12-07 15:11-15:14 JST, 「cobblestone 13/88」).
      if (!targetMine.shaft?.landings?.[layer]) {
        const prepared = await prepare(ctx, targetMine, layer, { shaftOnly: true })
        if (!received(prepared)) return pending(`${name} を取りに下りる前に、縦坑の資材を確かめます。`, prepared)
      }
      const entered = await enter(ctx, targetMine, layer)
      if (!received(entered) && require('./mine-needs').noteEntry(targetMine, entered, (ctx.now ?? Date.now)())) {
        delete ctx.shared.mineFetch
        ctx.log?.(`プレイヤーモード: 採掘場へ入れないため（${entered.code}）、10 分は採掘場の収納室を使わずにほかのチェスト・手段へ切り替えます`)
        return null
      }
      if (!received(entered)) return pending('採掘場へ入ります。', entered)
      const shaft = await ensureShaft(ctx, targetMine, layer)
      if (!received(shaft)) return pending('縦坑のはしごを確かめます。', shaft)
    } else {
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
  // A room read and left short is not asked again for the item. A room that gave all that was asked still holds the rest
  // (the chest record says how much), and a later need takes it there: 6 of 11 leather went for the leggings from
  // (15317, 11495), and the helmet's 4 were sought in rooms 124 and 147 m off while the 5 left sat in that one (live
  // 2026-12-11 12:15:36-12:30:35 JST).
  if (countOf(ctx, name) < target) markChecked(ctx, targetMine, isBranch, tripKey)
  if (ctx.shared) ctx.shared.mineFetch = { name, target, key: tripKey, mine: targetMine, isBranch, done: true }
  if (isBranch && !await save(ctx, targetMine, before)) return pending('取り出した記録を保存します。', blocked('MINE_CHECKPOINT', '取り出した記録を保存します。', 'owner_released'))
  ctx.log?.(`プレイヤーモード: 採掘場のチェストから ${name} を取り出しました（${level}・持ち物 ${countOf(ctx, name)}）`)
  if (isBranch && received(out)) {
    await require('./mine-trip-stock').tripStock(ctx, targetMine, layer)
    if (!live(ctx, before)) return pending('持ち物の受信を再確認します。', out)
  }
  // Still short and the same mine's other room holds more: on to that room before the climb out (live 2026-12-07
  // 14:37 JST: raw_gold 1 of 2 from the upper room, 4 left in the lower room of the same shaft, and the Bot climbed out).
  if (countOf(ctx, name) < target) {
    const next = storedTargets(ctx, name).find(entry => entry.mine.plan?.id === targetMine.plan?.id && entry.layer !== layer &&
      !isChecked(ctx, entry.mine, entry.isBranch, fetchKey(ctx, entry.mine, name, entry.layer), entry.layer))
    if (next) {
      delete ctx.shared?.mineFetch
      return pending(`${name} がまだ足りないため、同じ採掘場の${roomLevel(next)}の収納室へ向かいます。`, { status: 'partial', code: 'MINE_FETCH_NEXT_ROOM' })
    }
  }
  const left = await leaveMine(ctx, targetMine)
  if (!received(left)) return pending('採掘場から地上へ戻ります。', left)
  delete ctx.shared?.mineFetch
  return pending(`${name} を採掘場のチェストから取り出しました。`, { status: 'completed', code: 'MINE_FETCH_DONE', serverConfirmed: true })
}

// What the mines hold that a trip would still go for now: a room given up and waiting, or already read, is left out.
// Counted whole, the 36 feathers of a shaft given up kept the arrows waiting on feathers while the trip never went
// there (live 2026-12-08 08:58-09:15 JST, arrow 4/32 ← feather 0/7, (15282, 11543) MINE_WALK_REFUSED).
const reachableStored = (ctx, name) => storedTargets(ctx, name)
  .filter(entry => !isChecked(ctx, entry.mine, entry.isBranch, fetchKey(ctx, entry.mine, bare(name), entry.layer), entry.layer) && !shaftWaits(ctx, entry.mine))
  .reduce((n, entry) => n + entry.stored, 0)

// Whether the mines' rooms hold enough of what is missing to go for it before mining: half of it or more.
const bankedEnough = (stored, missing) => Number.isFinite(stored) && Number.isFinite(missing) && stored > 0 && stored * 2 >= missing

function nearbyBatch (ctx, name, missing) {
  if (!(missing > 0) || !ctx.getFeet?.()) return false
  const entry = storedTargets(ctx, name, missing).find(e =>
    !isChecked(ctx, e.mine, e.isBranch, fetchKey(ctx, e.mine, name, e.layer), e.layer) && !shaftWaits(ctx, e.mine))
  return !!entry && (entry.inside || entry.distance <= 48) && entry.stored >= missing && !!entry.mine.shaft?.landings?.[entry.layer]
}

module.exports = { nightKeepsIn, bankedEnough, fetchMine, storedLayer, storedTargets, reachableStored, isChecked, markFailed, siteKey, fetchKey, nearbyBatch }
