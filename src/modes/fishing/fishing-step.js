'use strict'

// Player-mode fishing step:
// - Called before hunting in dragon-early-food.js when string/sticks/rod are available.
// - Ensures a fishing rod (checking all chests before crafting at most 1),
//   moves to a safe nearby water edge (preferring base-adjacent water), casts,
//   waits boundedly for a received bobber bite, reels in, and confirms any catch
//   strictly from server-received inventory changes.
// - Never waits indefinitely: timeouts or repeated misses enter a cooldown so
//   provisionFood re-decides (e.g. hunting or searching).
const { partial, failed, blocked } = require('../return/return-result')
const { cellRest } = require('../supply-cell-rest')
const { leaveHome } = require('../house/leave-home')
const { ROD, usableRod, hasFishingMaterials, ensureFishingRod } = require('./fishing-ready')
const { isFishableWater, isSafeStand, hasCastSight, HOSTILE_KEEP_OUT_M } = require('./fishing-spot')
const { findFishingSpotsAsync } = require('./fishing-search')
const { fieldSpot } = require('./fishing-field')
const { HOOK_TYPE, ALL_FISH, findOwnHook, createBiteTracker, inventoryCounts, diffCatch } = require('./fishing-hook')
const { barrenRest, caught, createCastRecord, REST_MS } = require('./fishing-rest')

const HOOK_SPAWN_MS = 4000
// A fish takes up to half a minute to come, and its coming (fish_hook_tease) is not the bite.
const BITE_WAIT_MS = 45000
const RECEIPT_WAIT_MS = 3000
const POLL_MS = 100
const MAX_FAILS = 3
const STAND_ARRIVE_M = 1.2

const defaultSleep = ms => new Promise(resolve => setTimeout(resolve, ms))

function hostileNearby (entities = [], feet) {
  if (!feet) return false
  for (const entity of entities) {
    if (entity?.hostile !== true || entity.alive === false || !entity.position) continue
    if (Math.hypot(entity.position.x - feet.x, entity.position.y - feet.y, entity.position.z - feet.z) <= HOSTILE_KEEP_OUT_M) return true
  }
  return false
}

function recordMiss (ctx, state, now, reason) {
  const at = now()
  const count = (state.failCount ?? 0) + 1
  state.failCount = count
  state.lastFailAt = at
  if (count >= MAX_FAILS) {
    const rest = barrenRest(state)
    state.restUntil = at + rest
    state.failCount = 0
    ctx.log?.(`プレイヤーモード: 釣りが ${count} 回続けて成果なし（${reason}）のため、しばらく別の食料調達へ切り替えます（${Math.round(rest / 60000)} 分後にもう一度試します）`)
    return true
  }
  return false
}

