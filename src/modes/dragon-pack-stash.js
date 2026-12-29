'use strict'

// Stashing currently-unneeded items into home or mine chests when the expedition bag is full.
//
// With 35/36 slots holding useful items (extra tools, ingots, slabs, ladders, saplings,
// spare blocks, fragmented food, etc.), discardJunk had nothing throwable and logged
// 「持ち物が満杯ですが、捨てられる物がありません」 every minute while arrow crafting (28/32)
// stalled and minePackRoom re-banked fetched feathers (live 2026-12-07 02:40-02:50 JST).
//
// Here:
// - `activeSupplyKeep(ctx)` returns everything the active supply craft/fetch needs right now
//   (including transitive recipe/smelt materials and gravel for flint), so neither minePackRoom
//   nor stashPackRoom nor discard ever removes them.
// - `stashableStacks(ctx, inventory, { goalKey })` selects whole stacks not needed for the
//   current stage/supply so every transferred stack frees a main slot.
// - `stashPackRoom(ctx, { goalKey, inMine })` banks those stacks into the mine's storage room
//   (when inside a mine with ready storage) or the home base's large chests, recording their
//   contents in playerChestMemory so dragon-stored-items / mine-fetch withdraw them when needed.
const { matches, bare, home, nether, end, spare, combined, count } = require('./dragon-supply-kit')
const { ingredient, smelted, small } = require('./dragon-supply-recipes')
const { mergeKeep, waterguardKeep } = require('./house/waterguard-carry')
const { occupied } = require('./mining/mine-carry')
const { mineWorldScope, sameWorld } = require('./mining/mine-state')
const { toolOf } = require('../quarry/quarry-rules')

const FULL = 35
const TARGET_USED = 30
const FREE_SLOTS = 36 - TARGET_USED
const ACTIVE_SUPPLY_KEEP_MS = 30 * 60000
const FLINT_KEEP_MS = 60 * 60000
const RETAINED_REST_MS = 5 * 60000
const STASH_TIMEOUT_MS = 4 * 60000
const outpostKit = Object.fromEntries(combined(end, spare))

// The fishing rod stays in the bag: stashed with the rest, it was walked back for from the house's chest before every
// fishing session (live 2026-12-09 13:24, 14:04, 14:11 and 14:43 JST, 「釣り竿がチェスト … にあるため、作らずに取り出します」,
// one to three minutes each, after the stashes of 13:53 and 14:40).
const ALWAYS_KEEP = /^(?:totem_of_undying|arrow|spectral_arrow|tipped_arrow|ender_eye|ender_pearl|blaze_rod|blaze_powder|potion|fishing_rod)$/
const RAW_MEAT = /^(?:beef|porkchop|mutton|chicken|rabbit|cod|salmon)$/
const ARMOR_SLOTS = ['helmet', 'chestplate', 'leggings', 'boots']
const ARMOR_TIER = { leather: 1, golden: 2, chainmail: 2, iron: 3, diamond: 4, netherite: 5 }

function mainRows (inventory) {
  return inventory?.known === true && inventory.uncertain !== true && Array.isArray(inventory.items)
    ? inventory.items.filter(item => item?.count > 0 && Number.isInteger(item.slot) && item.slot >= 0 && item.slot < 36)
    : null
}

function addMaterialChain (out, name, seen = new Set()) {
  const item = bare(name)
  if (!item || seen.has(item)) return
  seen.add(item)
  if (item === 'flint') {
    out.flint = Math.max(out.flint ?? 0, 64)
    out.gravel = Math.max(out.gravel ?? 0, 64)
  }
  if (item === 'planks') {
    out.planks = Math.max(out.planks ?? 0, 64)
    out.log = Math.max(out.log ?? 0, 16)
  }
  const recipe = ingredient[item]
  if (recipe) {
    if (!small.has(item)) out.crafting_table = Math.max(out.crafting_table ?? 0, 1)
    for (const part of Object.keys(recipe)) {
      out[part] = Math.max(out[part] ?? 0, 64)
      addMaterialChain(out, part, seen)
    }
  }
  const raw = smelted[item]
  if (raw) {
    out[raw] = Math.max(out[raw] ?? 0, 64)
    out.coal = Math.max(out.coal ?? 0, 16)
    out.charcoal = Math.max(out.charcoal ?? 0, 16)
    // The furnace that smelts it too, as the crafting table for a recipe: banked with the bag's room made, the furnace
    // for golden_boots ← gold_ingot ← raw_gold was asked for again ten minutes later, and eight logs and sixty-four
    // cobblestone were gathered for a new one (live 2026-12-09 05:32-05:53 JST).
    out.furnace = Math.max(out.furnace ?? 0, 1)
    addMaterialChain(out, raw, seen)
  }
}

