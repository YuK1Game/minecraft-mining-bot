'use strict'

const { walkableCells, collectable } = require('./player-drops')
const { cellKey } = require('../movement/plan-cache')
const { chestOf } = require('./house/house-spawn')
const { approachHome } = require('./dragon-early-home')
const { provisionFood } = require('./dragon-early-food')
const { navigate } = require('./dragon-stronghold-navigation')

const working = reason => ({ done: false, reason })
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)
const near = (p, q, range) => p && q && dist(p, q) <= range
const hazards = /lava|fire|magma|cactus|campfire|wither_rose|powder_snow|sweet_berry|portal/
const LAVA_RE = /^(?:minecraft:)?(?:flowing_)?lava$/
const HAZARD_CAUSE = /outOfWorld|out_of_world|fell\.out|lava|void/i
const WALK_BACK_M = 160, TRIP_ARRIVES_M = 24, CLOSE_IN_MAX_DY = 24, MISS_MS = 20000
// Dropped items age only while their chunk is simulated, near a player. The time counted against the five minutes is
// the time the Bot was within LOADED_M of the site (or the first FIRST_MS after the death, while the site may still
// tick); away from it they lie unaged, up to KEEP_MS. The kit of a death 130 m from the bed was given up at five
// minutes while it still lay there (live 2026-12-05 22:00 JST: a diamond pickaxe, sword and armour by lava at y -55).
const LOADED_M = 96, FIRST_MS = 30000, KEEP_MS = 60 * 60000
function lootAge (loot, position, now = Date.now(), dimension = loot.dimension) {
  const last = loot.agedAt ?? loot.at
  const step = Math.max(0, now - last)
  const loaded = now - loot.at <= FIRST_MS || dimension === loot.dimension &&
    (!position || Math.hypot(position.x - loot.position.x, position.z - loot.position.z) <= LOADED_M)
  loot.aged = (loot.aged ?? Math.min(step, FIRST_MS)) + (loot.agedAt != null && loaded ? step : 0)
  loot.agedAt = now
  return now - loot.at > KEEP_MS ? Infinity : loot.aged
}

// The last metres to the death site: the ordinary walk, then the dig-and-build walk. True when the Bot moved.
async function closeIn (ctx, loot) {
  const from = ctx.getFeet?.()
  const target = { x: Math.floor(loot.position.x), y: Math.floor(loot.position.y - 1.62 + 0.001), z: Math.floor(loot.position.z) }
  const moved = () => { const at = ctx.getFeet?.(); return !!from && !!at && Math.hypot(at.x - from.x, at.y - from.y, at.z - from.z) >= 2 }
  // From the bed the way begins indoors: out by the door first. Tried from inside, the walk and the dig-and-build walk
  // both failed at once (the house is not dug through), three looks in four seconds used the recovery's three tries,
  // and a full set of iron armour, a shield and the expansion's bucket were left 19 m from the bed until they were
  // gone (live 2026-12-01 18:40:18-18:40:24 JST).
  try { if (typeof ctx.leaveHome === 'function' ? !await ctx.leaveHome() : !await require('./house/leave-home').leaveHome(ctx)) return moved() } catch { return moved() }
  if (ctx.cancelled()) return true
  let walked = false
  try { walked = await ctx.hands.walk({ x: target.x + 0.5, y: target.y, z: target.z + 0.5 }) === true } catch { walked = false }
  if (walked || moved() || ctx.cancelled()) return true
  if (typeof ctx.hands?.block !== 'function') return false
  const build = require('./player-build-walk').createBuildWalk({ hands: ctx.hands, getHouse: () => ctx.shared?.playerHouse, log: ctx.log })
  ctx.log?.(`プレイヤーモード: 死亡地点 (${target.x}, ${target.y}, ${target.z}) へ歩く道がないため、掘る・積む道で落とし物へ向かいます`)
  try { await build(target, { done: cell => Math.abs(cell.x - target.x) <= 2 && Math.abs(cell.z - target.z) <= 2 && Math.abs(cell.y - target.y) <= 2, aborted: ctx.cancelled }) } catch { /* counted below */ }
  return moved()
}
// Empty-handed: nothing of metal or better carried or worn (what a respawn leaves, and the wood and stone picked up
// since). Such a Bot goes for its drops with enemies by them and at any health: it has nothing to lose there, the
// drops are gone in five minutes, and an enemy is near a death site as a rule (owner 2026-12-01 18:52 JST:
// 「基本的にいるでしょ」「手ぶらなら拾いに行っていいよ」; the witch that killed it stood 5 m from a full set of iron armour).
const VALUED = /^minecraft:(?:(?:iron|golden|diamond|netherite|chainmail)_|shield$|bucket$|water_bucket$|lava_bucket$|bow$|crossbow$|trident$|elytra$|totem_of_undying$|diamond$|emerald$|ender_|blaze_)/
function emptyHanded (ctx, state) {
  const items = state.inventory?.items
  if (state.inventory?.known !== true || !Array.isArray(items) || items.some(item => item?.count > 0 && VALUED.test(item.name ?? ''))) return false
  let worn = null
  try { worn = ctx.runtime.armor?.() ?? null } catch { worn = null }
  const pieces = [...(Array.isArray(worn?.worn) ? worn.worn : []), worn?.offhand].filter(piece => piece?.name)
  return !pieces.some(piece => VALUED.test(piece.name))
}
const itemCount = (state, name) => (state.inventory?.items ?? []).filter(i => i.name === name).reduce((sum, i) => sum + i.count, 0)
// What the nether trips are for, carried now, or null while the bag is unread (nether/kit-commit.js `reenter`: a trip
// that brought some is no repeated death). Counted so that crafting leaves it as it was: a rod is two powder, an eye a
// pearl and a powder.
const GAIN = { 'minecraft:blaze_rod': 1, 'minecraft:blaze_powder': 0.5, 'minecraft:ender_pearl': 1, 'minecraft:ender_eye': 1.5 }
const tripGains = ctx => { try { const bag = ctx.getInventory?.() ?? ctx.runtime?.inventory?.(); return bag?.known === false || !Array.isArray(bag?.items) ? null : bag.items.reduce((sum, i) => sum + (GAIN[i?.name] ?? 0) * (i?.count ?? 0), 0) } catch { return null } }