async function moveToSpot (ctx, spot) {
  const feet = ctx.getFeet?.()
  if (!feet || ctx.cancelled?.()) return false
  const target = { x: spot.stand.x + 0.5, y: spot.stand.y, z: spot.stand.z + 0.5 }
  const dist = () => {
    const at = ctx.getFeet?.()
    return at ? Math.hypot(at.x - target.x, at.y - target.y, at.z - target.z) : Infinity
  }
  if (dist() <= STAND_ARRIVE_M) return true
  try { await leaveHome(ctx) } catch { /* continue if outside or no house */ }
  if (ctx.cancelled?.()) return false
  // Near the house the long trip can retreat back into the doorway
  // after each hop. Let the ordinary local approach handle a shore
  // within its build budget; keep the wide route for distant water.
  const local = ctx.shared?.dragonSurfaceTrip && typeof ctx.hands?.block === 'function' ? 36 : 22
  if (dist() > local && typeof ctx.travelTo === 'function' && !ctx.operations?.quarry?.travelStatus?.()?.busy) {
    // A shore under a ledge is reachable by the short approach even
    // when it cannot satisfy long travel's open-sky arrival check.
    await ctx.travelTo({ destination: { x: spot.stand.x, z: spot.stand.z } }, {
      aborted: ctx.cancelled, until: () => dist() <= 10
    })
    if (ctx.cancelled?.()) return false
    // Long travel arrives within 20m. The final, confirmed local approach is
    // still needed before this shore stand can be used or called unreachable.
    if (dist() <= STAND_ARRIVE_M) return true
  }
  if (typeof ctx.hands?.walk === 'function') {
    try {
      if (await ctx.hands.walk(target) && dist() <= STAND_ARRIVE_M) return true
    } catch { /* fall through to approach */ }
  }
  if (!ctx.cancelled?.() && typeof ctx.hands?.approach === 'function') {
    try {
      await ctx.hands.approach(spot.stand, 1.0)
    } catch { /* check feet below */ }
  }
  // No walk leads there: the route that digs and stacks, as every other trip of the Bot does (player-build-walk.js).
  // Live 2026-12-09 15:31 JST: from the platform by the house door (15324.5, 79.0, 11518.6) all three stands by the
  // water six blocks below answered 「No safe route found」 and the fishing rested, minutes after it had given six fish.
  if (dist() > STAND_ARRIVE_M && !ctx.cancelled?.() && typeof ctx.hands?.block === 'function') {
    try {
      const walk = require('../player-build-walk').createBuildWalk({ hands: ctx.hands, getHouse: () => ctx.shared?.playerHouse, log: ctx.log })
      await walk(spot.stand, { done: at => Math.hypot(at.x - target.x, at.y - target.y, at.z - target.z) <= STAND_ARRIVE_M, aborted: () => ctx.cancelled?.() === true })
    } catch { /* check feet below */ }
  }
  return dist() <= STAND_ARRIVE_M
}

const SURVEY_MS = 60000

