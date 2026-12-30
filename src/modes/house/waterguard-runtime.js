'use strict'

const ROOF_TRIES = 3 // failed roof-way checks a once-finished base allows before it goes on

// The automatic builder is a step of the expedition, sharing its cancellation,
// health/combat ownership and durable world-scoped checkpoint with mining.
// It does not create a competing timer or replace a saved mine plan/cursor.
const STALE_REQUEST_MS = 10 * 60000
const model = require('./waterguard-blueprint')
const site = require('./waterguard-site')
const schedule = require('./waterguard-schedule')
const lifecycle = require('./waterguard-stages')
const { journal, liveScope } = require('./waterguard-journal')
const { insideMine } = require('../mining/mine-location')
const { objectiveNow } = require('../dragon-early')
const { mineHolds } = require('./waterguard-mine-hold')
const { verifyHouseChests } = require('./house-large-chests')
const { access, reachWaterguard, adoptWaterguard, migrateWaterguard } = require('./waterguard-home')
const { roofAccess, accessLayout, waterguardInside, waterguardRoom } = require('./waterguard-access')
const working = (reason, code = 'WATERGUARD_BUILD') => ({ phase: 'working', done: false, reason, code })
const waiting = (reason, code) => ({ phase: 'waiting', done: false, reason, code })
const CURB_RETRY_MS = 10 * 60 * 1000
// The ground cells of a working base's levelling missed three times, set aside for CURB_RETRY_MS (see runWaterguard).
function restGroundMisses (steps, state, now) {
  if (state?.operational !== true && state?.done !== true) return steps
  return steps.filter(s => !(s.kind === 'ground' && (state.failures?.[s.id]?.tries ?? 0) >= 3 && now - (state.failures[s.id]?.at ?? 0) < CURB_RETRY_MS))
}
const copy = value => value == null ? null : structuredClone(value)
const near = (feet, origin, radius = 36) => feet && Math.abs(feet.y - origin.y) < 12 && Math.hypot(feet.x - origin.x - 8.5, feet.z - origin.z - 8) <= radius
const save = async ctx => !ctx.cancelled() && await ctx.saveMine() === true && !ctx.cancelled()

// How many water buckets to fill on a distant water trip: enough to repair a 2x2 infinite pool (>=2) and water
// several cells in one return, bounded by carried buckets and free main inventory slots.
function waterBucketTarget (ctx) {
  const inv = ctx.shared?.inventoryUncertain ? null : (typeof ctx.getInventory === 'function' ? ctx.getInventory() : ctx.runtime?.inventory?.())
  if (inv?.known !== true || inv.uncertain === true || !Array.isArray(inv.items)) return 2
  const main = inv.items.filter(row => Number.isInteger(row?.slot) && row.slot >= 0 && row.slot < 36 && row.count > 0)
  const bucketRows = main.filter(row => row.name === 'minecraft:bucket')
  const empty = bucketRows.reduce((sum, row) => sum + row.count, 0)
  const filled = main.filter(row => row.name === 'minecraft:water_bucket').reduce((sum, row) => sum + row.count, 0)
  let freeSlots = Math.max(0, 36 - new Set(main.map(row => row.slot)).size)
  // A slot holding 1 empty bucket converts in-place (0 extra slots); a stack of k > 1 needs k - 1 extra slots to
  // convert all k, or m extra slots to convert m < k.
  let fillable = 0
  for (const row of [...bucketRows].sort((a, b) => a.count - b.count)) {
    if (row.count <= 1) { fillable += row.count; continue }
    if (freeSlots >= row.count - 1) { fillable += row.count; freeSlots -= row.count - 1 }
    else { fillable += freeSlots; freeSlots = 0 }
  }
  return Math.max(1, Math.min(4, empty + filled, filled + fillable))
}

// When the base is unfinished and its nearby 2x2 infinite water pool is missing/broken, only fetch enough water
// buckets to rebuild the pool (<=2) before returning to recreate the pool first.
function poolWaterTarget (ctx, state) {
  const poolMod = require('./waterguard-water-pool')
  const need = poolMod.poolWaterNeeded(ctx.getBlock, poolMod.poolHolder(state)?.pool)
  return Math.max(1, Math.min(waterBucketTarget(ctx), Math.max(1, need)))
}

// Total cobblestone needed by all remaining unplaced stone-family steps, bounded by free main inventory slots so each
// mine/chest trip brings several stacks (up to 4 stacks = 256 usable above the 64 mining reserve) instead of 30-43
// cobblestone per round-trip (live 2026-12-04 05:49-06:03 JST: repeated 64/94 and 64/107 trips to a chest with 2112).
const BULK_COBBLE_MAX = 256
const BULK_COBBLE_KEEP_SLOTS = 6
function bulkCobblestoneFor (ctx, prepSteps, steps, current) {
  const inv = ctx.shared?.inventoryUncertain ? null : (typeof ctx.getInventory === 'function' ? ctx.getInventory() : ctx.runtime?.inventory?.())
  if (inv?.known !== true || inv.uncertain === true || !Array.isArray(inv.items)) return 0
  const main = inv.items.filter(row => Number.isInteger(row?.slot) && row.slot >= 0 && row.slot < 36 && row.count > 0)
  const freeSlots = Math.max(0, 36 - new Set(main.map(row => row.slot)).size)
  const usableSlots = Math.max(0, freeSlots - BULK_COBBLE_KEEP_SLOTS)
  const partialRoom = main.filter(row => row.name === 'minecraft:cobblestone').reduce((sum, row) => sum + Math.max(0, 64 - row.count), 0)
  const carryRoom = partialRoom + usableSlots * 64
  if (carryRoom <= 0) return 0
  let slabs = 0, stairs = 0, walls = 0, blocks = prepSteps.filter(s => s.kind === 'ground').length
  for (const s of steps) {
    if (current.has(s.id)) continue
    const item = s.nativeItem ?? ''
    if (item === 'minecraft:cobblestone' || item === 'minecraft:stone' || item === 'minecraft:stone_button') blocks += 1
    else if (item === 'minecraft:cobblestone_slab') slabs += 1
    else if (item === 'minecraft:stone_stairs') stairs += 1
    else if (item === 'minecraft:cobblestone_wall') walls += 1
    else if (item === 'minecraft:furnace') blocks += 8
  }
  const totalNeed = blocks + Math.ceil(slabs / 6) * 3 + Math.ceil(stairs / 4) * 6 + Math.ceil(walls / 6) * 6
  return Math.min(BULK_COBBLE_MAX, totalNeed, carryRoom)
}

function progressOf (ctx) {
  const early = ctx.memory.early ??= {}, old = ctx.shared.playerHouse
  if (!early.waterguard) early.waterguard = {
    version: 1, blueprint: model.ID, hash: model.HASH, origin: model.isWaterguardOrigin(old?.origin) ? copy(old.origin) : null,
    previousHouse: model.isWaterguardOrigin(old?.origin) ? null : copy(old), previousBase: model.isWaterguardOrigin(old?.origin) ? null : copy(ctx.shared.playerBase),
    operational: old?.operational === true && model.isWaterguardOrigin(old.origin), done: false, adopted: model.isWaterguardOrigin(old?.origin),
    verifiedPairs: [], failures: {}, wasAway: true, confirmedActions: 0
  }
  ctx.shared.playerWaterguard = early.waterguard
  return early.waterguard
}

function prepStep (step, origin, dirt = false) {
  const item = dirt ? 'dirt' : 'cobblestone', nativeItem = 'minecraft:' + item
  return { ...step, kind: 'place', item, nativeItem, intoFlow: !dirt, origin, local: { x: step.position.x - origin.x, y: step.position.y - origin.y, z: step.position.z - origin.z },
    dependencies: [], look: null, half: null, support: null,
    expectedCells: [{ id: step.id, position: step.position, item, nativeItem, shape: 'full_block', state: {}, component: 'site.ground' }] }
}

// Dirt from the same crater can restore the terrain below a dry floor.
// Keep a stack margin for escaping. Never replace a blueprint or water curb.
const spareDirt = ctx => (require('./waterguard-supply').supplyView(ctx)?.free('dirt') ?? 0) > 16

// A fresh world's base is first walked to the place the seed gives for the run (base-target.js): beside the stronghold
// and the nether fortress, on wooded ground. Only with no earlier house or chest, so a running world never moves.
const PLAN_ARRIVE_M = 64, PLAN_GAIN_M = 32, PLAN_TRIES = 6
async function toBasePlan (ctx, state) {
  if (state.previousHouse?.origin || state.previousBase || typeof ctx.travelTo !== 'function') return null
  if (state.basePlan === undefined) {
    let seed = null
    try { seed = ctx.runtime?.host?.()?.meta?.startGame?.seed ?? null } catch { seed = null }
    if (seed == null) return null
    const plan = require('./base-target').basePlan(seed, ctx.getFeet())
    state.basePlan = plan ? { ...plan, arrived: false, misses: 0 } : null
    if (plan) ctx.log?.(`プレイヤーモード: 拠点は地下要塞 (${plan.stronghold.x}, ${plan.stronghold.z}) とネザー要塞 (ネザー ${plan.fortress.x}, ${plan.fortress.z}) に近い ${plan.biome} の (${plan.x}, ${plan.z}) に置きます（移動の見積り ${plan.stayCost} → ${plan.cost}）`)
    if (!await save(ctx)) return waiting('拠点の目的地を保存します。', 'WATERGUARD_CHECKPOINT')
  }
  const plan = state.basePlan
  if (!plan || plan.arrived || plan.givenUp) return null
  const feet = ctx.getFeet(), left = Math.hypot(feet.x - plan.x, feet.z - plan.z)
  if (left <= PLAN_ARRIVE_M) {
    plan.arrived = true
    ctx.log?.(`プレイヤーモード: 拠点の目的地 (${plan.x}, ${plan.z}) に着きました。近くで平地を探します`)
    if (!await save(ctx)) return waiting('拠点の目的地への到着を保存します。', 'WATERGUARD_CHECKPOINT')
    return null
  }
  // A trip that brings the Bot no nearer, PLAN_TRIES times running, leaves the plan: the base is built where it stands
  // rather than never (user 2026-12-05: the Bot must never get stuck).
  plan.misses = plan.left != null && left > plan.left - PLAN_GAIN_M ? (plan.misses ?? 0) + 1 : 0
  plan.left = left
  if (plan.misses >= PLAN_TRIES) {
    plan.givenUp = true
    ctx.log?.(`プレイヤーモード: 拠点の目的地 (${plan.x}, ${plan.z}) へ近づけないため、残り ${Math.round(left)}m のこの近くに拠点を置きます`)
    if (!await save(ctx)) return waiting('拠点の目的地をあきらめたことを保存します。', 'WATERGUARD_CHECKPOINT')
    return null
  }
  if (!await save(ctx)) return waiting('拠点の目的地への移動を保存します。', 'WATERGUARD_CHECKPOINT')
  try {
    await ctx.travelTo({ destination: { x: plan.x, z: plan.z } }, { aborted: ctx.cancelled, until: () => { const f = ctx.getFeet(); return !!f && Math.hypot(f.x - plan.x, f.z - plan.z) <= PLAN_ARRIVE_M / 2 } })
  } catch (error) {
    if (ctx.cancelled()) return waiting('拠点の目的地への移動を中断しました。', 'WATERGUARD_INTERRUPTED')
    ctx.log?.(`プレイヤーモード: 拠点の目的地への移動に失敗しました (${error?.message ?? error})`)
  }
  return working(`拠点の目的地 (${plan.x}, ${plan.z}) へ移動しています（残り ${Math.round(left)}m）。`, 'WATERGUARD_BASE_TRIP')
}