function keepInventoryEnabled (ctx, state, recovery = null) {
  if (require('./keep-inventory').keepInventoryRule(ctx, state)) return true
  if (recovery?.observedEmpty === true) return false
  // If the Bot carried valued gear before dying and still carries valued gear right after respawn, nothing dropped.
  if (recovery?.deathInventory?.valuedCount > 0 && state?.inventory?.known === true && !state.inventory.uncertain && !emptyHanded(ctx, state)) return true
  return false
}

function isLavaDeath (ctx, info, dimension) {
  if (!info) return false
  if (HAZARD_CAUSE.test(info.cause ?? '')) return true
  if (info.dimension && info.dimension !== dimension) return false
  const pos = info.position
  if (!pos || ![pos.x, pos.y, pos.z].every(Number.isFinite) || typeof ctx.getBlock !== 'function') return false
  const fx = Math.floor(pos.x), fy = Math.floor(pos.y - 1.62 + 0.001), fz = Math.floor(pos.z)
  const isLava = b => b?.known === true && (LAVA_RE.test(b.name ?? '') || (Array.isArray(b.extra) && b.extra.some(l => LAVA_RE.test(l?.name ?? ''))))
  for (const [dx, dy, dz] of [[0, 0, 0], [0, -1, 0], [0, 1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]]) {
    if (isLava(ctx.getBlock(fx + dx, fy + dy, fz + dz))) return true
  }
  return false
}