// Items currently being gathered, fetched or crafted by the expedition.
function activeSupplyKeep (ctx) {
  const shared = ctx?.shared ?? {}
  const now = (ctx?.now ?? Date.now)()
  const out = {}
  // Apply this to the mine's capacity deposits too. A zero construction
  // demand once banked both outpost chests on the deepest level.
  if (shared.expeditionStarterOnly && ctx.memory?.stage === 'stronghold' && !ctx.memory.stronghold?.reserve &&
      !require('./keep-inventory').keepInventoryRule(ctx)) {
    Object.assign(out, outpostKit, { chest: 2, raw_iron: 33 })
    const r = ctx.memory.recovery
    if (r?.rearm && !r.repeated && !ctx.memory.stronghold?.departed && r.gather?.name?.startsWith('iron_')) {
      const upgrade = r.gather.name.replace(/^iron_/, 'diamond_')
      const need = require('./dragon-supply-recipes').ingredient[upgrade]?.diamond
      if (need) out.diamond = Math.max(out.diamond ?? 0, need)
    }
  }
  const active = shared.activeSupply
  if (active?.name && now - Number(active.at ?? 0) < ACTIVE_SUPPLY_KEEP_MS) {
    const item = bare(active.name)
    out[item] = Math.max(out[item] ?? 0, Math.max(1, Number(active.target) || 1))
    addMaterialChain(out, item)
  }
  const fetch = shared.mineFetch
  if (fetch?.name) {
    const item = bare(fetch.name)
    out[item] = Math.max(out[item] ?? 0, Math.max(64, Number(fetch.target) || 64))
  }
  const flintAt = shared.flintWantedAt
  // Sifting for the fortress can run between two food hunts. The
  // outer supply may still say food or flint when the bag fills.
  if (ctx.memory?.stage === 'nether' && ctx.memory.nether?.blazeSpawner &&
      [shared.netherTopUp?.['fortress:flint']?.seen, shared.netherTopUp?.['fortress:arrows']?.seen,
        shared.fortressGravel?.at].some(at => Number.isFinite(at) && now >= at && now - at < 180000)) {
    for (const part of ['gravel', 'flint', 'feather', 'stick']) out[part] = Math.max(out[part] ?? 0, 4)
  }
  if (Number.isFinite(flintAt) && now - flintAt < FLINT_KEEP_MS) {
    out.flint = Math.max(out.flint ?? 0, 64)
    out.gravel = Math.max(out.gravel ?? 0, 64)
  }
  // The tunnel's stone pickaxes (nether/tunnel-pick-budget.js) are kept by the pack room too, not only by the stash: a
  // full bag threw two of them while the third was being made (live 2026-12-09 20:53:53 JST, 「チェストを使えないため、
  // いらない物を 9 枠捨てました（… stone_pickaxe、stone_pickaxe …）」), as the discard keeps two of one tier.
  const tunnelPicks = require('./nether/tunnel-pick-budget').stoneKept(ctx?.memory?.nether)
  if (tunnelPicks > 0) out.stone_pickaxe = Math.max(out.stone_pickaxe ?? 0, tunnelPicks)
  // A better but nearly spent iron sword must not make the tunnel's
  // freshly made stone spare disposable during the next pack sort.
  if (shared.expeditionStarterOnly && ctx.memory?.stage === 'nether' && ctx.memory.nether?.roundTrip) {
    out.stone_sword = Math.max(1, out.stone_sword ?? 0)
  }
  // A full pack can go straight to the discard fallback while finishing a
  // room. Its stone picks are just as necessary as on a normal deposit.
  const mine = ctx?.memory?.early?.mine?.branch
  if (ctx?.memory?.stage === 'early' && mine?.request && !mine.request.delivered && mine.shaft?.landings?.[mine.request.layer]) {
    out.stone_pickaxe = Math.max(4, out.stone_pickaxe ?? 0)
  }
  const gather = ctx?.memory?.early?.gather
  if (gather?.name) {
    const item = bare(gather.name)
    out[item] = Math.max(out[item] ?? 0, Math.max(1, Number(gather.count) || 1))
    addMaterialChain(out, item)
  }
  return out
}