async function chooseSite (ctx, state, findSite) {
  // Water near the plot first; with none, a dry plot: the floor, walls, roof and the first chests need no water, and the
  // buckets are filled where water is found when the wet layer comes (B3). In the hilly forest no plot had a source within
  // reach and the first base waited an hour and a half (live 2026-11-29 19:38-21:10 JST).
  const away = await toBasePlan(ctx, state)
  if (away) return away
  const starterOnly = require('./expedition-home').starterRoute(ctx.shared.expeditionStarterOnly, state)
  const findArgs = { avoid: site.protectedAreas(ctx, state), cancelled: ctx.cancelled, ...(starterOnly ? { starterOnly, requireWater: false } : {}) }
  const origin = await findSite(ctx.getBlock, ctx.getFeet(), findArgs) ?? (ctx.cancelled() || starterOnly ? null : await findSite(ctx.getBlock, ctx.getFeet(), { ...findArgs, requireWater: false }))
  if (ctx.cancelled()) return waiting('拠点候補の確認を中断しました。', 'WATERGUARD_INTERRUPTED')
  if (origin) {
    state.origin = origin; state.stage = 'B0'
    if (!await save(ctx)) return waiting('拠点の位置を保存してから施工します。', 'WATERGUARD_CHECKPOINT')
    ctx.log?.(`プレイヤーモード: 水守の倉庫を (${origin.x}, ${origin.y}, ${origin.z}) に段階建築します`)
    return working('地盤・周囲・屋上まで受信済みの拠点候補を保存しました。', 'WATERGUARD_SITE_SELECTED')
  }
  // Discover another received surface, never infer an unreceived plot is air.
  // The feet are read once: read for every cell and every comparison of the sort, they held the event loop 5-7 s a look
  // (live 2026-11-29 20:55-20:57 JST, 「処理の停止を検知」 in chooseSite → position).
  const here = ctx.getFeet()
  const cells = ctx.cells?.(), seen = new Set(state.search?.visited ?? [])
  const choices = (cells?.values ? [...cells.values()] : []).filter(p => !seen.has(`${Math.floor(p.x / 8)},${Math.floor(p.z / 8)}`) &&
    Math.hypot(p.x - here.x, p.z - here.z) >= 8 &&
    // A walk target needs room for the body only: under a forest canopy no cell had ten open above it, and the survey
    // stopped where it began (live 2026-11-29 19:38-19:55 JST, new forest start).
    Array.from({ length: 2 }, (_, n) => ctx.getBlock(p.x, p.y + n, p.z)).every(b => site.open(b) && !site.treePart(b)))
  choices.sort((a, b) => Math.hypot(b.x - here.x, b.z - here.z) - Math.hypot(a.x - here.x, a.z - here.z))
  const next = choices[0]
  if (next) {
    state.search ??= { visited: [] }
    state.search.visited = [...state.search.visited.slice(-31), `${Math.floor(next.x / 8)},${Math.floor(next.z / 8)}`]
    if (!await save(ctx)) return waiting('拠点候補の探索位置を保存します。', 'WATERGUARD_CHECKPOINT')
    await ctx.hands.walk({ x: next.x + 0.5, y: next.y, z: next.z + 0.5 })
    return working('既知の地面を歩いて、拠点を置ける平地を探しています。', 'WATERGUARD_SITE_SURVEY')
  }
  // Every nearby cell looked at: the look starts afresh from here, so the walk goes on outward instead of waiting.
  // The cells walked to are all within the received terrain: with none of them flat enough the look moves on, one
  // long walk at a time in a widening ring around where it began, to terrain not yet received (live 2026-11-29
  // 19:38-20:43 JST, an hour in one hilly forest with no 17×17 plot).
  if (typeof ctx.travelTo === 'function' && !ctx.operations?.quarry?.travelStatus?.()?.busy) {
    const feet = ctx.getFeet()
    state.search ??= { visited: [] }
    state.search.from ??= { x: Math.floor(feet.x), z: Math.floor(feet.z) }
    const ring = state.search.ring = (state.search.ring ?? -1) + 1
    const angle = ring * Math.PI / 3, radius = 64 + 48 * Math.floor(ring / 6)
    const destination = { x: Math.round(state.search.from.x + Math.cos(angle) * radius), z: Math.round(state.search.from.z + Math.sin(angle) * radius) }
    state.search.visited = []
    if (!await save(ctx)) return waiting('拠点候補の探索位置を保存します。', 'WATERGUARD_CHECKPOINT')
    ctx.log?.(`プレイヤーモード: 近くに17×17の平地がないため、(${destination.x}, ${destination.z}) まで探しに行きます`)
    await ctx.travelTo({ destination }, { aborted: ctx.cancelled })
    return working('別の場所へ移って、拠点を置ける平地を探しています。', 'WATERGUARD_SITE_SURVEY')
  }
  if (state.search?.visited?.length) { state.search.visited = []; return working('探した範囲を広げて、拠点を置ける平地を探します。', 'WATERGUARD_SITE_SURVEY') }
  return waiting('17×17の拠点と外周を置ける、受信済みの空いた地盤を確認します。', 'WATERGUARD_SITE_UNAVAILABLE')
}

// Whether the way back to the plot is a walk and not a trip: inside the distance at which the long trip (travel/
// long-travel.js `arriveM`, 20 m, with what it may stop short by) answers "arrived" without moving.
// Far under or over the plot the way is the trip to the plot's height (long travel arrives within 10 of a destination's
// height): from the sea 55 blocks under a hill base the walk would climb 6 a call (live 2026-12-25 JST, base at y 117).
const TRIP_ARRIVES_M = 24, RETURN_CLIMB = 24
const returnOnFoot = (feet, point) => !!feet && Math.hypot(feet.x - point.x, feet.z - point.z) <= TRIP_ARRIVES_M && !(Math.abs(feet.y - point.y) > RETURN_CLIMB)
async function walkToSite (ctx, point) {
  const target = { x: Math.floor(point.x) + 0.5, y: point.y, z: Math.floor(point.z) + 0.5 }, before = ctx.getFeet()
  const moved = () => { const at = ctx.getFeet(); return !!at && !!before && Math.hypot(at.x - before.x, at.y - before.y, at.z - before.z) >= 2 }
  try { if (await ctx.hands.approach?.(target, 3) && !ctx.cancelled()) return true } catch { /* The way that digs and stacks is next. */ }
  if (ctx.cancelled()) return false
  if (moved()) return true
  let out = null
  try {
    const walk = require('../player-build-walk').createBuildWalk({ hands: ctx.hands, getHouse: require('./waterguard-walk-house').walkHouse(ctx, ctx.memory?.early?.waterguard?.origin ?? ctx.shared?.waterguard?.origin), log: ctx.log })
    const cell = { x: Math.floor(target.x), y: Math.floor(target.y + 0.001), z: Math.floor(target.z) }
    // Any place to stand within three of the point and two of its height is the plot's level.
    const limits = { rise: 8, pad: 8, maxNodes: 24000, maxMs: 3000, greed: 4 }
    out = await walk(target, { done: at => Math.hypot(at.x - cell.x, at.z - cell.z) <= 3 && Math.abs(at.y - cell.y) <= 2, aborted: ctx.cancelled, limits })
    // From a height the ground far below is not received (only the layers round the Bot are sent): no way can be planned
    // to it, and on the peak at y 115 the search ended with NO_BUILD_ROUTE over 27,787 cells, the layers under y 96 unread
    // (live 2026-11-30 04:24 JST). A part of the way then: six blocks nearer the plot's level, from where more is received.
    if (!out?.ok && !ctx.cancelled() && before && Math.abs(before.y - cell.y) > 8) {
      const gap = Math.abs(Math.floor(before.y) - cell.y)
      out = await walk(target, { done: at => Math.abs(at.y - cell.y) <= gap - 6, aborted: ctx.cancelled, limits })
    }
  } catch { out = null }
  return !ctx.cancelled() && (out?.ok === true || moved())
}