// Opportunistic local pickup. Walking the already planned expedition route
// may bring the Bot back near the drops; this never opens a portal or sends a
// fresh loadout to explore an unknown death site.
async function recoverLoot (ctx, record) {
  const loot = record.lootRecovery
  const s = ctx.runtime.raw()
  const abandon = () => { record.lootRecovery = null; return { done: true } }
  const bare = emptyHanded(ctx, s), fit = bare ? s.health > 0 : s.health >= 16
  if (!loot || !loot.position || loot.repeated || !Number.isFinite(loot.at) || keepInventoryEnabled(ctx, s, record.recovery) || isLavaDeath(ctx, loot, s.dimension)) return abandon()
  const age = lootAge(loot, s.position, Date.now(), s.dimension)
  if (age > 5 * 60000) return abandon()
  // An overworld refit still owns its commissioned shaft even when the
  // expedition's stage is the Nether. Never walk across the surface to
  // the horizontal projection of a drop deep inside that shaft.
  if (loot.dimension === 'overworld' && s.dimension === 'overworld' &&
      record.lastDeath?.at === loot.at && ctx.getFeet?.()?.y - loot.position.y > CLOSE_IN_MAX_DY &&
      require('./mining/mine-loot').deathLevel(record)) {
    record.lastDeath.mineDrops ??= { misses: [] }
    return abandon()
  }
  // A correction packet can be several chunks behind a successful walk.
  // A live drop next to the current route lets the pickup planner take
  // over, but only an inventory increase will establish a recovery.
  const inReach = () => {
    const at = ctx.getFeet?.()
    if (!at || !near(at, loot.position, 14) || ctx.cancelled() || ctx.runtime.raw().dimension !== loot.dimension) return false
    return (ctx.runtime.host?.()?.entities?.snapshot?.({ kind: 'all' }) ?? []).some(a => a.kind === 'item' &&
      a.dimension === loot.dimension && a.alive === true && a.positionKnown === true && a.count > 0 &&
      a.uniqueId != null && near(a.position, loot.position, 5) && near(a.position, at, 14))
  }
  const local = inReach()
  // Dropped items last five minutes. A death site in the same dimension within WALK_BACK_M is walked back to while the
  // drops still lie there: from the house's bed the pickup never started, and a diamond pickaxe, a diamond sword and a
  // diamond were left to vanish 100 m away (live 2026-11-29 08:35 JST, an enderman in the forest). The threat check below
  // still gives the site up when the killer stands by it.
  if (!local && s.dimension === 'overworld' && s.dimension === loot.dimension && !near(s.position, loot.position, 16) && near(s.position, loot.position, WALK_BACK_M) &&
      age < 4 * 60000 && typeof ctx.travelTo === 'function' && !ctx.cancelled() && fit) {
    // The long trip "arrives" within 20 m of its destination, and the pickup below starts within 16 m (in three
    // dimensions): between the two the trip arrived where the Bot stood, 30 times a minute for four minutes, 17.7 m from
    // the drops, until they were gone (live 2026-11-30 17:01-17:05 JST; the drops of 16:01, the base's materials, went
    // the same way). Inside the trip's arrival distance, and after a trip that did not move the Bot, the last metres are
    // walked, or dug and built (player-build-walk.js), to within reach of the drops.
    const flat = Math.hypot(s.position.x - loot.position.x, s.position.z - loot.position.z)
    const verticalGap = Math.abs(s.position.y - loot.position.y)
    const before = ctx.getFeet?.()
    // A surface leg cannot solve a deep mine death. Rearm first and keep
    // the independent ladder pickup record instead of idling above it.
    if (record.stage === 'early' && loot.dimension === 'overworld' && loot.position.y < 0 &&
        verticalGap > CLOSE_IN_MAX_DY && before && before.y - loot.position.y > CLOSE_IN_MAX_DY) return abandon()
    if (flat > TRIP_ARRIVES_M) {
      try { await ctx.travelTo({ destination: { x: Math.floor(loot.position.x), z: Math.floor(loot.position.z) } }, { aborted: ctx.cancelled, until: inReach }) } catch { return abandon() }
      const after = ctx.getFeet?.()
      if (ctx.cancelled() || !before || !after || Math.hypot(after.x - before.x, after.z - before.z) >= 3) return working('死亡地点の落とし物を拾いに戻っています。')
    }
    if (verticalGap > CLOSE_IN_MAX_DY) return abandon()
    if (!await closeIn(ctx, loot) && !ctx.cancelled()) {
      // A try that got nowhere counts once in MISS_MS: three looks two seconds apart are one try, not three.
      if (Date.now() - (loot.closeMissAt ?? 0) >= MISS_MS) { loot.closeMisses = (loot.closeMisses ?? 0) + 1; loot.closeMissAt = Date.now() }
      if (loot.closeMisses >= 3) return abandon()
    }
    return working('死亡地点の落とし物を拾いに戻っています。')
  }
  if (s.dimension !== loot.dimension || !local && !near(s.position, loot.position, 16)) return { done: true }
  if (!fit || ctx.cancelled()) return { done: true }
  const actors = ctx.runtime.host().entities.snapshot({ kind: 'all' })
  const relevant = actors.filter(a => a.dimension === s.dimension && a.alive !== false)
  if (relevant.some(a => a.kind === 'player' && near(a.position, loot.position, 8))) return abandon()
  // Let the existing tunnel and combat lead the way. Keep the location
  // while the last few metres are under fire, without asking to walk out.
  const fortress = s.dimension === 'nether' && record.nether?.roundTrip && record.nether?.fortress
  if (relevant.some(a => (a.hostile && !bare || ['minecraft:area_effect_cloud', 'minecraft:dragon_fireball', 'minecraft:warden'].includes(a.entityType)) && (!a.positionKnown || near(a.position, s.position, 12) || near(a.position, loot.position, 12)))) {
    return fortress ? { done: true } : abandon()
  }
  if (fortress && !local && !loot.pending && !near(s.position, loot.position, 6)) return { done: true }
  if (loot.pending) {
    const confirmed = itemCount(s, loot.pending.name) > loot.pending.before
    if (!confirmed && Date.now() - loot.pending.at < 1600) return working('拾った品が持ち物に反映されるのを待っています。')
    loot.pending = null
    if (confirmed) {
      loot.recovered = (loot.recovered ?? 0) + 1
      return working('死亡地点のドロップが持ち物に戻ったことを確認しました。')
    }
  }
  // Three unsuccessful walks, not three successes in a scattered pile.
  // Never retry a seen entity ID or make more than eight local walks.
  if ((loot.tried?.length ?? 0) >= 3 + Math.min(5, loot.recovered ?? 0)) return abandon()
  const candidates = relevant.filter(a => a.kind === 'item' && a.positionKnown === true && a.name && a.uniqueId != null &&
    a.count > 0 && near(a.position, loot.position, 5) && !loot.tried?.includes(String(a.uniqueId)))
  if (!candidates.length) return abandon()
  const dryBlock = (x, y, z) => {
    const block = ctx.getBlock(x, y, z)
    return block?.extra?.length || hazards.test(block?.name ?? '') ? null : block
  }
  // A sword changes the next fight. Keep the igniter and tools ahead of
  // spare bows and rubble once the next Nether run is being prepared.
  const rank = a => {
    if (GAIN[a.name] && !bare) return -1
    if (/_sword$|_axe$|:trident$/.test(a.name)) return 0
    if (record.stage === 'nether' && a.name === 'minecraft:flint_and_steel' && !itemCount(s, a.name)) return 1
    if (record.stage === 'nether' && a.name === 'minecraft:bow' && itemCount(s, a.name)) return 4
    if (VALUED.test(a.name)) return 1
    if (/_pickaxe$/.test(a.name)) return 2
    if (/_wool$|:bed$/.test(a.name)) return 3
    if (/:dirt$|:leaf_litter$|_sapling$|:wheat_seeds$/.test(a.name)) return 5
    return 4
  }
  const feet = ctx.getFeet?.()
  const origin = feet ? { ...feet, y: feet.y + 1.62 } : s.position
  const cells = walkableCells(origin, dryBlock)
  for (const drop of candidates.sort((a, b) => rank(a) - rank(b) || dist(a.position, origin) - dist(b.position, origin))) {
    const { x, y, z } = drop.position
    const cell = ctx.getBlock(Math.floor(x), Math.floor(y), Math.floor(z))
    if (!cell?.known || hazards.test(cell.name) || cell.extra?.length || !collectable(drop, cells)) continue
    const stands = [...cells.values()].filter(p => near({ x: p.x + 0.5, y: p.y + 0.5, z: p.z + 0.5 }, drop.position, 1.5) && collectable(drop, new Map([[cellKey(p.x, p.y, p.z), p]])))
    if (!stands.length) continue
    // Walk onto the stack when possible, rather than merely reaching
    // the outer edge of the pickup radius.
    const gap = p => Math.hypot(p.x + 0.5 - x, p.y - y, p.z + 0.5 - z)
    stands.sort((a, b) => gap(a) - gap(b) || dist(a, origin) - dist(b, origin))
    const stand = stands[0]
    loot.tried ??= []
    loot.tried.push(String(drop.uniqueId))
    loot.pending = { name: drop.name, before: itemCount(s, drop.name), at: Date.now() }
    await ctx.hands.walk({ x: stand.x + 0.5, y: stand.y, z: stand.z + 0.5 })
    return working('安全な足場からドロップを回収し、持ち物を再確認します。')
  }
  // A house door can separate a bed and a visible stack even within
  // pickup planning range. Leave by the door before dropping the site.
  if (local && feet && !near(feet, loot.position, 4) && !loot.tried?.length &&
      candidates.some(a => VALUED.test(a.name)) && !loot.closedIn && s.dimension === 'overworld') {
    loot.closedIn = true
    if (await closeIn(ctx, loot)) return working('死亡地点に残った装備を回収できる足場へ向かいます。')
  }
  return abandon()
}