function armorTierOf (item, piece) {
  const match = new RegExp(`^minecraft:([a-z]+)_${piece}$`).exec(item?.name ?? '')
  return match ? (ARMOR_TIER[match[1]] ?? 0) : 0
}

function toolUses (item) {
  if (item?.durabilityRemaining != null) return item.durabilityRemaining
  if (Number.isSafeInteger(item?.maxDurability) && Number.isSafeInteger(item?.durabilityUsed)) {
    return item.maxDurability - item.durabilityUsed
  }
  return 999
}

function stageKeep (ctx, goalKey) {
  const record = ctx?.memory ?? {}
  const stage = record.stage ?? 'early'
  const out = {
    cobblestone: 64,
    torch: 32,
    planks: 16,
    stick: 16,
    crafting_table: 1,
    flint_and_steel: 1,
    water_bucket: 1,
    bow: 1,
    food: 32
  }
  const addKit = (kit, mult = 1) => {
    for (const [name, amount] of kit) {
      out[name] = Math.max(out[name] ?? 0, amount * mult)
    }
  }
  if (goalKey === 'early.home_reserve') {
    addKit(home, 2)
    if (record.early?.reserveIron) {
      out.iron_ingot = Math.max(out.iron_ingot ?? 0, Number(record.early.reserveIron.target) || 24)
      out.raw_iron = Math.max(out.raw_iron ?? 0, 64)
      out.coal = Math.max(out.coal ?? 0, 16)
    }
  } else if (goalKey === 'early.diamond_kit' || goalKey === 'early.diamond') {
    out.diamond = 64
    out.ladder = 32
    out.coal = 16
    out.charcoal = 16
    // The shaft can yield the first iron before the storage room is
    // finished. The same trip home cooks it and equips the next descent.
    const mine = record.early?.mine?.branch, layer = mine?.request?.layer
    if (layer && mine.shaft?.landings?.[layer]) {
      out.cobblestone_slab = 12
      out.stone_pickaxe = Math.max(out.stone_pickaxe ?? 0, 4)
      if (!mine.lobbyReady?.[layer]) out.chest = 2 * require('./mining/mine-commissioning').INITIAL_PAIRS
    }
    if (ctx?.shared?.waterguardAutoBuild === true) out.bucket = Math.max(out.bucket ?? 0, 2)
  } else if (goalKey === 'early.nether_kit' || stage === 'nether') {
    addKit(nether, 1)
    out.obsidian = Math.max(out.obsidian ?? 0, 14)
    // The stone pickaxes made for the tunnel to the fortress stay in the bag (nether/tunnel-pick-budget.js).
    const tunnelPicks = require('./nether/tunnel-pick-budget').stoneKept(record.nether)
    if (tunnelPicks > 0) out.stone_pickaxe = Math.max(out.stone_pickaxe ?? 0, tunnelPicks)
    // The bed for the overworld gate is carried until it stands there (nether/gate-bed.js).
    if (!record.nether?.gateBed?.bed) out.bed = Math.max(out.bed ?? 0, 1)
    if (stage === 'nether') {
      out.gold_ingot = Math.max(out.gold_ingot ?? 0, 64)
      out.nether_wart = Math.max(out.nether_wart ?? 0, 64)
      out.glass_bottle = Math.max(out.glass_bottle ?? 0, 16)
      out.brewing_stand = Math.max(out.brewing_stand ?? 0, 1)
      out.magma_cream = Math.max(out.magma_cream ?? 0, 16)
    }
  } else if (stage === 'stronghold' || stage === 'end') {
    addKit(end, 1)
    out.phantom_membrane = Math.max(out.phantom_membrane ?? 0, 16)
    if (stage === 'stronghold') {
      out.iron_ingot = Math.max(out.iron_ingot ?? 0, 27)
      out.bed = Math.max(out.bed ?? 0, 1)
    }
  }
  const branch = record.early?.mine?.branch
  const request = branch?.request && branch.request.delivered !== true ? { [branch.request.resource]: branch.request.targetHeld } : null
  return mergeKeep(out, waterguardKeep(record.early?.waterguard), request, activeSupplyKeep(ctx))
}