async function tryFishing (ctx, { origin = null, items = [], wanted = 32, cookedCount = 0 } = {}) {
  if (!ctx.operations?.interactions?.useDragonItem || !ctx.operations?.perception?.entities || typeof ctx.getBlock !== 'function') return null
  if (ctx.runtime?.raw?.()?.dimension !== 'overworld' || ctx.cancelled?.()) return null

  const now = ctx.now ?? Date.now
  const pause = ctx.sleep ?? defaultSleep
  const state = ctx.shared.playerFishing ??= {}
  if (Number.isFinite(state.restUntil) && now() < state.restUntil) return null

  const readiness = hasFishingMaterials(items, ctx.shared)
  if (!readiness.ready) return null

  const getInventory = () => {
    const inv = ctx.runtime?.inventory?.()
    return inv?.known === true && !inv.uncertain && !ctx.shared?.inventoryUncertain ? inv : null
  }
  const left = step => ({ step, cooked: Math.max(0, wanted - cookedCount) })

  let feet = null
  const rested = cellRest(ctx.shared, 'overworld:fishing-spot', { now, getBlock: ctx.getBlock })
  const survey = async () => {
    feet = ctx.getFeet?.()
    const tally = {}
    const spots = await findFishingSpotsAsync(ctx.getBlock, {
      origin, feet, entities: () => ctx.operations.perception.entities() ?? [], rested, tally,
      world: ctx.runtime.host?.()?.world ?? null, cancelled: () => ctx.cancelled?.() === true
    })
    if (ctx.cancelled?.()) return { stop: { done: false, reason: '水辺の確認を中断しました。' } }
    if (spots === null) return { stop: { done: false, reason: '水辺の地形が変わったため確認し直します。', result: blocked('FISHING_TERRAIN_CHANGED', { kind: 'now' }) } }
    if (!spots.length) {
      state.restUntil = now() + REST_MS
      ctx.log?.(`プレイヤーモード: 近くに安全な水辺が見つからないため、別の食料調達へ切り替えます（地形で使える立ち位置 ${tally.stands ?? 0}・うち休ませ中 ${tally.resting ?? 0}・敵のそば ${tally.enemies ?? 0}）`)
      return { stop: null }
    }
    return { spots }
  }
  // No rod carried: the water is looked for first. Two rods took four string in a place with no water within the search,
  // and the bow of the Nether's kit then waited on three (live 2026-12-30 22:34 and 2026-12-31 16:03 JST, 「地形で使える
  // 立ち位置 0」 right after each craft). Asked again after SURVEY_MS while the rod is being got ready.
  if (!items.some(usableRod) && !(now() - (state.waterSeenAt ?? -Infinity) < SURVEY_MS)) {
    const seen = await survey()
    if ('stop' in seen) return seen.stop
    state.waterSeenAt = now()
  }

  // 1. Ensure we have a fishing rod (checks all chests before crafting at most 1).
  const ensured = await ensureFishingRod(ctx, { origin, items, now })
  if (ctx.cancelled?.()) return { done: false, reason: '釣りの準備を中断しました。' }
  if (!ensured.ok) {
    if (ensured.pending) return ensured.pending
    recordMiss(ctx, state, now, ensured.reason ?? '釣り竿を準備できません')
    return null
  }

  // 2. The safe nearby water spots (preferring water near the base).
  const surveyed = await survey()
  if ('stop' in surveyed) return surveyed.stop
  const { spots } = surveyed
  const ranked = require('./fishing-batch').provenFirst(spots, state)
  const { spot, ready } = fieldSpot(ctx, ranked, state, feet, getInventory, now())
  if (!spot) return null

  // 3. Move to the selected shore stand.
  const arrived = await moveToSpot(ctx, spot)
  if (ctx.cancelled?.()) return { done: false, reason: '水辺への移動を中断しました。' }
  if (!arrived) {
    rested.miss(spot.stand, 0, 0)
    // Where and why, each time: three misses in a row were said only as 「水辺の立ち位置へ移動できません」 (live 2026-12-05
    // 12:52-13:13 JST, food 18/32).
    const s = spot.stand, here = ctx.getFeet?.()
    ctx.log?.(`プレイヤーモード: 釣りの立ち位置 (${Math.floor(s.x)}, ${Math.floor(s.y)}, ${Math.floor(s.z)}) へ着けませんでした（足元 ${here ? [here.x, here.y, here.z].map(v => Number(v).toFixed(1)).join(',') : '?'}・${String(ctx.hands?.why?.() ?? '理由不明').slice(0, 60)}）`)
    const gaveUp = recordMiss(ctx, state, now, '水辺の立ち位置へ移動できません')
    return gaveUp ? null : { done: false, reason: '安全な水辺の立ち位置を探し直します。', result: failed('FISHING_SPOT_UNREACHABLE', { remaining: left('fish') }) }
  }

  // 4. Equip the fishing rod in hotbar and confirm received slot.
  const currentInv = getInventory()
  if (!currentInv) return { done: false, reason: '釣りの前に持ち物の確定を待ちます。' }
  const rodNow = (currentInv.items ?? []).find(usableRod)
  if (!rodNow) return { done: false, reason: '釣り竿の所持を再確認します。' }
  let slot = rodNow.slot
  if (ctx.operations.inventory?.equip) {
    const eq = await ctx.operations.inventory.equip(rodNow.slot)
    if (ctx.cancelled?.()) return { done: false, reason: '釣り竿の持ち替えを中断しました。' }
    if (!eq || !['completed', 'unchanged', 'already_selected'].includes(eq.phase)) {
      recordMiss(ctx, state, now, '釣り竿を持ち替えられません')
      return { done: false, reason: '釣り竿の装備を確認します。', result: failed('FISHING_EQUIP_FAILED', { remaining: left('fish') }) }
    }
    slot = eq.slot ?? rodNow.slot
  }
  const confirmedInv = getInventory()
  const confirmedRod = (confirmedInv?.items ?? []).find(item => item.slot === slot && usableRod(item))
  if (!confirmedRod) return { done: false, reason: '釣り竿の装備確定を待ちます。' }

  // Movement/equipment waits can outlive the survey. Check the received shore,
  // water and enemies again immediately before the cast, without the cache.
  const safeToCast = () => !ctx.cancelled?.() &&
    (!ready || ready(now())) &&
    isFishableWater(ctx.getBlock, spot.water.x, spot.water.y, spot.water.z) &&
    isSafeStand(ctx.getBlock, spot.stand.x, spot.stand.y, spot.stand.z, ctx.operations.perception.entities() ?? []) &&
    hasCastSight(ctx.getBlock, spot.stand, spot.water)
  const changedSpot = () => ({ done: false, reason: '釣りの前に水辺の安全を確認し直します。', result: blocked('FISHING_SPOT_CHANGED', { kind: 'now' }) })
  if (!safeToCast()) {
    return changedSpot()
  }

  // 5. Record pre-cast received inventory and existing bobbers, then cast.
  const beforeCounts = inventoryCounts(confirmedInv)
  if (!beforeCounts) return { done: false, reason: '釣りの前に持ち物の確定を待ちます。' }
  const beforeIds = new Set(
    (ctx.operations.perception.entities() ?? [])
      .filter(e => e?.entityType === HOOK_TYPE && e.runtimeId != null)
      .map(e => String(e.runtimeId))
  )

  try {
    await ctx.operations.interactions.useDragonItem({ item: ROD, position: spot.water, slot, beforeUse: safeToCast })
  } catch (error) {
    if (ctx.cancelled?.()) return { done: false, reason: '釣りを中断しました。' }
    if (error?.code === 'DRAGON_ITEM_CONTEXT_CHANGED') return changedSpot()
    rested.miss(spot.stand, 0, 0)
    const gaveUp = recordMiss(ctx, state, now, String(error?.message ?? error).slice(0, 60))
    return gaveUp ? null : { done: false, reason: '釣り竿を投げられなかったため場所を見直します。', result: failed('FISHING_CAST_FAILED', { remaining: left('fish') }) }
  }

  // 6. Wait boundedly for our received bobber entity to appear.
  const castAt = now()
  let hook = null
  while (now() - castAt < HOOK_SPAWN_MS && !ctx.cancelled?.()) {
    const live = ctx.operations.perception.entities() ?? []
    if (hostileNearby(live, ctx.getFeet?.())) break
    hook = findOwnHook(live, { beforeIds, feet: ctx.getFeet?.(), water: spot.water })
    if (hook) break
    await pause(POLL_MS)
  }

  if (ctx.cancelled?.()) return { done: false, reason: '釣りを中断しました。' }
  if (!hook) {
    try { await ctx.operations.interactions.useDragonItem({ item: ROD, position: null, slot }) } catch { /* ignore cleanup error */ }
    rested.miss(spot.stand, 0, 0)
    const gaveUp = recordMiss(ctx, state, now, '浮きの出現を受信できません')
    return gaveUp ? null : { done: false, reason: '浮きを確認できなかったため、立ち位置を見直します。', result: failed('FISHING_NO_HOOK', { remaining: left('fish') }) }
  }

  // 7. Wait boundedly for a received bite on the bobber, then reel in.
  const hookId = String(hook.runtimeId)
  const tracker = createBiteTracker(), cast = createCastRecord(now)
  const waitStart = now()
  let bitten = null
  let hookVanished = false
  let ashore = false
  const lyingAshore = require('./fishing-ashore').createAshoreWatch(ctx.getBlock, now)

  while (now() - waitStart < BITE_WAIT_MS && !ctx.cancelled?.()) {
    const live = ctx.operations.perception.entities() ?? []
    if (hostileNearby(live, ctx.getFeet?.())) break
    const current = live.find(e => String(e?.runtimeId ?? '') === hookId && e.alive !== false)
    if (!current) { hookVanished = true; break }
    cast.see(current)
    const obs = tracker.observe(current, now())
    if (obs.bite) { bitten = obs; break }
    if (lyingAshore(current)) { ashore = true; break }
    await pause(POLL_MS)
  }

  if (!hookVanished && !ctx.cancelled?.()) {
    try { await ctx.operations.interactions.useDragonItem({ item: ROD, position: null, slot }) } catch { /* ignore reel error */ }
  }
  if (ctx.cancelled?.()) return { done: false, reason: '釣りを中断しました。' }

  // A bobber on the shore catches nothing: no wait for a receipt, and after the second in a row the stand rests so
  // that another is tried (fishing-ashore.js).
  if (ashore) {
    ctx.log?.(`プレイヤーモード: 釣りの空振りの記録（浮きが水の外に落ちました・${cast.text({ getBlock: ctx.getBlock, water: spot.water, stand: ctx.getFeet?.() })}）`)
    if (require('./fishing-ashore').restAfterAshore(state, spot.stand)) rested.miss(spot.stand, 0, 0)
    const gaveUp = recordMiss(ctx, state, now, '浮きが水の外に落ちました')
    return gaveUp ? null : { done: false, reason: '浮きが水の外に落ちたため、投げ直します。', result: failed('FISHING_ASHORE', { remaining: left('fish') }) }
  }

  // 8. Confirm any catch strictly from server-received inventory changes.
  let catchDiff = { confirmed: false, caught: false, fish: 0, otherFish: 0, items: [] }
  const receiptStart = now()
  while (now() - receiptStart < RECEIPT_WAIT_MS && !ctx.cancelled?.()) {
    const afterCounts = inventoryCounts(getInventory())
    if (afterCounts) {
      catchDiff = diffCatch(beforeCounts, afterCounts)
      if (catchDiff.caught) break
    }
    await pause(POLL_MS)
  }

  // If a dropped fish entity landed nearby without auto-pickup, attempt pickup and re-verify inventory.
  if (!catchDiff.caught && !ctx.cancelled?.() && typeof ctx.operations?.quarry?.pickupNear === 'function') {
    const hereFeet = ctx.getFeet?.()
    const fishDrop = (ctx.operations.perception.entities() ?? []).find(e =>
      e?.kind === 'item' && e.position && hereFeet &&
      ALL_FISH.test(e.name ?? e.item?.name ?? '') &&
      Math.hypot(e.position.x - hereFeet.x, e.position.y - hereFeet.y, e.position.z - hereFeet.z) <= 6
    )
    if (fishDrop) {
      try { await ctx.operations.quarry.pickupNear({ center: fishDrop.position, radius: 2, maxMs: 2000 }) } catch { /* verify inventory below */ }
      const afterCounts = inventoryCounts(getInventory())
      if (afterCounts) catchDiff = diffCatch(beforeCounts, afterCounts)
    }
  }

  if (catchDiff.caught) {
    state.failCount = 0
    delete state.restUntil
    caught(state)
    delete state.ashore
    require('./fishing-batch').noteCatch(state, now(), spot)
    const names = catchDiff.items.map(i => `${i.name.replace(/^minecraft:/, '')} x${i.gained}`).join(', ')
    ctx.log?.(`プレイヤーモード: 釣りで ${names} の回収を持ち物変化で確認しました`)
    return {
      done: false,
      reason: catchDiff.fish > 0 ? '釣れた生魚の回収を確認しました。かまどで焼く準備へ進みます。' : '釣りの回収を持ち物変化で確認しました。',
      result: partial('FISHING_CAUGHT', { progress: { fish: catchDiff.fish, items: catchDiff.items }, remaining: left(catchDiff.fish > 0 ? 'cook' : 'fish') })
    }
  }

  ctx.log?.(`プレイヤーモード: 釣りの空振りの記録（${cast.text({ bite: bitten?.reason, vanished: hookVanished, getBlock: ctx.getBlock, water: spot.water, stand: ctx.getFeet?.() })}）`)
  const missReason = bitten ? '引き上げ後に持ち物の変化を確認できません' : '制限時間内に当たりを受信できません'
  const gaveUp = recordMiss(ctx, state, now, missReason)
  if (gaveUp) return null
  return {
    done: false,
    reason: bitten ? '引き上げましたが持ち物の増加を確認できなかったため、やり直します。' : '当たりが来なかったため、釣りを見直します。',
    result: failed(bitten ? 'FISHING_NO_CATCH' : 'FISHING_TIMEOUT', { remaining: left('fish') })
  }
}

module.exports = {
  tryFishing,
  HOOK_SPAWN_MS,
  BITE_WAIT_MS,
  RECEIPT_WAIT_MS,
  POLL_MS,
  MAX_FAILS,
  REST_MS
}