// A respawn can be received before the item entities. While refitting,
// recheck a fresh cluster at the actual death site, never a stale marker.
function rediscoverDrops (ctx, state, r, now) {
  if (r.dimension !== 'overworld' || state.dimension !== r.dimension || r.repeated || !r.position ||
      !r.observedEmpty || !r.deathInventory?.valuedCount || !Number.isFinite(r.at) || now < r.at || now - r.at > 270000 ||
      now < r.retryDropsAt || (r.retryDrops ?? 0) >= 3 || state.health < 16 || !near(ctx.getFeet?.(), r.position, 96) ||
      ctx.shared?.inventoryUncertain || keepInventoryEnabled(ctx, state, r) || isLavaDeath(ctx, r, state.dimension)) return false
  const actors = ctx.runtime.host?.()?.entities?.snapshot?.({ kind: 'all' }) ?? []
  const drops = actors.filter(a => a.kind === 'item' && a.dimension === r.dimension && a.alive && a.positionKnown &&
    a.uniqueId != null && a.count > 0 && near(a.position, r.position, 5))
  if (!drops.some(a => GAIN[a.name]) || !drops.some(a => !GAIN[a.name] && VALUED.test(a.name))) return false
  if (actors.some(a => a.dimension === r.dimension && a.alive !== false && (a.hostile || a.kind === 'player') &&
    (!a.positionKnown || near(a.position, r.position, 12) || near(a.position, ctx.getFeet(), 12)))) return false
  r.retryDrops = (r.retryDrops ?? 0) + 1
  r.retryDropsAt = now + MISS_MS
  return true
}