// Whole main-inventory stacks that are not needed right now and can be safely banked in a chest.
function stashableStacks (ctx, inventory, { goalKey = null } = {}) {
  const rows = mainRows(inventory)
  if (!rows) return null
  const keep = stageKeep(ctx, goalKey)
  if (keep.water_bucket > 1) keep.bucket = Math.max(keep.bucket ?? 0, keep.water_bucket - count('water_bucket', rows))
  // The first obsidian trip fills the carried bucket before going down to
  // lava. Keep that vessel through the last pack sort at the starter.
  if ((goalKey === 'early.nether_kit' || ctx.memory?.stage === 'nether' && !ctx.memory.nether?.gate) &&
      !rows.some(item => matches('water_bucket', item))) keep.bucket = Math.max(keep.bucket ?? 0, 1)
  const worn = ctx?.runtime?.armor?.()
  const wornItems = worn?.known === true ? [...(worn.worn ?? []), ...(worn.offhand?.name ? [worn.offhand] : [])].filter(i => i?.name) : []
  const protectedSlots = new Set()

  // 1. Always keep essential combat/progression stacks.
  for (const item of rows) {
    if (ALWAYS_KEEP.test(bare(item.name))) protectedSlots.add(item.slot)
  }

  // 2. Keep best working sword, best working pickaxe, and 1 spare stone pickaxe when best is iron+.
  const swords = rows.filter(item => toolOf(item)?.kind === 'sword' && toolUses(item) > 0)
    .sort((a, b) => (toolOf(b)?.tier ?? 0) - (toolOf(a)?.tier ?? 0) || toolUses(b) - toolUses(a))
  if (swords[0]) protectedSlots.add(swords[0].slot)

  const picks = rows.filter(item => toolOf(item)?.kind === 'pickaxe' && toolUses(item) > 0)
    .sort((a, b) => (toolOf(b)?.tier ?? 0) - (toolOf(a)?.tier ?? 0) || toolUses(b) - toolUses(a))
  if (picks[0]) {
    protectedSlots.add(picks[0].slot)
    if ((toolOf(picks[0])?.tier ?? 0) >= 3) {
      const spare = picks.slice(1).find(item => item.name === 'minecraft:stone_pickaxe')
      if (spare) protectedSlots.add(spare.slot)
    }
  }

  // 3. Keep 1 shield if not already in offhand.
  if (!wornItems.some(item => item.name === 'minecraft:shield')) {
    const shield = rows.find(item => item.name === 'minecraft:shield' && toolUses(item) > 0)
    if (shield) protectedSlots.add(shield.slot)
  }

  // 4. Keep best armor piece per slot if not already worn (plus diamond boots if wearing golden boots).
  for (const piece of ARMOR_SLOTS) {
    const wornPiece = wornItems.find(item => armorTierOf(item, piece) > 0)
    const carried = rows.filter(item => armorTierOf(item, piece) > 0 && toolUses(item) > 0)
      .sort((a, b) => armorTierOf(b, piece) - armorTierOf(a, piece) || toolUses(b) - toolUses(a))
    if (!carried.length) continue
    if (!wornPiece || armorTierOf(carried[0], piece) > armorTierOf(wornPiece, piece)) {
      protectedSlots.add(carried[0].slot)
    }
  }

  // 5. Keep planks/food/log groups and named quotas using the largest stacks first so fewer slots stay occupied.
  const cookedTotal = rows.filter(item => matches('food', item)).reduce((sum, item) => sum + item.count, 0)
  const planksTotal = rows.filter(item => matches('planks', item)).reduce((sum, item) => sum + item.count, 0)
  const remaining = { ...keep }
  for (const wornItem of wornItems) {
    const name = bare(wornItem.name)
    if (remaining[name] > 0) remaining[name] = Math.max(0, remaining[name] - 1)
  }
  // A nearly broken bow in the first slot must not send the longer-lived
  // one to storage. Unknown wear is never treated as a fresh bow.
  const bows = rows.filter(item => item.name === 'minecraft:bow')
  if (bows.length > remaining.bow) {
    const life = new Map()
    for (const item of bows) {
      const wear = item.durabilityKnown === true && Number.isSafeInteger(item.durabilityRemaining)
        ? item.durabilityRemaining
        : require('./stronghold/bow-reserve').uses(item, ctx.runtime?.dragonItems?.rawItem?.(item.slot), ctx.runtime)
      life.set(item.slot, wear ?? -1)
    }
    bows.sort((a, b) => life.get(b.slot) - life.get(a.slot) || a.slot - b.slot)
  }
  for (const bow of bows.slice(0, remaining.bow)) protectedSlots.add(bow.slot)
  remaining.bow = 0
  if (planksTotal < 16) remaining.log = Math.max(remaining.log ?? 0, 8)
  const rawMeatNeed = cookedTotal < 16 ? Math.max(0, 16 - cookedTotal) : 0
  let rawMeatLeft = rawMeatNeed

  const sorted = [...rows].sort((a, b) => b.count - a.count || a.slot - b.slot)
  for (const item of sorted) {
    if (protectedSlots.has(item.slot)) {
      const name = bare(item.name)
      if (name in remaining) remaining[name] = Math.max(0, remaining[name] - item.count)
      continue
    }
    const name = bare(item.name)
    let matched = false
    if (remaining[name] > 0) {
      remaining[name] = Math.max(0, remaining[name] - item.count)
      matched = true
    }
    for (const group of ['food', 'planks', 'log']) {
      if (remaining[group] > 0 && matches(group, item)) {
        remaining[group] = Math.max(0, remaining[group] - item.count)
        matched = true
      }
    }
    // Wool asked for by its group (a bed's three) is wool of any colour: only exact names were read, and the wool taken
    // out for a bed could go back into the chest it came from.
    if (!matched && remaining.wool > 0 && /_wool$/.test(name)) {
      remaining.wool = Math.max(0, remaining.wool - item.count)
      matched = true
    }
    if (!matched && rawMeatLeft > 0 && RAW_MEAT.test(name)) {
      rawMeatLeft = Math.max(0, rawMeatLeft - item.count)
      matched = true
    }
    if (matched) protectedSlots.add(item.slot)
  }

  // Only whole non-protected stacks go into the chest so every deposited stack frees a slot.
  return rows
    .filter(item => !protectedSlots.has(item.slot))
    .map(item => ({ slot: item.slot, name: item.name, count: item.count }))
}