// Move toward the plot's level/perimeter so unreceived plot cells are streamed in.
// Calling approach.go(mid) alone failed when mid itself was unreceived or behind the
// closed iron doors, or when the Bot stood on lower ground west of the plot (live
// 2026-12-04 04:51 JST, feet (15317, 71, 11495), origin y 78: WATERGUARD_SITE_LOOK
// repeated with no movement until STANDSTILL).
async function moveToObserveSite (ctx, state, mid) {
  const before = ctx.getFeet()
  if (!before || ctx.cancelled()) return false
  const moved = () => {
    const now = ctx.getFeet()
    return !!now && Math.hypot(now.x - before.x, now.y - before.y, now.z - before.z) >= 2
  }
  const { standable } = require('./waterguard-placement-plan')
  const stand = [mid, { ...mid, y: mid.y + 1 }, { ...mid, y: mid.y - 1 }].find(p => standable(ctx.getBlock, p))
  const directStand = !!stand && (!waterguardRoom(state.origin, stand) || waterguardInside(state.origin, before))
  if (directStand) {
    const reached = await require('./waterguard-approach').createWaterguardApproach(ctx, state.origin).go(stand)
    if (ctx.cancelled()) return false
    if (reached || moved()) return true
  }
  const point = accessLayout(require('./waterguard-home-access').routingOrigin(ctx, state.origin)).approach
  if (!returnOnFoot(ctx.getFeet(), point) && typeof ctx.travelTo === 'function') {
    await ctx.travelTo({ destination: { x: point.x, z: point.z } }, { aborted: ctx.cancelled })
    if (ctx.cancelled()) return false
    if (moved()) return true
  }
  const bounds = site.siteBounds(state.origin)
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v))
  const edge = { x: clamp(Math.floor(before.x), bounds.minX, bounds.maxX) + 0.5, y: state.origin.y, z: clamp(Math.floor(before.z), bounds.minZ, bounds.maxZ) + 0.5 }
  const targets = [edge, point].sort((a, b) => Math.hypot(a.x - before.x, a.z - before.z) - Math.hypot(b.x - before.x, b.z - before.z))
  for (const target of targets) {
    if (await walkToSite(ctx, target) || moved()) return !ctx.cancelled()
    if (ctx.cancelled()) return false
  }
  if (stand && !directStand) {
    const reached = await require('./waterguard-approach').createWaterguardApproach(ctx, state.origin).go(stand)
    if (ctx.cancelled()) return false
    if (reached || moved()) return true
  }
  return false
}

// The tree part nearest the Bot in the room a builder needs over a step's cells: the cells themselves and those beside
// them, up to two above the highest. Null when none is received there.
function canopyOver (step, getBlock, feet = null) {
  const cells = step?.cells?.length ? step.cells : step?.position ? [step.position] : []
  let best = null
  for (const cell of cells) for (const [dx, dz] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]) for (let dy = 0; dy <= 2; dy++) {
    const at = { x: cell.x + dx, y: cell.y + dy, z: cell.z + dz }
    if (!site.treePart(getBlock(at.x, at.y, at.z))) continue
    const far = feet ? Math.hypot(at.x + 0.5 - feet.x, at.y - feet.y, at.z + 0.5 - feet.z) : 0
    if (!best || far < best.far) best = { ...at, far }
  }
  return best ? { x: best.x, y: best.y, z: best.z } : null
}

// The tree part nearest the Bot in the two cells over the roof already built (steps at or above `minY` that stand). Leaves
// at +5 and +6 out of reach from the ground hung over the roof's west half: the last corner slab's stands were on the
// roof behind them and every dig-and-build way to them ended at its limit, while nothing hung right over that slab (the
// dress rehearsal, after 241 placements, 「BUILD_ROUTE_SEARCH_LIMIT 24000」). From the roof they are in reach.
function canopyOverRoof (steps, getBlock, feet, minY) {
  let best = null
  for (const step of steps ?? []) {
    if (!(step?.position?.y >= minY) || !model.standing(step, getBlock)) continue
    for (let dy = 1; dy <= 2; dy++) {
      const at = { x: step.position.x, y: step.position.y + dy, z: step.position.z }
      if (!site.treePart(getBlock(at.x, at.y, at.z))) continue
      const far = feet ? Math.hypot(at.x + 0.5 - feet.x, at.y - feet.y, at.z + 0.5 - feet.z) : 0
      if (!best || far < best.far) best = { ...at, far }
    }
  }
  return best ? { x: best.x, y: best.y, z: best.z } : null
}

// `out.unreached` says the check never began: the Bot could not get inside to open the chests.
async function verifyPairs (ctx, state, limit, origin = state.origin, out = {}) {
  // Already confirmed and still standing: skip descending from the roof just to re-check 0 chests
  // (live 2026-12-04 19:05-19:20 JST: 113x WATERGUARD_VERIFY_STORAGE while all 30 pairs were verified).
  const already = await verifyHouseChests({ origin, getBlock: ctx.getBlock, getFeet: ctx.getFeet, hands: ctx.hands, ports: ctx.house,
    aborted: ctx.cancelled, confirmed: state.verifiedPairs, maxPairs: limit, maxInspections: 0 })
  if (already.length >= limit && !ctx.cancelled()) return true
  if (!await reachWaterguard(ctx, { ...state, origin })) { out.unreached = !ctx.cancelled(); return false }
  const pairs = await verifyHouseChests({ origin, getBlock: ctx.getBlock, getFeet: ctx.getFeet, hands: ctx.hands, ports: ctx.house,
    aborted: ctx.cancelled, confirmed: state.verifiedPairs, maxPairs: limit, maxInspections: 1,
    // Why a pair did not prove, once per distinct reason (house-large-chests.js report).
    report: why => { const { position, ...same } = why, sig = JSON.stringify(same); if (ctx.shared && ctx.shared.waterguardVerifySaid !== sig) { ctx.shared.waterguardVerifySaid = sig; ctx.log?.(`水守の倉庫: ラージチェスト確認できず ${sig.slice(0, 400)}`) } state.lastVerifyFailure = why },
    complete: async at => { state.verifiedPairs = [...state.verifiedPairs.filter(p => p.x !== at.x || p.y !== at.y || p.z !== at.z), { ...at }]; return save(ctx) } })
  state.verifiedPairs = pairs
  return pairs.length >= limit && !ctx.cancelled()
}