async function recoverDragon (ctx, record) {
  const recovery = record.recovery
  if (!recovery) return record.lootRecovery ? recoverLoot(ctx, record) : { done: true }
  const state = ctx.runtime.raw()
  if (ctx.cancelled() || state.dead || state.spawnPending || state.inventory?.known !== true || state.inventory.uncertain) return working('復帰後の位置と持ち物の受信を待っています。')
  if (require('./dragon-end-reclaim').arrivalLoss(ctx, record, state)) {
    return working('前哨の装備が足りないため、エンドで落とした装備の回収を優先します。')
  }
  if (!recovery.lootChecked) {
    // Record the first fully received empty respawn before a pickup or a
    // withdrawal. A later iron pick can come from the reserve itself.
    if (emptyHanded(ctx, state)) recovery.observedEmpty = true
    if (recovery.dimension === 'end' && !keepInventoryEnabled(ctx, state, recovery)) {
      require('./dragon-end-reclaim').rememberLoss(record, recovery)
    }
    if (!recovery.repeated && recovery.position && !keepInventoryEnabled(ctx, state, recovery) && !isLavaDeath(ctx, recovery, state.dimension)) {
      record.lootRecovery = { position: recovery.position, dimension: recovery.dimension, at: recovery.at, cause: recovery.cause }
      // A vertical gap can end ordinary ground recovery. Keep the same
      // eligibility checks for a later armed descent on our own ladder.
      if (recovery.dimension === 'overworld' && record.lastDeath && record.lastDeath.at === recovery.at &&
          (record.stage === 'early' || require('./mining/mine-loot').deathLevel(record))) {
        record.lastDeath.mineDrops = { misses: [] }
      }
    }
    recovery.lootChecked = true
  }
  if (!record.lootRecovery && rediscoverDrops(ctx, state, recovery, Date.now())) {
    record.lootRecovery = { position: recovery.position, dimension: recovery.dimension, at: recovery.at,
      cause: recovery.cause, surfaceReturn: true, aged: Date.now() - recovery.at, agedAt: Date.now() }
    ctx.log?.('プレイヤーモード: 死亡地点に遠征の素材と装備が残っているため、作り直す前に回収を試みます。')
  }
  if (record.lootRecovery && state.dimension === recovery.dimension) {
    if (record.lootRecovery.surfaceReturn && Date.now() - recovery.at <= 5 * 60000 && ctx.minePorts && record.early?.mine?.branch?.plan) {
      const exit = await require('./mining/mine-controller').beforeSurfaceSupply(ctx)
      if (exit || ctx.cancelled()) return working(exit?.result?.detail ?? exit?.reason ?? '死亡地点の回収に向けて採掘場から出ます。')
    }
    const loot = await recoverLoot(ctx, record)
    if (!loot.done) return loot
  }
  // Nothing was lost to a death under keepInventory: the kit is still carried, so no reserve is fetched and nothing is
  // gathered for it. After a nether death with every item kept, the recovery went home and began smelting six iron
  // ingots for the reserve before the expedition could go on (live 2026-12-08 22:00-22:08 JST, 「iron_ingot 0/6」).
  if (!recovery.rearm && !record.lootRecovery && keepInventoryEnabled(ctx, state, recovery)) {
    // A death in the nether: the kit carried is the kit of the next entry (nether/kit-commit.js `reenter`).
    if (recovery.dimension === 'nether' && record.stage === 'nether' && state.dimension === 'overworld' &&
        require('./nether/kit-commit').reenter(ctx.shared, (ctx.now ?? Date.now)(), { rods: tripGains(ctx) })) {
      ctx.log?.('プレイヤーモード: ネザーで倒れましたが持ち物は残っているため、装備をそろえ直さずに入り直します（岩に使えるツルハシ・剣・食料 8 個だけ確かめます。ロッドやパールが増えない入り直しは 1 時間に 3 回まで）')
    }
    record.recovery = null
    return working('持ち物はそのまま残っているため、予備装備を取りに行かずに遠征を再開します。')
  }
  // If a non-Overworld respawn anchor exists, let the owning stage navigate
  // that dimension. The outstanding reserve withdrawal survives until home.
  if (state.dimension !== 'overworld') return { done: true }
  recovery.rearm = true
  // A home withdrawal equips the return trip, not the full End kit.
  // Preserve all location evidence but invalidate the lost loadout and
  // distance counters from the old life before starting any supply job.
  const s = record.stronghold
  if (record.stage === 'stronghold' && recovery.fromStage === 'stronghold' &&
      recovery.dimension === 'overworld' && recovery.observedEmpty && s?.departed &&
      !s.portal && !s.surface && !s.outpostChest && !s.prepared &&
      !require('./keep-inventory').keepInventoryRule(ctx, state)) {
    delete s.departed
    delete s.kitReady
    for (const key of ['seedFeet', 'seedLeft', 'seedProgressLeft', 'seedMisses', 'seedStill']) delete s[key]
    ctx.log?.('要塞遠征: 死亡後に持ち物が空になったため、候補地点を残して装備とアイを確認し直します。')
  }
  const outpost = record.stronghold.outpostChest
  const useOutpost = outpost && record.stage === 'end'
  const home = ctx.shared.playerHouse?.origin
  // A reserve still being stocked is used too: what it already holds (an iron sword, armour) is taken back, nothing is
  // gathered for what it lacks (live 2026-11-26 22:40 JST: died while the reserve held an iron sword and four iron pieces,
  // and the recovery ended at once because the reserve was not ready, leaving the Bot with a wooden sword).
  const partial = !useOutpost && (!record.early.reserveReady || recovery.partial === true) && !!home
  const chest = useOutpost ? outpost : home ? (record.early.reserveReady || partial ? record.early.reserveAt ?? chestOf(home) : null) : record.early.reserveReady && ctx.shared.playerBase
  if (!chest) {
    record.recovery = null
    return { done: true }
  }
  if (recovery.gather) {
    const { name, count } = recovery.gather
    // Auto-equip can move a just-crafted item out of the main bag
    // before acquire() gets its next look. This order equips the player,
    // not a second set for a chest. Check the authoritative slot first.
    if (count === 1 && ctx.runtime.armor && (name === 'shield' || /_(helmet|chestplate|leggings|boots)$/.test(name))) {
      const armor = ctx.runtime.armor()
      if (ctx.shared?.inventoryUncertain || armor?.known !== true) return working('復帰用の防具とオフハンドの受信を待っています。')
      const slots = name === 'shield' ? [armor.offhand] : armor.worn ?? []
      const kit = require('./dragon-supply-kit')
      if (kit.countOrBetter(name, slots.filter(i => i?.name).map(i => ({ ...i, count: i.count ?? 1 }))) > 0) {
        delete recovery.gather
        return working(name === 'shield' ? '復帰用の盾をオフハンドに確認しました。' : '復帰用の防具を装備欄で確認しました。')
      }
    }
    // A tool, sword or piece of armour needed for the final trip can
    // serve during rearm too. Keep the iron order while the stock is
    // checked so a missing stack never starts a diamond mining trip.
    if (count === 1 && record.stage === 'stronghold' && !s?.departed && !useOutpost &&
        !recovery.repeated && name.startsWith('iron_') && ctx.runtime.inventory) {
      const bag = ctx.runtime.inventory()
      if (ctx.shared?.inventoryUncertain || !bag?.known || bag.uncertain || !Array.isArray(bag.items)) {
        return working('復帰用の装備と材料の受信を待っています。')
      }
      const kit = require('./dragon-supply-kit')
      if (kit.countOrBetter(name, bag.items)) {
        delete recovery.gather
        return working('復帰に使える装備を持ち物で確認しました。')
      }
      const upgrade = name.replace(/^iron_/, 'diamond_')
      const need = require('./dragon-supply-recipes').ingredient[upgrade]?.diamond
      const atHome = home ? require('./stock-count').stored(ctx.shared, 'diamond', { home: true }) : 0
      const available = kit.count('diamond', bag.items) + atHome + require('./mining/mine-fetch').reachableStored(ctx, 'diamond')
      if (need > 0 && available >= need) {
        const made = await ctx.supplies.acquire(upgrade, 1)
        if (made.done && !ctx.cancelled()) delete recovery.gather
        return working(made.reason)
      }
    }
    // Food goes through the supplies too: inside the mine with raw meat and no fuel, they mine the coal there. Straight
    // to provisionFood, the cook walked home for want of coal and the coal step walked back down, twenty minutes over
    // (live 2026-11-28 23:42-00:03 JST: raw meat 8, no coal or wood, 「coal 0/1」 then 「狩りで得た肉を確認して調理します」).
    const result = name === 'food' && typeof ctx.supplies?.acquire !== 'function' ? await provisionFood(ctx, count) : await ctx.supplies.acquire(name, count)
    if (result.done && !ctx.cancelled()) delete recovery.gather
    return working(result.reason)
  }
  if (!near(ctx.getFeet(), chest, 5)) {
    // The player may have rejoined on a fractional rung after collecting
    // drops. Hand off to the same ladder exit used by supply trips before
    // asking a surface path to start in midair.
    if (ctx.minePorts && record.early?.mine?.branch?.plan) {
      const exit = await require('./mining/mine-controller').beforeSurfaceSupply(ctx)
      if (exit || ctx.cancelled()) return working(exit?.result?.detail ?? exit?.reason ?? '採掘場の出口を確認しています。')
    }
    if (useOutpost) {
      const goal = record.stronghold.surface ?? chest
      if (Math.hypot(ctx.getFeet().x - chest.x, ctx.getFeet().z - chest.z) > 40) await ctx.travelTo({ destination: { x: goal.x, z: goal.z } }, { aborted: ctx.cancelled })
      else await navigate(ctx, record.stronghold, chest)
    } else if (home) await approachHome(ctx, chest)
    else if (near(ctx.getFeet(), chest, 20)) await ctx.hands.approach(chest, 3)
    else return working('復帰地点から出撃所までの安全な経路を確認しています。')
    return working('記録した予備装備チェストへ戻っています。')
  }
  const options = { mode: 'recover', kit: useOutpost ? 'end' : 'home', keepReserve: recovery.repeated === true, partial, signal: ctx.signal, aborted: ctx.cancelled }
  const kit = await ctx.supplies.reserve(chest, options)
  if (!kit.done || ctx.cancelled()) {
    if (kit.missing?.name && Number.isFinite(kit.missing.count)) recovery.gather = { name: kit.missing.name, count: kit.missing.count }
    return working(kit.reason)
  }
  if (!useOutpost && record.stage === 'early') {
    record.early.reserveReady = false
    record.early.outfitted = false
    delete record.early.gather
  }
  record.recovery = null
  return working('復帰装備を持ち物で確認しました。保存した遠征を再開します。')
}