function clearPending (shared) {
  delete shared.dragonStashPending
  delete shared.dragonStashStartedAt
  delete shared.dragonStashWhere
}

function readyMineLayer (ctx, branch) {
  if (!branch?.plan || !branch.lobbyReady) return null
  const raw = ctx.runtime?.mineState?.() ?? ctx.runtime?.raw?.()
  if (branch.plan.scope && !sameWorld(branch.plan.scope, mineWorldScope(raw))) return null
  const feetY = ctx.getFeet?.()?.y ?? branch.plan.site?.surfaceY ?? 0
  const layer = branch.request?.layer ?? 'upper'
  if (branch.lobbyReady[layer]) return layer
  return (branch.plan.layers ?? [])
    .filter(level => branch.lobbyReady[level.id])
    .sort((a, b) => Math.abs(a.y - feetY) - Math.abs(b.y - feetY))[0]?.id ?? null
}

// Banks currently-unneeded items into the mine's storage room (when inside a mine) or home chests.
async function stashPackRoom (ctx, { goalKey = null, inMine = false } = {}) {
  const shared = ctx?.shared ?? {}
  const now = (ctx?.now ?? Date.now)()
  const inv = shared.inventoryUncertain ? null : ctx.runtime?.inventory?.()
  const used = occupied(inv)
  if (used == null) return null
  // A route cut from a mine to a lava pool is outside its room graph.
  // Let the local pack handler remove surplus rubble instead of trying
  // to pillar up to the house from deep underground.
  if (!inMine && require('./nether/gate-excavation').undergroundGate(ctx)) {
    clearPending(shared)
    return null
  }

  if (shared.dragonStashPending === true) {
    if (used <= TARGET_USED) {
      clearPending(shared)
      return null
    }
  } else {
    if (used < FULL) return null
    if (now < Number(shared.dragonStashRetainedUntil ?? 0)) return null
  }

  const stacks = stashableStacks(ctx, inv, { goalKey })
  if (!stacks?.length) {
    clearPending(shared)
    shared.dragonStashRetainedUntil = now + RETAINED_REST_MS
    return null
  }

  const branch = ctx.memory?.early?.mine?.branch
  const mineLayer = inMine && shared.dragonStashWhere !== 'home' ? readyMineLayer(ctx, branch) : null
  const canMine = Boolean(mineLayer && typeof ctx.minePorts?.storage?.deposit === 'function')
  const canHome = Boolean(shared.playerHouse?.origin && typeof ctx.minePorts?.storage?.depositHome === 'function')
  if (!canMine && !canHome) {
    clearPending(shared)
    return null
  }

  shared.dragonStashPending = true
  shared.dragonStashStartedAt ??= now
  const where = canMine ? 'mine' : 'home'
  shared.dragonStashWhere = where

  if (now - shared.dragonStashStartedAt > STASH_TIMEOUT_MS) {
    clearPending(shared)
    shared.dragonStashRetainedUntil = now + RETAINED_REST_MS
    ctx.log?.(`プレイヤーモード: ${where === 'mine' ? '採掘場' : '本拠点'}のチェストへ持ち物を預けられないため、一時的に作業へ戻ります`)
    return null
  }

  const select = current => stashableStacks(ctx, current, { goalKey })

  if (where === 'mine') {
    const { reachStorage } = require('./mining/mine-stock')
    const { received } = require('./mining/mine-common')
    const reached = await reachStorage(ctx, branch, mineLayer)
    if (!received(reached)) {
      return { phase: 'waiting', where: 'mine', reason: '持ち物が満杯のため、いま要らない物を採掘場のチェストへ預けに向かっています。' }
    }
    const out = await ctx.minePorts.storage.deposit(branch.plan, { layer: mineLayer, freeSlots: FREE_SLOTS, drain: true, select })
    const after = occupied(shared.inventoryUncertain ? null : ctx.runtime?.inventory?.())
    if (out?.code === 'MINE_STORAGE_FULL' || out?.code === 'MINE_STORAGE_EXPANSION_REQUIRED') {
      if (canHome) {
        shared.dragonStashWhere = 'home'
        ctx.log?.('プレイヤーモード: 採掘場のチェストが満杯のため、いま要らない物を本拠点のチェストへ預けます')
        return { phase: 'waiting', where: 'home', reason: '採掘場のチェストが満杯のため、本拠点のチェストへ持ち物を預けに向かっています。' }
      }
      clearPending(shared)
      shared.dragonStashRetainedUntil = now + RETAINED_REST_MS
      return null
    }
    if (out?.code === 'MINE_CAPACITY_FREED' || out?.code === 'MINE_CAPACITY_READY' || (after != null && after <= TARGET_USED)) {
      clearPending(shared)
      delete shared.dragonPackAt
      ctx.log?.(`プレイヤーモード: いま要らない物を採掘場のチェストへ預けて持ち物を空けました（${after ?? '?'}/36 枠）`)
      return { phase: 'waiting', where: 'mine', reason: 'いま要らない物を採掘場のチェストへ預けて持ち物を空けました。' }
    }
    if (out?.code === 'MINE_CAPACITY_RETAINED') {
      clearPending(shared)
      shared.dragonStashRetainedUntil = now + RETAINED_REST_MS
      return null
    }
    return { phase: 'waiting', where: 'mine', reason: 'いま要らない物を採掘場のチェストへ預けています。' }
  }

  if (inMine) {
    const leaving = await require('./mining/mine-controller').beforeSurfaceSupply(ctx)
    if (leaving) return { ...leaving, where: 'home' }
  }
  const out = await ctx.minePorts.storage.depositHome({ freeSlots: FREE_SLOTS, drain: true, select })
  const after = occupied(shared.inventoryUncertain ? null : ctx.runtime?.inventory?.())
  if (out?.code === 'MINE_CAPACITY_FREED' || out?.code === 'MINE_CAPACITY_READY' || (after != null && after <= TARGET_USED)) {
    clearPending(shared)
    delete shared.dragonPackAt
    ctx.log?.(`プレイヤーモード: いま要らない物を本拠点のチェストへ預けて持ち物を空けました（${after ?? '?'}/36 枠）`)
    return { phase: 'waiting', where: 'home', reason: 'いま要らない物を本拠点のチェストへ預けて持ち物を空けました。' }
  }
  if (out?.code === 'MINE_HOME_STORAGE_FULL_OR_UNKNOWN') {
    const made = typeof ctx.storage?.chest === 'function' ? await ctx.storage.chest() : false
    if (made) {
      return { phase: 'waiting', where: 'home', reason: '本拠点に新しいラージチェストを置いて持ち物を預けます。' }
    }
    clearPending(shared)
    shared.dragonStashRetainedUntil = now + RETAINED_REST_MS
    ctx.log?.('プレイヤーモード: 本拠点のチェストが満杯で新しいチェストも置けないため、ほかの手段で空きを作ります')
    return null
  }
  if (out?.code === 'MINE_CAPACITY_RETAINED') {
    clearPending(shared)
    shared.dragonStashRetainedUntil = now + RETAINED_REST_MS
    return null
  }
  return { phase: 'waiting', where: 'home', reason: '持ち物が満杯のため、いま要らない物を本拠点のチェストへ預けに向かっています。' }
}

module.exports = { activeSupplyKeep, stashableStacks, stashPackRoom, FULL, TARGET_USED }