async function runWaterguard (ctx, options = {}) {
  if (ctx.shared.waterguardAutoBuild !== true || ctx.runtime.raw().dimension !== 'overworld' || ctx.cancelled()) return null
  const opening = ctx.memory.early?.waterguard?.starter?.upgrade
  if (options.urgentLeakOnly) {
    if (opening?.started && !opening.completed) return null
    if (!ctx.memory.early?.waterguard?.origin || !near(ctx.getFeet(), ctx.memory.early.waterguard.origin)) return null
  } else if (opening?.started && !opening.completed) options = { ...options, capacityOnly: false }
  else if (!ctx.memory.early?.waterguard?.migration?.started && ctx.shared.playerReturn?.state === 'held' && ctx.shared.playerReturn.hold?.code === 'WATERGUARD_STORAGE_GROWTH') options = { ...options, capacityOnly: true }
  const migration = ctx.memory.early?.waterguard?.migration
  if (options.capacityOnly && migration?.started && !migration.pending && !migration.pendingDeposit && !migration.inTransit) return null
  if (options.capacityOnly && (!ctx.memory.early?.waterguard?.operational || !near(ctx.getFeet(), ctx.memory.early.waterguard.origin))) return null
  const state = progressOf(ctx)
  if (state.version !== 1 || state.blueprint !== model.ID || !model.isCompatibleHash(state.hash)) return waiting('保存した設計と現在の設計を照合します。建物を消さずに保持しています。', 'WATERGUARD_BLUEPRINT_CHANGED')
  const oldUsable = state.previousHouse?.origin && (state.previousHouse.done || state.previousHouse.built || state.previousHouse.spawn)
  const initialized = lifecycle.initialize(state, oldUsable)
  if (initialized.error) return initialized.error
  if (initialized.changed || state.hash !== model.HASH) {
    state.hash = model.HASH
    if (!await save(ctx)) return waiting('仮拠点の施工段階を保存しています。', 'WATERGUARD_CHECKPOINT')
  }
  const upgradeActive = state.starter?.upgrade?.started && !state.starter.upgrade.completed
  const { starterRoute, starterHome } = require('./expedition-home')
  const starterOnly = starterRoute(ctx.shared.expeditionStarterOnly, state)
  if (starterOnly && starterHome(state) && !state.pending && !state.pendingUnit) {
    // Keep the dry house intact during ordinary visits. Repair received
    // damage at home, never turn a distant unknown into a repair order.
    if (!state.origin || !near(ctx.getFeet(), state.origin) || options.urgentLeakOnly) return null
    const dry = require('./waterguard-starter-blueprint').plan(state.origin)
    const missing = dry.steps.filter(s => !model.standing(s, ctx.getBlock))
    if (!missing.some(s => s.cells.every(p => ctx.getBlock(p.x, p.y, p.z)?.known === true))) return null
    // A blast can leave a single outside light missing. On an equipment
    // trip use spare torches already carried, without chasing an old wood
    // order for charcoal or interrupting an open excavation.
    const mine = ctx.memory.early?.mine?.branch, ask = state.materialRequest
    if (mine?.request && !mine.request.delivered && missing.every(s => s.item === 'torch')) {
      const inv = typeof ctx.getInventory === 'function' ? ctx.getInventory() : ctx.runtime.inventory?.()
      if (mine.segmentTask || mine.vein || mine.pendingAction || insideMine(ctx, mine) || ctx.shared.inventoryUncertain ||
          (require('../mining/mine-observed').held(inv, 'torch') ?? 0) < 8 + missing.length) return null
      if (ask?.active && !ask.upgrade && !ask.storage && ['log', 'planks', 'stick', 'charcoal', 'torch'].includes(ask.name) &&
          missing.every(s => s.cells.every(p => ctx.getBlock(p.x, p.y, p.z)?.known === true))) delete state.materialRequest
    }
  }
  const starterCapacity = options.capacityOnly && state.starter?.ready && !state.starter.upgrade.completed
  if (upgradeActive || starterCapacity) options = { ...options, capacityOnly: false }
  const branch = ctx.memory.early?.mine?.branch, inMine = insideMine(ctx, branch)
  if (state.deferredUntilReturn) {
    const inv = ctx.shared?.inventoryUncertain ? null : (typeof ctx.getInventory === 'function' ? ctx.getInventory() : ctx.runtime?.inventory?.())
    const worn = ctx.runtime?.armor?.()
    const allPreNetherWorkDone = inv?.known === true ? require('../dragon-diamond').diamondNeed(inv, worn).done && ctx.memory.early?.reserveReady === true : false
    require('./waterguard-defer').syncWaterguardDefer(state, { inMine, nearHome: !!(state.origin && near(ctx.getFeet(), state.origin)), allPreNetherWorkDone })
  }
  if (!inMine && state.origin && near(ctx.getFeet(), state.origin)) lifecycle.repairRequest(state, ctx.getBlock)
  if ((options.capacityOnly || options.urgentLeakOnly) && (inMine || branch?.segmentTask || branch?.vein || branch?.pendingAction)) return null
  const moving = !!(state.migration?.pending || state.migration?.pendingDeposit || state.migration?.inTransit || state.migration?.started && !state.migration.done)
  if (options.urgentLeakOnly && (moving || upgradeActive || state.starter && !state.starter.ready)) return null
  const next = objectiveNow(ctx)
  const bootstrap = !state.adopted && !oldUsable
  let force = bootstrap || state.starter && !state.starter.ready || upgradeActive || starterCapacity || next.id === 'base' || next.id === 'base_finish' || state.migration?.started && !state.done || state.storage?.urgent === true || ctx.shared.playerHouse?.repair?.state === 'running'
  const now = ctx.now ?? Date.now, started = now()
  // Diagnostic (2026-11-29 22:15 JST): the build stood still for 15 minutes with no reason given. Once a minute, what
  // decides whether it may go on.
  if (ctx.shared && Math.floor(now() / 60000) !== ctx.shared.waterguardSaidMinute) {
    ctx.shared.waterguardSaidMinute = Math.floor(now() / 60000)
    ctx.log?.(`水守の倉庫: 判定 ${JSON.stringify({ force, bootstrap, oldUsable: !!oldUsable, inMine, moving, starter: state.starter ? { ready: state.starter.ready } : null, request: state.materialRequest ?? null, branchRequest: branch?.request?.resource ?? null, segment: !!branch?.segmentTask, capacity: !!(branch?.capacityDestination || branch?.homeCapacityPending), visit: state.visit ?? null, next: next.id }).slice(0, 600)}`)
  }
  const material = options.ensureMaterial ?? require('./waterguard-supply').ensureWaterguardMaterial
  const execute = options.execute ?? require('./waterguard-place').executeWaterguardStep
  const result = async (value, placed = 0) => {
    schedule.chargeVisit(state, { elapsed: now() - started, placed })
    await save(ctx)
    return value
  }

  // Once this builder requested a bounded supply batch, the exact request is
  // resumed (including its mine work). It never substitutes a new diamond
  // target just because construction is waiting for another ingredient.
  if (!options.urgentLeakOnly && !moving && state.materialRequest && (bootstrap || state.materialRequest.active) && (!options.capacityOnly || state.materialRequest.storage === true)) {
    // A request the open build cannot wait on is dropped, not waited on: nothing below this line serves a request while
    // the build is open, so a saved one held every look from then on. One watering that did not reach its water set
    // 「water_bucket 1」 (below), and the build stood on this line with two buckets in the bag (live 2026-12-02 04:56 JST).
    if (upgradeActive && require('./waterguard-open-request').droppable(state.materialRequest)) {
      ctx.log?.(`水守の倉庫: 拡張中は ${state.materialRequest.name} の依頼を待たず、手持ちで施工を続けます。`)
      delete state.materialRequest
      return result(working('拡張中に残っていた水の依頼を取り下げ、手持ちで施工を続けます。', 'WATERGUARD_MATERIAL'))
    }
    if (upgradeActive) return result(waiting('拡張中の外壁を閉じる材料を再確認しています。未完の開口を残して採掘へ出ません。', 'WATERGUARD_UPGRADE_MATERIAL_UNCONFIRMED'))
    const ask = state.materialRequest
    if (starterOnly && ask.name === 'cobblestone' && !inMine && !branch?.request && require('./starter-sleep').bedStock(ctx, state)) {
      delete state.materialRequest
      return result(working('同色の羊毛と支持台の材料がそろったため、壁用の採石より先にベッドを設置します。', 'WATERGUARD_BED_FIRST'))
    }
    if (starterOnly && state.stage === 'B0' && ask.name === 'cobblestone' && !ask.stoneRequired && spareDirt(ctx)) {
      delete state.materialRequest
      return result(working('手持ちの土で遠征拠点の地盤を補修します。', 'WATERGUARD_MATERIAL'))
    }
    // The base has one bed: a request saved before the amount was mended (wool 48, live 2026-11-30 04:34 JST) is cut to it.
    if (ask.name === 'wool' && ask.target > 3) ask.target = 3
    if (ask.name === 'water_bucket') {
      const poolMod = require('./waterguard-water-pool')
      const needPool = !state.done && poolMod.poolWanted(ctx, state)
      ask.target = needPool ? poolWaterTarget(ctx, state) : waterBucketTarget(ctx)
      const invNow = ctx.shared?.inventoryUncertain ? null : (typeof ctx.getInventory === 'function' ? ctx.getInventory() : ctx.runtime?.inventory?.())
      const heldWater = invNow?.known === true && invNow.uncertain !== true && Array.isArray(invNow.items)
        ? invNow.items.filter(row => row.name === 'minecraft:water_bucket' && row.count > 0).reduce((sum, row) => sum + row.count, 0) : 0
      if (needPool && heldWater >= ask.target) {
        delete state.failures?.['upgrade:pool']
        delete state.materialRequest
        return result(working('拠点横の無限水源を作り直す分の水バケツが揃ったため、遠くへ汲みに行かず先に無限水源を作り直します。', 'WATERGUARD_POOL'))
      }
    }
    const active = branch?.request
    const inventory = typeof ctx.getInventory === 'function' ? ctx.getInventory() : ctx.runtime.inventory()
    const activeHeld = (inventory?.items ?? []).filter(row => row.name === `minecraft:${active?.resource}`).reduce((sum, row) => sum + row.count, 0)
    const unfinished = inMine || branch?.segmentTask || branch?.vein || branch?.pendingAction
    const activeWork = unfinished || activeHeld < active?.targetHeld && !['iron_ingot', 'stone', 'water_bucket', 'bucket'].includes(ask.name)
    if (active && active.delivered !== true && activeWork && active.resource !== ask.name) return null
    ctx.waterguardGather = state.starter ? state.starter.ready === true : !!(state.adopted || oldUsable)
    // A request that has brought nothing for STALE_REQUEST_MS is given up and the material planned again from what is
    // carried now: the plan that asked may no longer hold (a request for 16 logs, saved before the build could use the
    // wood it carried, was resumed on every look for an hour and would have been after the mend, too: live 2026-12-01
    // 01:46-03:05 JST). Whoever still needs it asks again on the next look.
    {
      const clock = (ctx.now ?? Date.now)(), heldNow = require('./waterguard-supply').supplyView(ctx)?.have(ask.name) ?? null
      if (heldNow !== null && ask.held !== heldNow) { ask.held = heldNow; ask.heldAt = clock }
      // The batch is a carrying target. The next placement or craft will
      // check its own minimum again. Do not travel for the last block.
      else if (starterOnly && !state.starter.ready && ask.name === 'cobblestone' && heldNow >= Math.max(8, ask.target / 2) &&
        heldNow < ask.target && (ask.localExhaustedAtCount === heldNow || clock - ask.heldAt >= 25000) && !ctx.cancelled()) {
        require('./waterguard-carry').rememberRequest(ctx, state, { ...ask, target: heldNow })
        delete state.materialRequest
        return result(working(`手持ちの丸石${heldNow}個で施工を進めます。`, 'WATERGUARD_PARTIAL_BATCH'))
      }
      else if (heldNow !== null && clock - Number(ask.heldAt ?? clock) >= STALE_REQUEST_MS && !ctx.cancelled()) {
        ctx.log?.(`水守の倉庫: ${ask.name} の依頼（${heldNow}/${ask.target}）は ${Math.round(STALE_REQUEST_MS / 60000)} 分増えていないため取り下げ、手持ちから材料を計画し直します。`)
        delete state.materialRequest
        return result(working('増えない材料の依頼を取り下げ、手持ちから材料を計画し直します。', 'WATERGUARD_MATERIAL'))
      }
    }
    const got = await ctx.supplies.acquire(ask.name, ask.target)
    // A request the gathering has no way to fill (a saved 「trapdoor」, live 2026-11-30 14:34-14:40 JST: kept across a
    // restart and asked again on every look) is dropped; the next look plans the material again from the inventory.
    if (got?.noSource === true && !ctx.cancelled()) {
      ctx.log?.(`水守の倉庫: ${ask.name} は集める手段がないため、この依頼を取り下げて材料を計画し直します。`)
      delete state.materialRequest
      return result(working('集められない材料の依頼を取り下げ、材料を計画し直します。', 'WATERGUARD_MATERIAL'))
    }
    if (got?.done && !ctx.cancelled()) {
      if (ask.name === 'water_bucket') delete state.failures?.['upgrade:pool']
      require('./waterguard-carry').rememberRequest(ctx, state, ask)
      delete state.materialRequest
    }
    return result({ ...working(got?.reason ?? '次の施工区画の材料を採掘しています。', 'WATERGUARD_MATERIAL'), ...(got?.result ? { result: got.result } : {}) })
  }
  // An opened vein/unfinished corridor is closed by its mining owner first.
  // Building never spends a travel leg just to return from an active mine.
  if (mineHolds({ inMine, branch, objective: next.id }) || !options.capacityOnly && !starterCapacity && !upgradeActive && !moving && (branch?.capacityDestination || branch?.homeCapacityPending)) {
    if (upgradeActive) return result(waiting('開口中の拡張と採掘の保存状態を照合しています。', 'WATERGUARD_UPGRADE_OWNERSHIP_UNCONFIRMED'))
    state.wasAway = true
    return null
  }
  if (!state.origin) {
    if (!force && state.previousHouse?.origin && !near(ctx.getFeet(), state.previousHouse.origin, 48)) return null
    return result(await chooseSite(ctx, state, options.findSite ?? site.findWaterguardSite))
  }
  const phase = lifecycle.stages(state, ctx.getBlock), prepared = phase.prepared, log = journal(ctx, state, phase.journalPlan ?? prepared)
  if (state.pending) {
    const id = state.pending.stepId
    if (!await log.reconcile()) return waiting('前の施工・給水・撤去の受信結果を照合しています。', 'WATERGUARD_ACTION_UNCONFIRMED')
    // A timed-out action that stayed unachieved after revalidation must advance its failure count so readyWork rotates
    // to other ready steps (e.g. rooftop deck placements) instead of retrying the same unanswered wall forever
    // (live 2026-12-04 03:37-04:26 JST, count 1111/602).
    if (state.lastReceipt?.revalidated && state.lastReceipt.completed === false) {
      state.failures ??= {}
      state.failures[id] = { tries: Math.min(3, (state.failures[id]?.tries ?? 0) + 1), code: 'WATERGUARD_ACTION_UNCONFIRMED', at: now() }
      if (Object.keys(state.failures).length > 64) delete state.failures[Object.keys(state.failures)[0]]
    } else if (state.lastReceipt?.reconciled || state.lastReceipt?.completed) {
      delete state.failures?.[id]
    }
    lifecycle.rememberReceipt(state, phase, id, ctx.getBlock)
  }
  lifecycle.rememberReceipt(state, phase, state.lastReceipt?.stepId, ctx.getBlock)
  if (moving) {
    // Finish this exact stack even on the old-home side of the route. Walking
    // back to the new origin before reconciling would alternate forever.
    return result(await migrateWaterguard(ctx, state))
  }
  if (starterOnly && phase.expanding) return null
  const surveying = options.urgentLeakOnly || starterOnly ? null : await lifecycle.surveyWater(ctx, state)
  if (surveying) return result(surveying)
  const atHome = near(ctx.getFeet(), state.origin)
  const repairCore = phase.repair || !phase.starter && state.operational && schedule.coreSteps(prepared).some(step => step.cells.every(p => ctx.getBlock(p.x, p.y, p.z)?.known === true) && !model.standing(step, ctx.getBlock))
  force ||= repairCore && !options.capacityOnly
  const verified = pair => state.verifiedPairs.some(p => p.x === pair[0].position.x && p.y === pair[0].position.y && p.z === pair[0].position.z)
  const partialPair = prepared.chestPairs.find(pair => !verified(pair) && pair.some(step => model.standing(step, ctx.getBlock)))
  const closingUnit = phase.upgrading || !!partialPair || !!state.pendingUnit || !!(state.migration?.pending || state.migration?.pendingDeposit || state.migration?.inTransit)
  if (!schedule.visitAllowed(state, { near: atHome, inMine, force: force || closingUnit || options.capacityOnly || options.urgentLeakOnly, now: now() })) {
    if (!(force || closingUnit) || atHome) return null
    const point = accessLayout(require('./waterguard-home-access').routingOrigin(ctx, state.origin)).approach
    // The long trip counts 20 m on the map as arrived; `near` also asks for the plot's height. From the hilltop 36 above
    // the plot and 19 m beside it the trip arrived at once, the build said "not there" and asked for the trip again,
    // twice a second (live 2026-11-29 22:53 JST and 2026-11-30 04:18 JST, 598 trips to (15339, 11515)). Within the
    // trip's arrival distance the way is down or up, not along: the walk, then the way that digs and stacks.
    if (returnOnFoot(ctx.getFeet(), point)) {
      const went = await walkToSite(ctx, point)
      return result(went ? working('施工場所の高さへ移っています。', 'WATERGUARD_RETURN') : waiting('施工場所の高さへ下りる（上がる）道を確認しています。', 'WATERGUARD_RETURN_UNREACHED'))
    }
    const gap = () => Math.abs(ctx.getFeet().y - point.y), before = gap(), far = before > RETURN_CLIMB
    try { await ctx.travelTo({ destination: { x: point.x, ...(far ? { y: point.y } : {}), z: point.z } },
      { aborted: ctx.cancelled, until: () => require('./waterguard-home-access').localApproach(ctx, point) }) } catch (error) {
      if (!far || ctx.cancelled()) throw error
    }
    // The trip up or down that did not bring the Bot 4 nearer the plot's height: the walk that digs and stacks, a part
    // of the way at a time, as from the hilltop.
    if (far && !ctx.cancelled() && gap() > before - 4) {
      const went = await walkToSite(ctx, point)
      return result(went ? working('施工場所の高さへ移っています。', 'WATERGUARD_RETURN') : waiting('施工場所の高さへ下りる（上がる）道を確認しています。', 'WATERGUARD_RETURN_UNREACHED'))
    }
    return result(working('施工の続きへ戻っています。', 'WATERGUARD_RETURN'))
  }
  if (state.verificationScope !== liveScope(ctx)) {
    // A pair of chests that was proved stays joined while both halves stand: a new connection or a restart of the Bot
    // does not unjoin them. Forgetting every pair here sent the Bot back into the closed starter to open them again
    // after each restart, and that took eighteen minutes of 「隣の箱を置く前に…確認しています」 (live 2026-11-30
    // 06:03-06:21 JST, after the restart at 06:01; again after 06:30). Only pairs with a half missing are forgotten.
    const pairs = prepared.chestPairs
    state.verificationScope = liveScope(ctx); state.roofVerified = false; state.roofUpVerified = false
    state.verifiedPairs = (state.verifiedPairs ?? []).filter(at => pairs.some(pair => pair[0].position.x === at.x && pair[0].position.y === at.y && pair[0].position.z === at.z && pair.every(step => model.standing(step, ctx.getBlock))))
  }
  const firstUnverified = prepared.chestPairs.findIndex(pair => !verified(pair))
  const pairToVerify = prepared.chestPairs[firstUnverified]
  if (!options.urgentLeakOnly && !repairCore && (!phase.upgrading || lifecycle.coreClosed(phase, ctx.getBlock)) && pairToVerify?.every(step => model.standing(step, ctx.getBlock))) {
    const check = {}, proved = await verifyPairs(ctx, state, firstUnverified + 1, phase.upgrading ? phase.full.origin : state.origin, check)
    if (proved) delete state.pendingUnit
    if (proved || !check.unreached) return result(working('隣の箱を置く前に、ラージチェストの相方と54枠を確認しています。', 'WATERGUARD_VERIFY_STORAGE'))
    // The way in can itself be work still to build, and then the check waited on the build: the starter's first two
    // chests stood before the floor of its doorway (their material was in hand, the slabs' was not), both door stands were
    // air, and the check held the build for 40 minutes without opening a chest (live 2026-12-24 13:09-13:50 JST,
    // (231..233,117,129) air, 「隣の箱を置く前に…」 ×76). With no way in, the build goes on; the next pair still waits
    // for this one (`firstUnverified` in the candidates' accept below).
    if (ctx.shared && ctx.shared.waterguardVerifyDeferredSaid !== firstUnverified) { ctx.shared.waterguardVerifyDeferredSaid = firstUnverified; ctx.log?.('水守の倉庫: 中へ入れないため、ラージチェストの確認を後にして施工を続けます') }
  }
  const prep = options.urgentLeakOnly ? { blocked: false, steps: [] } : site.preparationSteps(state.origin, ctx.getBlock, { starterOnly })
  if (prep.blocked) {
    // Unreceived plot cells come only by standing near them: from a pit ten below the plot the cells two chunks off and
    // above were never sent, and the wait had no end (live 2026-11-30 01:20-01:22 JST, (15324,82,11520) unknown). Go to
    // the middle of the plot (out of the pit by the build walk when needed) and look again.
    if (prep.code === 'WATERGUARD_SITE_UNKNOWN') {
      const mid = { x: state.origin.x + 8.5, y: state.origin.y, z: state.origin.z + 8.5 }, at = ctx.getFeet()
      if (at && (at.y < state.origin.y - 2 || Math.hypot(at.x - mid.x, at.z - mid.z) > 24)) {
        const went = await moveToObserveSite(ctx, state, mid)
        return result(went
          ? working('拠点の中央へ移って、まだ届いていない地盤を受信します。', 'WATERGUARD_SITE_LOOK')
          : waiting('拠点の中央へ移る道を確認しています。まだ届いていない地盤を受信できません。', 'WATERGUARD_SITE_LOOK_UNREACHED'))
      }
    }
    if (require('./site-block-rest').siteBlockRest(state, prep, Date.now(), ctx.log)) return null
    return result(waiting('拠点の地盤を確認しています。未受信・既存ブロックには施工しません。', prep.code))
  }
  // A curb (waterguard-site.js) whose stand was not reached three times holds only the watering of its own wall for ten
  // minutes, not the whole build: three curbs at y 81 held it on B0 with no placement (live 2026-12-02 22:33-22:43 JST,
  // ground:15324,81,11505 / 15335,81,11522 / 15341,81,11522 WATERGUARD_PLACEMENT_UNREACHED x3).
  const cellKey = p => `${p.x},${p.y},${p.z}`
  const heldCurbs = new Set(prep.steps.filter(s => s.curb && (state.failures[s.id]?.tries ?? 0) >= 3 && Date.now() - (state.failures[s.id]?.at ?? 0) < CURB_RETRY_MS).map(s => cellKey(s.position)))
  if (heldCurbs.size) prep.steps = prep.steps.filter(s => !(s.curb && heldCurbs.has(cellKey(s.position))))
  // On a finished, working base any ground cell missed three times waits its ten minutes too: four cells east of the
  // outer door, none with a stand, were tried in turn every two seconds for five minutes while the iron pickaxe and the
  // nether waited (live 2026-12-08 15:18-15:23 JST, ground:15342,77,11511-11513 and 15341,76,11514, 125 times). Before
  // the base works the levelling still comes first (a wall over an open cell seals a pocket in).
  prep.steps = restGroundMisses(prep.steps, state, Date.now())
  const heldWalls = new Set(heldCurbs.size ? prepared.waterlogging.filter(s => model.spillCells(s, ctx.getBlock, prepared).some(cell => heldCurbs.has(cellKey(cell.position)))).map(s => s.id) : [])
  if (options.capacityOnly && prep.steps.length) return null
  const sight = schedule.observed(ctx.getBlock, prepared)
  if (!sight.unknown) {
    state.observed = { placements: prepared.placements.filter(s => sight.current.has(s.id)).length, waterlogged: prepared.waterlogging.filter(s => sight.current.has(s.id)).length,
      configured: prepared.toggles.filter(s => sight.current.has(s.id)).length, total: prepared.steps.length }
    if (state.done && sight.missing.length) { state.done = false; if (ctx.shared.playerHouse?.origin?.blueprint === model.ID) ctx.shared.playerHouse.done = false }
  }
  // The finished base keeps none of the Bot's temporary blocks (waterguard-scaffold-sweep.js, recorded where they were
  // placed by scaffold-ledger.js): taken down whenever the Bot is at home, one block a step, through the levelling's cut.
  if (state.done && !options.urgentLeakOnly && (near(ctx.getFeet(), state.origin) || state.plugPending)) {
    const out = await require('./waterguard-scaffold-sweep').sweepOnce(ctx, state, async (c, step, opts) => { const done = await execute(c, step, opts); await log.afterAction(done); return done }, { origin: state.origin, beforeAction: log.beforeAction })
    if (out) return result(out.done ? working(out.reason, out.code) : waiting(out.reason, out.code), out.done ? 0 : undefined)
  }
  if (state.done) return null
  if (!options.urgentLeakOnly && state.operational && !state.adopted && !oldUsable && !phase.initial) {
    return result(await adoptWaterguard(ctx, state) ? working('新拠点の生活設備と復帰地点を保存しました。', 'WATERGUARD_OPERATIONAL') : waiting('新拠点のベッドと保存状態を確認しています。', 'WATERGUARD_ADOPT'))
  }
  const storage = options.urgentLeakOnly || phase.initial || phase.repair || phase.upgrading ? { target: 2, urgent: false }
    : await require('./waterguard-storage').storageBudget(ctx, state, prepared, sight, { reach: reachWaterguard, finish: !options.capacityOnly && next.id === 'base_finish', finalize: !options.capacityOnly })
  if (storage.observing) return result(working('受信した54枠と持ち帰った荷物から、必要な収納の増設数を確認しています。', 'WATERGUARD_CAPACITY'))
  if (options.capacityOnly && !storage.urgent && !state.storage?.active && !closingUnit) return null
  force ||= storage.urgent === true
  state.stage = prep.steps.length ? 'B0' : !state.operational ? 'B1'
    : sight.missing.some(s => s.component === 'furniture' || s.component === 'storage' && s.storageIndex < storage.target) ? 'B2'
      : sight.missing.some(s => s.kind === 'waterlog' || s.component === 'shell.outer') ? 'B3' : 'B4'
  const coreOnly = !state.operational || phase.upgrading
  const stockPositions = [...(state.previousHouse?.origin ? require('./house-large-chests').chestPairs(state.previousHouse.origin).map(pair => pair[0].position) : []), ...state.verifiedPairs]
  if (!options.urgentLeakOnly && !prep.steps.length) {
    const promoted = await lifecycle.promote(ctx, state, phase)
    if (promoted) return result(promoted)
    const upgrading = await lifecycle.prepareUpgrade(ctx, state, phase, { material, force, stockPositions })
    if (upgrading?.returnHome) {
      await reachWaterguard(ctx, state)
      return result(working(upgrading.reason, upgrading.code))
    }
    if (upgrading?.probeStep) {
      const out = await execute(ctx, upgrading.probeStep, { origin: state.origin, prepared: phase.full, beforeAction: log.beforeAction,
        waterSources: state.starter.upgrade.waterSource ? [state.starter.upgrade.waterSource] : [] })
      await log.afterAction(out)
      if (out?.status === 'completed' && out.serverConfirmed === true && upgrading.probeStep.kind === 'pool') {
        // The base's own pool is the water from now on (waterguard-water-pool.js).
        const up = state.starter.upgrade
        up.pool = { ...up.pool, done: true }
        up.waterSource = { ...up.pool.corners[0] }
        delete up.waterProof
        ctx.log?.(`プレイヤーモード: 拠点の横に無限水源（2×2）を作りました (${up.pool.corners[0].x}, ${up.pool.corners[0].y}, ${up.pool.corners[0].z})`)
        return result(working('拠点の横に作った無限水源を、補水の場所として記録しました。', 'WATERGUARD_POOL_MADE'))
      }
      if (out?.status === 'completed' && out.serverConfirmed === true) {
        require('./waterguard-water-ready').recordWaterCheck(ctx, state, out)
        return result(working('仮拠点を閉じたまま、補水と帰還の受信結果を確認しています。', 'WATERGUARD_UPGRADE_WATER_CHECK'))
      }
      if (upgrading.probeStep.kind === 'pool' && out?.retrySafe !== false) state.failures['upgrade:pool'] = { tries: Math.min(3, (state.failures['upgrade:pool']?.tries ?? 0) + 1), code: out?.code }
      if (lifecycle.rejectWaterSource(ctx, state, upgrading.probeStep, out)) return result(working('通常経路で届かなかった水源を記録し、別の受信済み水源を確認します。', 'WATERGUARD_UPGRADE_WATER'))
      return result(waiting(out?.reason ?? '補水する場所への通常経路とバケツの受信変化を確認しています。', out?.code ?? 'WATERGUARD_UPGRADE_WATER_UNCONFIRMED'))
    }
    if (upgrading) return result(upgrading.yield ? null : upgrading.phase ? upgrading : waiting(upgrading.reason, upgrading.code))
    const remove = phase.upgrading && lifecycle.nextRemoval(phase, ctx.getBlock)
    if (remove) {
      const out = await execute(ctx, remove, { origin: lifecycle.coreClosed(phase, ctx.getBlock) ? phase.full.origin : state.origin, prepared: phase.journalPlan, beforeAction: log.beforeAction })
      await log.afterAction(out)
      if (out?.status === 'completed' && out.serverConfirmed === true && require('./waterguard-remove').removalReceived(remove, ctx.getBlock)) {
        state.confirmedActions += Number(!out.alreadyDone)
        lifecycle.rememberReceipt(state, phase, remove.id, ctx.getBlock)
        return result(working('記録済みの仮壁・建築足場を回収し、防御外壁への拡張を続けています。', 'WATERGUARD_UPGRADE_REMOVAL'), Number(!out.alreadyDone))
      }
      return result(waiting(out?.reason ?? '仮部材の位置・状態・撤去結果を確認しています。', out?.code ?? 'WATERGUARD_REMOVAL_UNCONFIRMED'))
    }
  }
  // While standing on the construction roof with full water buckets in hand, keep watering the roof before descending
  // for stray surface dirt cuts/fills (live 2026-12-03 18:45-19:01 JST: scaffold dirt on the ground interrupted roof
  // watering between buckets).
  const waterBucketsNow = () => (ctx.getInventory?.()?.items ?? []).filter(row => row.name === 'minecraft:water_bucket' && row.count > 0).reduce((sum, row) => sum + row.count, 0)
  const feetNow = ctx.getFeet?.()
  const onRoofWithWater = !phase.initial && !phase.upgrading && !!feetNow && require('./waterguard-access').waterguardInside(state.origin, feetNow) && feetNow.y >= state.origin.y + 4 && feetNow.y < state.origin.y + 6 && waterBucketsNow() >= 1 &&
    schedule.readyWork(ctx.getBlock, prepared, sight, { coreOnly, failures: state.failures, accept: step => !heldWalls.has(step.id) && step.kind === 'waterlog' && step.position.y >= state.origin.y + 4 }).length > 0
  const urgentLeaks = !phase.initial && !phase.upgrading
    ? schedule.readyWork(ctx.getBlock, prepared, sight, { coreOnly: false, failures: state.failures, now: now(), accept: step => !heldWalls.has(step.id) && schedule.isUrgentLeak(step, ctx.getBlock, state.failures, now()) })
    : []
  if (options.urgentLeakOnly && !urgentLeaks.length) return null
  const effectivePrepSteps = (onRoofWithWater || urgentLeaks.length > 0) ? [] : prep.steps
  // Levelling (cut) needs no material: the block is mined and the cell read back as air.
  if (effectivePrepSteps[0]?.kind === 'cut') {
    // A cell that failed three times waits while the others are cut (a stand may open once its neighbours are gone).
    // The nearest cell first: in row order most cuts were across the plot from the Bot and their walk failed (live
    // 2026-11-29 21:13-21:18 JST, 4 cuts and 19 「No safe route found」). Cells already in reach need no walk at all.
    const at = ctx.getFeet(), far = s => at ? Math.hypot(s.position.x + 0.5 - at.x, s.position.y + 0.5 - at.y - 1.62, s.position.z + 0.5 - at.z) : 0
    const next = effectivePrepSteps.filter(s => s.kind === 'cut' && (state.failures[s.id]?.tries ?? 0) < 3).sort((a, b) => far(a) - far(b))[0] ??
      effectivePrepSteps.filter(s => s.kind === 'cut').sort((a, b) => (state.failures[a.id]?.at ?? 0) - (state.failures[b.id]?.at ?? 0))[0] ?? effectivePrepSteps[0]
    const step = { ...next, origin: state.origin, dependencies: [], expectedCells: [], look: null }
    const out = await execute(ctx, step, { origin: state.origin, beforeAction: log.beforeAction })
    await log.afterAction(out)
    if (out?.status === 'completed') {
      delete state.failures[step.id]
      state.confirmedActions += Number(!out.alreadyDone)
      return result(working('水守の倉庫の整地（高い地面と木を削る）を確認しました。', 'WATERGUARD_PROGRESS'), Number(!out.alreadyDone))
    }
    state.failures[step.id] = { tries: Math.min(3, (state.failures[step.id]?.tries ?? 0) + 1), code: out?.code, at: Date.now() }
    return result(waiting(out?.reason ?? '整地する地面への足場と視線を確認します。', out?.code ?? 'WATERGUARD_CUT_BLOCKED'))
  }
  // The nearest fill whose cell below already stands, not always the first in row order: an unreachable first cell held
  // the fill for half an hour (live 2026-11-30 00:05-00:35 JST, 159 cells left, 「施工場所までの安全な経路とクリック面を確認します」).
  const fillAt = ctx.getFeet(), fillFar = s => fillAt ? Math.hypot(s.position.x + 0.5 - fillAt.x, s.position.y - fillAt.y, s.position.z + 0.5 - fillAt.z) : 0
  const fillSupported = s => { const b = ctx.getBlock(s.position.x, s.position.y - 1, s.position.z); return site.ground(b) || b?.name === 'minecraft:cobblestone' }
  // The lowest layer first, then the nearest: a cell filled over a lower one still open sealed that one in (live 2026-11-30,
  // a pocket at y 76 under the y 77 fill).
  // With every supported cell tried three times, the nearest supported one again (its placement has the dig-and-build way),
  // not the first in row order, which may have nothing under it yet (live 2026-11-30 03:32 JST, a 2×2 pit at y75).
  const depth = site.coveredFillDepth(state.origin, ctx.getBlock)
  const fillNearest = tried => effectivePrepSteps.filter(s => s.kind === 'ground' && tried(state.failures[s.id]?.tries ?? 0) && fillSupported(s)).sort((a, b) => depth(b) - depth(a) || a.position.y - b.position.y || fillFar(a) - fillFar(b))[0]
  // Once all have failed three times, the one tried longest ago, so each gets its turn again (the nearest alone was tried
  // without end, live 2026-11-30 05:22-05:52 JST, ground:15337,75,11506 and ground:15331,76,11506 PLACEMENT_UNREACHED).
  const stalest = steps => steps.sort((a, b) => (state.failures[a.id]?.at ?? 0) - (state.failures[b.id]?.at ?? 0))[0]
  const fillNext = effectivePrepSteps.length ? fillNearest(n => n < 3) ?? stalest(effectivePrepSteps.filter(s => s.kind === 'ground' && fillSupported(s))) ?? effectivePrepSteps[0] : null
  const dirt = starterOnly && fillNext && !fillNext.curb && fillNext.position.y < state.origin.y &&
    !site.flowing(ctx.getBlock(fillNext.position.x, fillNext.position.y, fillNext.position.z)) && spareDirt(ctx)
  const candidates = urgentLeaks.length ? urgentLeaks : effectivePrepSteps.length ? [prepStep(fillNext, state.origin, dirt)] : schedule.readyWork(ctx.getBlock, prepared, sight, { coreOnly, failures: state.failures, now: now(),
    accept: step => !heldWalls.has(step.id) && (!onRoofWithWater || step.kind === 'waterlog' && step.position.y >= state.origin.y + 4) && (!phase.expanding || step.component === 'floor' && step.kind === 'place') && (!options.capacityOnly || step.component === 'storage') && (step.storageIndex == null || step.storageIndex < storage.target && (firstUnverified < 0 || step.storageIndex <= firstUnverified)) })
  if (starterOnly && phase.initial && !closingUnit && !effectivePrepSteps.length && !urgentLeaks.length) {
    const earlyBed = require('./starter-sleep').bedtimeWork(ctx, prepared, sight, state.failures)
    if (earlyBed) {
      const index = candidates.indexOf(earlyBed)
      if (index !== -1) candidates.splice(index, 1)
      candidates.unshift(earlyBed)
    }
  }
  if (candidates.length) {
    let chosen = null, supply = null, cooking = null
    const cookingItems = new Set()
    const minimum = step => step.storageIndex == null ? 1 : prepared.chestPairs[step.storageIndex].filter(s => !model.standing(s, ctx.getBlock)).length
    // When gathering is allowed, do not let a more-failed step whose material happens to be in hand (e.g. a blocked
    // waterlog step holding a water bucket) starve fresher ready steps whose materials are at/below the mining reserve
    // (live 2026-12-04 18:20 JST: water:stairs-4-1-12 repeated 36x while torch-13 / dry_slab-* / roof-torch-12 never ran).
    const minTries = state.failures[candidates[0].id]?.tries ?? 0
    const skipMoreFailed = !options.urgentLeakOnly && (force || closingUnit) && !phase.upgrading
    for (const step of candidates) {
      const tries = state.failures[step.id]?.tries ?? 0
      // The starter's roof depends on the complete stair, including
      // its floor. A missing table for a door must not starve a ready
      // repair after a single failed approach to that floor.
      if (skipMoreFailed && tries > minTries && !(starterOnly && phase.initial && step.component === 'floor' && tries < 3)) continue
      if (cookingItems.has(step.nativeItem ?? step.item)) continue
      const out = await material(ctx, step, { allowGather: false, minimum: minimum(step), stockPositions, amount: Math.min(64, (coreOnly ? schedule.coreSteps(prepared) : prepared.steps).filter(s => s.nativeItem === step.nativeItem && !sight.current.has(s.id)).length || 1) })
      if (ctx.cancelled()) return waiting('施工を中断しました。', 'WATERGUARD_INTERRUPTED')
      if (out.cooking && !out.ready) { cooking ??= out; cookingItems.add(step.nativeItem ?? step.item); continue }
      if (out.ready || out.progressed) { chosen = step; supply = out; break }
    }
    if (!chosen) {
      if (options.urgentLeakOnly) return null
      if (cooking) return result(ctx.memory.early?.reserveIron && !phase.upgrading && !closingUnit ? null : working(cooking.reason, 'WATERGUARD_FURNACE_COOKING'))
      if (phase.upgrading) return result(waiting('外壁を閉じる建材の所持状態を再確認しています。開口を残して採集へ出ません。', 'WATERGUARD_UPGRADE_MATERIAL_UNCONFIRMED'))
      chosen = candidates[0]
      if (!force && !closingUnit) { state.visit.exhausted = true; state.nextMaterial = chosen.nativeItem; return result(null) }
      ctx.waterguardGather = state.starter ? state.starter.ready === true : !!(state.adopted || oldUsable)
      // As many as the plan still places of this item, as the look without gathering asks above. A flat 32 outside
      // the levelling asked for 32 of whatever came next: for the one bed that was 48 wool, a sheep at a time (live
      // 2026-11-30 04:34 JST, 「いま用意する物: wool 1/48」).
      const planSteps = coreOnly ? schedule.coreSteps(prepared) : prepared.steps
      const wanted = prep.steps.length ? prep.steps.length : planSteps.filter(s => s.nativeItem === chosen.nativeItem && !sight.current.has(s.id)).length || 1
      const bulkCobblestone = ctx.waterguardGather === true ? bulkCobblestoneFor(ctx, prep.steps, planSteps, sight.current) : 0
      supply = await material(ctx, chosen, { allowGather: true, minimum: minimum(chosen), stockPositions, amount: Math.min(64, wanted), ...(bulkCobblestone > 0 ? { bulkCobblestone } : {}) })
    }
    require('./waterguard-carry').rememberMaterial(ctx, state, chosen, supply)
    if (!supply.ready) {
      if (supply.request) state.materialRequest = { ...supply.request, active: true, ...(chosen.component === 'storage' ? { storage: true } : {}),
        ...(starterOnly && chosen.component === 'site.ground' && !dirt && spareDirt(ctx) ? { stoneRequired: true } : {}) }
      return result(working(supply.reason ?? '次の区画の建材を準備しています。', 'WATERGUARD_MATERIAL'))
    }
    if (supply.item && chosen.kind === 'place') chosen = { ...chosen, nativeItem: supply.item }
    // A dry non-full-block cell sitting inside residual plain water (e.g. torch-13 at (15339,80,11518)) needs at least
    // one plug block (cobblestone/deepslate/log) in hand so clearWaterColumn can actually run (live 2026-12-04 16:39 JST).
    if (chosen.kind === 'place') {
      const waterClear = require('./waterguard-water-clear')
      if (waterClear.needsWaterDrain(chosen, ctx.getBlock) && !waterClear.pickPlugItem(ctx.getInventory?.())) {
        const plugStep = { id: `drain-plug:${chosen.id}`, kind: 'place', item: 'cobblestone', nativeItem: 'minecraft:cobblestone', position: chosen.position, expectedCells: [{ id: `drain-plug:${chosen.id}`, position: chosen.position, item: 'cobblestone', nativeItem: 'minecraft:cobblestone', shape: 'full_block', state: {} }] }
        const plugSupply = await material(ctx, plugStep, { allowGather: force || closingUnit, minimum: 1, stockPositions, amount: 1 })
        if (ctx.cancelled()) return waiting('施工を中断しました。', 'WATERGUARD_INTERRUPTED')
        if (!plugSupply.ready && !waterClear.pickPlugItem(ctx.getInventory?.())) {
          if (plugSupply.request) state.materialRequest = { ...plugSupply.request, active: true }
          return result(working(plugSupply.reason ?? '残水を抜く一時ブロック（丸石）を用意しています。', 'WATERGUARD_MATERIAL'))
        }
      }
    }
    if (chosen.storageIndex != null) state.pendingUnit = prepared.chestPairs[chosen.storageIndex].id
    if (chosen.kind === 'waterlog') {
      // One more bucket from iron in the bag, so a trip to the water fills more than one cell (waterguard-buckets.js).
      const buckets = await require('./waterguard-buckets').moreBuckets(ctx, state, material)
      if (buckets) return result(working(buckets.made ? '給水に使うバケツを増やしました。' : '給水の往復を減らすため、手持ちの鉄でバケツを作っています。', 'WATERGUARD_BUCKETS'))
      // The base's own pool before the first watering (or to repair a drained/damaged pool; waterguard-water-pool.js).
      const poolMod = require('./waterguard-water-pool')
      const poolHolder = poolMod.poolHolder(state)
      const pooled = await poolMod.poolBeforeWatering(ctx, state, async step => {
        const out = await execute(ctx, step, { origin: state.origin, prepared, beforeAction: log.beforeAction,
          waterSources: poolHolder?.waterSource ? [poolHolder.waterSource] : [] })
        await log.afterAction(out)
        return out
      })
      if (pooled) {
        if (!pooled.made && pooled.out?.code === 'WATERGUARD_WATER_SOURCE_UNREACHED' && !upgradeActive) {
          delete state.failures?.['upgrade:pool']
          state.materialRequest = { name: 'water_bucket', target: poolWaterTarget(ctx, state), active: true }
          return result(working('拠点横の無限水源を作り直すため、水バケツを汲みに行きます。', 'WATERGUARD_MATERIAL'))
        }
        return result(pooled.made ? working('拠点の横に作った無限水源を、補水の場所として記録しました。', 'WATERGUARD_POOL_MADE') : waiting(pooled.out?.reason ?? '拠点の横に無限水源を作っています。', pooled.out?.code ?? 'WATERGUARD_POOL'))
      }
    }
    // Keep standing on the construction roof between consecutive roof waterings while more full water buckets remain
    // (checked after the step so a refill+climb trip also waters all filled buckets in one ascent).
    const waterBuckets = () => (ctx.getInventory?.()?.items ?? []).filter(row => row.name === 'minecraft:water_bucket' && row.count > 0).reduce((sum, row) => sum + row.count, 0)
    const moreRoofWatering = chosen.kind === 'waterlog' && chosen.position.y >= state.origin.y + 4 &&
      candidates.some(step => step.id !== chosen.id && step.kind === 'waterlog' && step.position.y >= state.origin.y + 4)
    const stayOnRoof = moreRoofWatering && (force || !state.visit || state.visit.placed + 1 < schedule.MAX_VISIT_PLACEMENTS) ? () => waterBuckets() >= 1 : false
    const poolHolder = require('./waterguard-water-pool').poolHolder(state)
    const out = await execute(ctx, chosen, { origin: phase.upgrading ? phase.full.origin : state.origin, prepared, beforeAction: log.beforeAction,
      ...(stayOnRoof ? { stayOnRoof } : {}),
      ...(poolHolder?.pool?.cells ? { poolCells: poolHolder.pool.cells } : {}),
      ...(poolHolder?.waterSource ? { waterSources: [poolHolder.waterSource] } : {}) })
    await log.afterAction(out)
    if (out?.status === 'completed' && out.serverConfirmed === true && model.standing(chosen, ctx.getBlock)) {
      delete state.failures[chosen.id]
      state.confirmedActions += Number(!out.alreadyDone)
      lifecycle.rememberOwned(state, phase.dry, chosen.id, ctx.getBlock)
      ctx.goal?.step?.(`waterguard:${chosen.id}`)
      return result(working(`水守の倉庫の${chosen.component === 'site.ground' ? '地盤' : chosen.kind === 'waterlog' ? '給水' : '施工'}を確認しました。`, 'WATERGUARD_PROGRESS'), Number(!out.alreadyDone))
    }
    if (out?.retrySafe === true && !ctx.cancelled()) {
      if (chosen.storageIndex != null && !prepared.chestPairs[chosen.storageIndex].some(step => model.standing(step, ctx.getBlock))) delete state.pendingUnit
      state.failures[chosen.id] = { tries: Math.min(3, (state.failures[chosen.id]?.tries ?? 0) + 1), code: out.code, at: now() }
      if (Object.keys(state.failures).length > 64) delete state.failures[Object.keys(state.failures)[0]]
      if (out.code === 'WATERGUARD_WATER_SOURCE_UNREACHED' && force && !upgradeActive) {
        const needPool = !state.done && require('./waterguard-water-pool').poolWanted(ctx, state)
        state.materialRequest = { name: 'water_bucket', target: needPool ? poolWaterTarget(ctx, state) : waterBucketTarget(ctx), active: true }
      }
    }
    // A cell that could not be reached under a tree: the canopy over it and beside it is cut, one part a look. The plot's
    // preparation cuts up to +4 and a cell clears only itself, so the leaves at +5 and +6 over the starter's roof stayed,
    // nobody could stand on the roof under them, and its last slabs, the door and the torches answered 「No safe route
    // found」 without end (the dress rehearsal on the Realm's received plot, test/waterguard-rehearsal.test.js).
    if (out?.code === 'WATERGUARD_PLACEMENT_UNREACHED' && !ctx.cancelled()) {
      const over = canopyOver(chosen, ctx.getBlock, ctx.getFeet()) ?? (chosen.position.y >= state.origin.y + 3 ? canopyOverRoof(prepared.steps, ctx.getBlock, ctx.getFeet(), state.origin.y + 3) : null)
      if (over) {
        const cut = await execute(ctx, { id: `canopy:${over.x},${over.y},${over.z}`, kind: 'cut', position: over, origin: state.origin, dependencies: [], expectedCells: [], look: null }, { origin: state.origin, beforeAction: log.beforeAction })
        await log.afterAction(cut)
        if (cut?.status === 'completed') {
          delete state.failures[chosen.id]
          return result(working('施工場所の上にかかる木の枝葉を払いました。', 'WATERGUARD_PROGRESS'))
        }
      }
    }
    return result(waiting(out?.reason ?? ctx.house.why?.() ?? '施工場所までの安全な経路とクリック面を確認します。', out?.code ?? 'WATERGUARD_BLOCKED'))
  }
  if (options.capacityOnly) return null
  if (sight.unknown || (coreOnly ? sight.coreMissing.length : sight.missing.length)) return result(waiting('次の区画の支持面・水源・受信状態を確認します。', 'WATERGUARD_DEPENDENCIES'))
  if (phase.initial) {
    const starterCheck = require('./waterguard-starter-blueprint').inspect(ctx.getBlock, state.origin)
    // A door the Bot walked through stays open, and the starter has no toggle step: every cell stood and the check
    // waited on the open door without end (the dress rehearsal, 284 looks, starter-door-lower open_bit 1). Close it.
    const openDoor = !starterCheck.missing.length && starterCheck.unsettled.length && starterCheck.unsettled.every(c => c.shape === 'door')
      ? starterCheck.unsettled.map(c => c.position).find(at => Number(ctx.getBlock(at.x, at.y, at.z)?.properties?.open_bit) === 1) : null
    if (openDoor) {
      const door = require('./waterguard-starter-blueprint').plan(state.origin).steps.find(s => (s.cells ?? [s.position]).some(at => at.x === openDoor.x && at.y === openDoor.y && at.z === openDoor.z))
      if (door) {
        const out = await execute(ctx, { ...door, id: `toggle:${door.id}`, kind: 'toggle', item: null, nativeItem: null, open: false, dependencies: [] }, { origin: state.origin, beforeAction: log.beforeAction })
        await log.afterAction(out)
        if (out?.status === 'completed') return result(working('仮拠点の扉を閉めました。', 'WATERGUARD_PROGRESS'))
        return result(waiting(out?.reason ?? '仮拠点の扉を閉めに行きます。', out?.code ?? 'WATERGUARD_DOOR_OPEN'))
      }
    }
    if (!starterCheck.geometryComplete) return result(waiting('仮拠点の乾いた床・壁・屋根・閉じた扉を確認しています。', 'WATERGUARD_STARTER_STATES'))
    if (!await verifyPairs(ctx, state, 2)) return result(working('仮拠点のラージチェスト2組の結合と54枠を確認しています。', 'WATERGUARD_VERIFY_STORAGE'))
    state.operational = true
    if (!await adoptWaterguard(ctx, state)) return result(waiting('仮拠点のベッドと帰還先を保存しています。', 'WATERGUARD_ADOPT'))
    state.starter.ready = true; state.starter.readyAt = now()
    if (starterOnly) delete state.carry
    else if (state.starter.deferredRequest) { state.materialRequest = state.starter.deferredRequest; delete state.starter.deferredRequest }
    if (state.visit) state.visit.exhausted = true
    return result(working(starterOnly ? 'ベッドとラージチェスト2組を確認しました。この拠点から採掘・装備準備へ進みます。' : '鉄を使わない仮拠点を登録しました。ここへ帰還しながら鉄を採掘し、同じ設備を残して拡張します。', 'WATERGUARD_STARTER_READY'))
  }
  if (!state.operational) {
    if (!await verifyPairs(ctx, state, 2)) return result(working('最初のラージチェスト2組の結合と54枠を確認しています。', 'WATERGUARD_VERIFY_STORAGE'))
    state.operational = true
    if (!oldUsable && !await adoptWaterguard(ctx, state)) return result(waiting('新拠点のベッドと保存状態を確認しています。', 'WATERGUARD_ADOPT'))
    return result(working('最低限の安全な収納・生活設備ができました。採掘と並行して拡張します。', 'WATERGUARD_OPERATIONAL'))
  }
  if (!model.inspect(ctx.getBlock, state.origin).geometryComplete) return result(waiting('扉・ハッチ・水入り防壁の最終状態を確認しています。', 'WATERGUARD_FINAL_STATES'))
  if (!await verifyPairs(ctx, state, 30)) return result(working('ラージチェスト30組の結合と各54枠を確認しています。', 'WATERGUARD_VERIFY_STORAGE'))
  if (!state.roofVerified) {
    const onRoof = () => { const f = ctx.getFeet(); return !!f && waterguardInside(state.origin, f) && f.y >= state.origin.y + 4 }
    // A base already finished once had its roof way proved then. Its check again (a part was put back, or a new
    // connection) is not let hold everything else: after three failed tries it is taken as proved. Live 2026-12-08
    // 01:12-01:24 JST the ladder down failed with LADDER_POSITION_UNCONFIRMED again and again, 76 rounds of
    // 「屋上へ上り、室内へ戻れることを確認しています」, and the golden boots waited behind it.
    const roofFailed = () => {
      if (state.completedAt && (state.roofTries = (state.roofTries ?? 0) + 1) >= ROOF_TRIES) {
        state.roofVerified = true; delete state.roofUpVerified; delete state.roofTries
        ctx.log?.('プレイヤーモード: 完成済みの水守の倉庫のため、屋上経路の再確認を3回で終えて次へ進みます')
        return result(working('完成時に確かめた屋上経路を使います。', 'WATERGUARD_ROOF_READY'))
      }
      return result(waiting('屋上へ上り、室内へ戻れることを確認しています。', 'WATERGUARD_VERIFY_ROOF'))
    }
    if (state.roofUpVerified && !onRoof()) state.roofUpVerified = false
    if (!state.roofUpVerified) {
      if (!await reachWaterguard(ctx, state) || !await roofAccess({ ...access(ctx, state.origin), direction: 'up' })) return roofFailed()
      state.roofUpVerified = true
    }
    if (!await roofAccess({ ...access(ctx, state.origin), direction: 'down' })) return roofFailed()
    state.roofVerified = true; delete state.roofUpVerified; delete state.roofTries
    return result(working('屋上と室内を往復し、閉じたハッチを確認しました。', 'WATERGUARD_ROOF_READY'))
  }
  if ((state.previousHouse?.origin || state.previousBase) && !state.migration?.done) {
    const migration = await migrateWaterguard(ctx, state)
    if (!migration.done) return result(migration)
  }
  if (!await adoptWaterguard(ctx, state, { complete: true })) return result(waiting('完成した拠点とリスポーン地点を保存しています。', 'WATERGUARD_ADOPT'))
  state.done = true; state.stage = 'B4'; state.completedAt = now()
  await save(ctx)
  return working('水守の倉庫が完成しました。30組の収納・生活設備・含水防壁・屋上経路を受信状態で確認しました。', 'WATERGUARD_COMPLETE')
}

module.exports = { returnOnFoot, runWaterguard, progressOf, prepStep, near, chooseSite, bulkCobblestoneFor, restGroundMisses }