// Earlier drops can reappear when the home chunks load again. Take
// nearby tools from a cluster on the way back, never travel to a stale
// marker or give up a valuable death site for disposable equipment.
function starterKit (shared, record, runtime, feet) {
  const home = record?.early?.waterguard
  if (!shared.expeditionStarterOnly || !feet || record.stage !== 'early' || !home?.origin || home.starter?.ready ||
    !record.lastDeath || record.lastDeath.dimension !== 'overworld' || record.recovery?.deathInventory?.valuedCount > 0 ||
    shared.inventoryUncertain || Date.now() < (shared.starterKitRetry ?? 0) ||
    Math.hypot(feet.x - home.origin.x - 8, feet.z - home.origin.z - 9) > 32) return null
  const s = runtime.raw()
  if (s.dimension !== 'overworld' || !(s.health >= 12) || !s.inventory?.known || s.inventory.uncertain) return null
  const missing = ['stone_sword', 'stone_pickaxe'].filter(n => !s.inventory.items.some(i => i.count > 0 && i.name?.endsWith(n.slice(5))))
  if (!missing.length) return null
  const observed = runtime.host?.()?.entities?.snapshot?.({ kind: 'all' })
  if (!Array.isArray(observed)) return null
  const actors = observed.filter(a => a.dimension === 'overworld' && a.alive !== false)
  if (actors.some(a => a.kind === 'player')) return null
  const drops = actors.filter(a => a.kind === 'item' && a.alive && a.positionKnown && a.count > 0 && near(a.position, feet, 22))
  for (const name of missing) {
    const tool = drops.find(a => a.name === 'minecraft:' + name)
    if (tool && drops.some(a => /_wool$|_log$|:cobblestone$/.test(a.name) && near(a.position, tool.position, 6)) &&
      !actors.some(a => a.hostile && (!a.positionKnown || near(a.position, tool.position, 10)))) return name
  }
  return null
}

// Take a missing tool still in a fresh pile when passing it after the
// initial recovery. No long-distance trip or digging to reach leftovers.
async function passTools (ctx, record, now = Date.now()) {
  const loss = record.lastDeath, feet = ctx.getFeet?.(), s = ctx.runtime.raw()
  if (record.stage !== 'nether' || loss?.stage !== 'nether' || loss.dimension !== 'overworld' ||
      !Number.isFinite(loss.at) || now < loss.at || now - loss.at > 270000 || !near(feet, loss.position, 20) ||
      !ctx.shared.expeditionStarterOnly || ctx.shared.inventoryUncertain || now < (ctx.shared.toolPickupRetry ?? 0) ||
      s.dimension !== 'overworld' || !(s.health >= 16) || !s.inventory?.known || s.inventory.uncertain ||
      !ctx.operations?.perception?.entities || keepInventoryEnabled(ctx, s)) return null
  const actors = ctx.operations.perception.entities().filter(a => a.dimension === s.dimension && a.alive !== false)
  if (actors.some(a => (a.hostile || a.kind === 'player') && (!a.positionKnown || near(a.position, loss.position, 12) || near(a.position, feet, 12)))) return null
  const pile = actors.filter(a => a.kind === 'item' && a.alive && a.positionKnown && a.count > 0 && near(a.position, loss.position, 6))
  if (pile.length < 2) return null
  for (const name of ['flint_and_steel', 'stone_pickaxe', 'torch']) {
    if (itemCount(s, 'minecraft:' + name) || !pile.some(a => a.name === 'minecraft:' + name && near(a.position, feet, 16))) continue
    ctx.shared.toolPickupRetry = now + MISS_MS
    const got = await require('./supply-drops').pickUpSupply(ctx, name, 16, a => near(a.position, loss.position, 6))
    if (!got) return null
    delete ctx.shared.toolPickupRetry
    return { phase: 'recovering', reason: `死亡地点に残っていた ${name} を回収し、持ち物で確認しました。` }
  }
  return null
}

module.exports = { lootAge, recoverDragon, starterKit, passTools, WALK_BACK_M }
