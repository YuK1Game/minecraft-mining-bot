'use strict'

const { hasWorkingPick, home } = require('./dragon-supply-kit')
const { pinned } = require('./dragon-gather-pin')
const { bedOf, chestOf, setSpawn } = require('./house/house-spawn')
const { approachHome } = require('./dragon-early-home')
const { provisionFood } = require('./dragon-early-food')
const { houseDuty } = require('./house/house-repair')
const { homeTarget, homeUse, same } = require('./dragon-home-use')
const { failed } = require('./return/return-result')
const { diamondNeed, prepareDiamonds } = require('./dragon-diamond')
const homeIron = require('./dragon-home-iron')
const { mineLocation } = require('./mining/mine-location')

// The kit to go down for diamonds with: a working iron (or better) pickaxe, a shield (held or in the off hand) and
// DIAMOND_FOOD cooked food.
const DIAMOND_FOOD = 4
// Buckets for the Waterguard's watering, brought on the kit's iron trip (user 2026-12-03 09:53 JST via the coordinator:
// the roof's watering is too slow). Every watered cell is one bucket of water and the pool is out through the doors and
// down the ladder: with two buckets the roof's 144 cells took one trip each pair, 0.3-2 cells a minute (live
// 2026-12-03 01:57-07:23 JST, 255 to 457 of 613). Four buckets make a trip water four; six held the build back while the
// upper layer gave no iron for half an hour (live 2026-12-03 15:43-16:12 JST, bucket 4/6, raw_iron 0/7); the build's
// own step makes more from iron already carried (waterguard-buckets.js).
const ROOF_BUCKETS = 4, WATERING_LEFT = 40, WATERINGS = 613
const bucketsHeld = held => held.filter(item => item.name === 'minecraft:bucket' || item.name === 'minecraft:water_bucket').reduce((sum, item) => sum + item.count, 0)
const bucketsShort = (held, wg) => wg?.starter?.upgrade?.completed === true && wg.done !== true && Number.isFinite(wg.observed?.waterlogged) &&
  WATERINGS - wg.observed.waterlogged >= WATERING_LEFT && bucketsHeld(held) < ROOF_BUCKETS
const FOOD = /^minecraft:(?:bread|cooked_[a-z_]+|baked_potato|golden_carrot|apple|carrot)$/
function diamondKitReady (held, worn, started = false) {
  const shield = held.some(item => item.name === 'minecraft:shield') || worn?.offhand?.name === 'minecraft:shield'
  const food = held.filter(item => FOOD.test(item.name ?? '')).reduce((sum, item) => sum + item.count, 0)
  // Once below, a meal eaten does not send the Bot back up for four more: it goes on while any food is carried (live
  // 2026-11-29 07:31 JST: food 3 of 4 turned the step back to the kit, and the kit to a cooking trip home).
  return hasWorkingPick(held, 'iron') && shield && food >= (started ? 1 : DIAMOND_FOOD) && !missingArmour(held, worn)
}
// The full iron (or better) armour goes on before the diamond layer (user 2026-11-29 answer 「鉄の防具一式を先に」:
// three deaths below in one morning with a shield alone). The first piece neither held nor worn, or null.
const ARMOUR = ['helmet', 'chestplate', 'leggings', 'boots']
function missingArmour (held, worn) {
  const rows = [...held, ...(worn?.known === true && Array.isArray(worn.worn) ? worn.worn : [])]
  const has = piece => rows.some(item => new RegExp(`^minecraft:(?:iron|diamond|netherite)_${piece}$`).test(item?.name ?? '') && item.durabilityRemaining !== 0)
  return ARMOUR.find(piece => !has(piece)) ?? null
}

const atOwnMine = ({ runtime, getFeet, record }) => {
  const branch = record?.early?.mine?.branch
  if (!branch?.plan || !branch.shaft) return false
  try { return mineLocation({ runtime, getFeet }, branch) !== null } catch { return false }
}

// The starter jobs build the house and tools. Before mining for diamonds,
// establish the respawn point and physically stock the first recovery kit.
// The house is the starter jobs' while it is being built or repaired (house/house-repair.js `houseDuty`); a
// damaged house whose repair is held is not: each step then asks for the one thing it needs, from that thing's
// received blocks (dragon-home-use.js), and goes on when it stands.
const { starterRoute, starterHome } = require('./house/expedition-home')
function earlyObjective ({ inventory, worn, house, memory = {}, inMine = false, housePaused = false, diamondFirst = false, waterguardAutoBuild = false, starterOnly = false }) {
  const step = (id, label, legacy = false, ready = false) => ({ id, label, next: label, legacy, ready })
  if (inventory?.known !== true || inventory.uncertain || !Array.isArray(inventory.items)) return step('observe', '持ち物の受信を待ちます。')
  const held = inventory.items.filter(item => item?.count > 0)
  // A repair paused for an enemy near the house (house-build.js, two minutes) is not the starter jobs' for that time: the
  // expedition goes on instead of waiting on it (live 2026-11-26 21:57-22:08 JST: 「建築・修繕の完了を待ちます」 every 1.6 s).
  const duty = house?.origin ? (houseDuty(house) === 'repair' && housePaused ? null : houseDuty(house)) : 'build'
  // Keep ownership while at the active mine site or carrying cobblestone to remake a disposable stone pickaxe.
  // On a bare respawn away from the mine (e.g. at home with empty bag), hand back to starter jobs so the Bot
  // crafts a pickaxe and stone sword before departing unarmed (live 2026-11-25).
  const cobbleHeld = held.filter(item => item.name === 'minecraft:cobblestone').reduce((sum, item) => sum + item.count, 0)
  const activeMine = !duty && memory.early?.spawnReady === true && !!memory.early?.mine?.branch?.request && (inMine === true || cobbleHeld >= 3)
  // With no pickaxe but three cobblestone in the bag the next tool is a stone pickaxe, not the wooden one before it:
  // a stone pickaxe that wore out left the Bot with 72 cobblestone and 17 sticks under 「原木から最初の道具を作ります」
  // and the stage 「木の道具」 (live 2026-11-30 07:44 JST; user: 「次は石じゃね？」).
  if (!activeMine && !hasWorkingPick(held, 'wooden')) return cobbleHeld >= 3 ? step('stone', '手持ちの丸石で石のツルハシを作ります。', true) : step('wood', '原木から最初の道具を作ります。', true)
  const dry = starterRoute(starterOnly, memory.early?.waterguard)
  if (duty) return step('base', duty === 'repair' ? '壊れた本拠点を直します。' : dry ? 'ベッド・収納・作業台・かまどのある遠征拠点を建てます。' : '採掘の材料で水守の倉庫を段階建築します。', !waterguardAutoBuild)
  if (!activeMine && !hasWorkingPick(held, 'stone')) return step('stone', '鉄鉱石を採れる石以上のツルハシを用意します。', true)
  if (!memory.early?.spawnReady) return step('home_spawn', '本拠点へ戻り、復帰ベッドを確認します。')
  // Diamonds before the house reserve (user 2026-11-29 05:09 JST: 「それでいいいよ」 to going down to Y-45 as soon as an
  // iron pickaxe, a shield and food are carried, without waiting for the full iron armour and the reserve): the reserve's
  // 29 iron held the lower layer back for hours. Armour carried is worn (dragon-wear.js); the reserve is stocked after.
  // The order is the live Bot's (mode-runtime.js sets `shared.playerDiamondFirst`); without it the reserve comes first.
  if (!diamondFirst && !memory.early.reserveReady) return step('home_reserve', '本拠点のラージチェストに再出発用の装備を揃えます。')
  // The base is made blast-proof as soon as iron is in hand (user 2026-11-29 22:57 JST: 「鉄の後の拠点拡張・強化」 — with
  // iron a bucket is made, and water held in the walls stops a creeper's blast): the starter home grows into the
  // Waterguard storage on the same plot before the diamond trip (house/waterguard-stages.js upgrade).
  const wg = memory.early?.waterguard
  // An adopted, closed starter is the expedition's home. A conversion
  // already underway still owns its closure and water checks.
  if (dry && starterHome(wg)) waterguardAutoBuild = false
  // …and with the iron armour and a shield on (the kit of the diamond trip, which comes next in any case): the expansion
  // is hours of work in the open. Without them the Bot died eight times in eighty minutes round the plot (live
  // 2026-11-30 16:01-17:20 JST), each death took the iron pickaxe and the materials carried (cobblestone 308), and the
  // objective went back to the pickaxe. Asked of the user at 16:40 JST with this as the recommendation, by the precedent
  // of 「鉄の防具一式を先に」 for the diamond layer; done while waiting, and undone by removing `armoured`.
  const armoured = !diamondFirst || !missingArmour(held, worn) && (held.some(item => item.name === 'minecraft:shield') || worn?.offhand?.name === 'minecraft:shield')
  // The iron pickaxe stood for "iron is in hand". It is used up like any tool: with the armour and shield on, the
  // expansion began, the pickaxe broke six minutes in, and the objective went back to the kit for one more pickaxe
  // (live 2026-11-30 20:55-21:51 JST; user 21:51: 「ブーツもヘルメットも装備してるやん」). Under the diamond-first order
  // the armour and shield worn are that sign themselves; the expansion's own iron (bucket, doors) is asked for as it
  // is needed, and its stone is dug with stone pickaxes.
  const ironInHand = hasWorkingPick(held, 'iron') || diamondFirst && armoured
  // The whole Waterguard is finished before the diamond trip, not only its closed shell (user 2026-12-03 01:20 JST:
  // 「採掘場より拠点優先では？」「それを解決して拠点を作るのを優先して」). With the shell closed the rest (storage, water
  // walls, roof) had been left to the visits home, and with no mine site found the build stood at 906 of 2000 placements
  // for six hours (live 2026-12-02 19:29 - 2026-12-03 01:20 JST). A stall is mended, not handed to the next goal
  // (waterguard-defer.js).
  // With the armour on and the roof's watering still long, the buckets come first on the same iron trip.
  if (waterguardAutoBuild && diamondFirst && armoured && bucketsShort(held, wg)) return step('diamond_kit', `水守の倉庫の給水を速くするため、鉄でバケツを ${ROOF_BUCKETS} 個にします。`)
  if (waterguardAutoBuild && wg?.starter?.ready === true && wg.done !== true && ironInHand && armoured) {
    return step('base_finish', wg.starter.upgrade?.completed === true ? '水守の倉庫（収納・水よけ・屋上）を完成させてから、ダイヤ採掘へ向かいます。' : '鉄でバケツと鉄扉を作り、仮拠点を水入りの防壁へ拡張します。')
  }
  if (!diamondNeed(inventory, worn).done) {
    return !diamondFirst || diamondKitReady(held, worn, memory.early?.diamondStarted === true) ? step('diamond', '計画した下層坑道の採掘とクラフトでダイヤ装備を揃えます。')
      : step('diamond_kit', '鉄のツルハシ・盾・鉄の防具一式・食料を用意して、下層のダイヤ採掘へ向かいます。')
  }
  if (!memory.early.reserveReady) return step('home_reserve', '本拠点のラージチェストに再出発用の装備を揃えます。')
  if (waterguardAutoBuild && memory.early?.waterguard?.done !== true) return step('base_finish', 'ネザー遠征前に、30組の収納と含水防壁・屋上を完成させます。')
  if (!memory.early.outfitted) return step('nether_kit', 'ネザー偵察用の装備と食料を揃えます。')
  return step('early_ready', '予備装備を本拠点に残し、ネザーの入口を準備します。', false, true)
}

// One reading of the objective for everyone who asks: who has the player (dragon-runtime.js `legacyNeeded`), what
// the goal is called (`keyNow`) and the step below. It is read from the inventory the steps work with
// (`runtime.inventory()`: the received rows with the tools' received durability), not from the host's bare rows.
// Until 2026-11-20 the owner and the goal read the bare rows, where a worn-out pickaxe is still a pickaxe, and the
// step read the other: the owner kept the player for `home_reserve`, the step answered "the starter jobs make the
// first tools" and did nothing, and the starter jobs never got the player.
// Live 2026-11-20 02:21-02:32 JST: the stone pickaxe reached 0 of 131 while digging a way down; for eleven minutes
// the Bot stood at y 54 under 「原木から最初の道具を作ります。」 with no move, no dig and the starter jobs not started.
const objectiveNow = ({ runtime, shared, memory, getFeet = null }) => earlyObjective({ inventory: shared.inventoryUncertain ? null : runtime.inventory(),
  starterOnly: shared.expeditionStarterOnly === true,
  worn: runtime.armor?.(), house: shared.playerHouse, housePaused: Number(shared.playerHousePausedUntil) > Date.now(), memory, diamondFirst: shared.playerDiamondFirst === true, waterguardAutoBuild: shared.waterguardAutoBuild === true,
  inMine: atOwnMine({ runtime, getFeet: getFeet ?? (() => runtime.raw?.()?.position), record: memory }) })

// How long the base objective works on an order the mine still has open before it closes it.
const { orderOverdue, ORDER_MS } = require('./dragon-build-order')

const distanceToBed = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)
const playerSpawn = receipt => !!receipt?.position && [0, 'player'].includes(receipt.type)
const atHomeBed = (receipt, bed) => playerSpawn(receipt) && [0, 'overworld'].includes(receipt.dimension) && distanceToBed(bed, receipt.position) <= 3
const scoutArmor = worn => ['helmet', 'chestplate', 'leggings'].every(piece =>
  worn.some(item => item.name === 'minecraft:diamond_' + piece || item.name === 'minecraft:netherite_' + piece)) && worn.some(item => item.name === 'minecraft:golden_boots')

async function runDragonEarly (ctx) {
  const { shared, memory, runtime, supplies, cancelled } = ctx
  const state = memory.early ??= {}
  const result = reason => ({ done: false, reason })
  const next = objectiveNow({ runtime, shared, memory, getFeet: ctx.getFeet })
  if (cancelled() || next.legacy || next.id === 'observe') return result(next.label)
  if (next.id === 'nether_kit' && state.reserveReady && !memory.recovery && !memory.lootRecovery &&
      require('./dragon-reserve-seen').reserveMealsMissing(ctx)) {
    state.reserveReady = false
    return result('予備チェストの食料が減ったため、出発前に補充します。')
  }
  if (next.ready) return { done: true, reason: next.label }
  if (next.id === 'base' || next.id === 'base_finish') {
    // The build is the Waterguard's step, which ran before this one and gave way: it does not start while the mine has
    // an order of its own open (waterguard-runtime.js: 「the exact request is resumed」). Nobody else finishes that
    // order under this objective, so the Bot stood under the build's name with coal ordered and half dug (live
    // 2026-11-30 09:46-09:58 JST, 「鉄でバケツと鉄扉を作り…拡張します」 for eleven minutes at the mine's entrance).
    // The open order is finished here; then the build goes on.
    // Bounded (dragon-build-order.js): ORDER_MS of mining with nothing gained, then the order is closed and the build
    // takes what there is.
    // One coal for a furnace was looked for through the upper branches for thirty-three minutes, with none found and
    // 515 cobblestone in the bag (live 2026-11-30 10:00-10:33 JST, 「coal 0/1」).
    const order = memory.early?.mine?.branch?.request
    // Iron left ordered by the kit (its buckets) is not the build's: past the expansion the Waterguard asks the mine for
    // no iron (its buckets are made of iron carried, waterguard-buckets.js). Kept open, the order held the build in the
    // mine (live 2026-12-03 16:17-16:40 JST, early.base_finish#1, 「raw_iron 3/7」, two ore in seventeen minutes).
    if (order?.resource && order.delivered !== true && /^(?:raw_iron|iron_ingot|iron_ore)$/.test(order.resource) &&
      memory.early?.waterguard?.starter?.upgrade?.completed === true) {
      order.delivered = true
      delete shared.dragonBuildOrder
      ctx.log?.(`プレイヤーモード: 採掘場の ${order.resource} の注文は倉庫の施工には要らないため閉じ、拠点の施工へ戻ります`)
      return result(next.label)
    }
    if (order?.resource && order.delivered !== true && Number.isFinite(order.targetHeld)) {
      const carried = runtime.inventory()?.items?.filter(item => item?.name === `minecraft:${order.resource}`).reduce((sum, item) => sum + item.count, 0) ?? null
      if (orderOverdue(shared, order, { now: (ctx.now ?? Date.now)(), held: carried, inMine: (ctx.inMine?.() ?? mineLocation(ctx, memory.early?.mine?.branch)?.inside) === true })) {
        order.delivered = true
        ctx.log?.(`プレイヤーモード: 採掘場の ${order.resource} の注文は坑内で ${Math.round(ORDER_MS / 60000)} 分掛けても増えないため打ち切り、手持ちの物で拠点の施工へ戻ります`)
        return result(next.label)
      }
      const out = await supplies.acquire(order.resource, order.targetHeld)
      if (out?.done === true && order.delivered !== true && Number.isFinite(carried) && carried >= order.targetHeld && !cancelled()) {
        order.delivered = true
        delete shared.dragonBuildOrder
      }
      const reason = out?.reason ?? `${order.resource} の採掘を終えてから、拠点の施工へ戻ります。`
      return out?.result ? { ...result(reason), result: out.result } : result(reason)
    }
    delete shared.dragonBuildOrder
    // The build does not start from inside the mine either (「Building never spends a travel leg just to return from an
    // active mine」): with the order closed the Bot stood at the end of a branch under the build's name for twenty-four
    // minutes (live 2026-11-30 10:46-11:09 JST, (15242, 31, 11567)). Out by the mine's own shaft first.
    if (typeof ctx.leaveMine === 'function' || ctx.minePorts) {
      const leaving = await (ctx.leaveMine ?? require('./dragon-mine-exit').leaveOwnMine)(ctx)
      if (leaving) return leaving.reason ? leaving : { ...result('拠点の施工へ戻るため、採掘場の縦坑から地上へ出ます。'), ...leaving }
    }
    return result(next.label)
  }
  // Past the diamond gear, the valuable ores left exposed along the mine's corridors are taken and stored in its chest
  // before the next goal (mining/mine-sweep.js; owner 2026-12-05 07:09 JST and the four diamonds left at 08:56 JST).
  if (ctx.minePorts && !['wood', 'stone', 'home_spawn', 'diamond', 'diamond_kit'].includes(next.id)) {
    const swept = await require('./mining/mine-controller').sweepMine(ctx)
    if (swept) return swept
  }
  const origin = shared.playerHouse.origin
  const acquire = (name, count) => name === 'food' ? provisionFood(ctx, count) : supplies.acquire(name, count)
  if (next.id === 'home_spawn') {
    const bed = bedOf(origin)
    if (!await approachHome(ctx, bed)) return result('本拠点のベッドへ戻っています。')
    const block = ctx.getBlock(bed.x, bed.y, bed.z)
    if (block?.known !== true) return result('本拠点のベッドの受信を待ちます。')
    if (!/bed$/.test(block.name)) {
      // Received as gone: the respawn point is no longer this bed, and the bed alone is asked for (not the whole house).
      const use = homeUse(ctx, 'bed')
      shared.playerHouse = { ...shared.playerHouse, spawn: false }
      return use.ok ? result('本拠点のベッドの受信を待ちます。') : { ...result(use.reason), result: use.result }
    }
    const last = shared.lastSpawnSet
    if (shared.playerHouse.spawn && atHomeBed(last, bed)) {
      state.spawnReady = true
      return result('本拠点のベッドと設定済みの復帰地点を確認しました。')
    }
    const interactions = ctx.operations.interactions
    const ok = await setSpawn({ origin, shared, getBlock: ctx.getBlock, getFeet: ctx.getFeet, walk: ctx.hands.walk,
      useBed: position => interactions.useBed(position), wakeBed: position => interactions.wakeBed(position),
      previewUse: position => interactions.previewUseBed(position), log: ctx.log })
    const update = shared.lastSpawnSet
    const confirmed = ok && atHomeBed(update, bed)
    if (confirmed && !cancelled()) state.spawnReady = true
    return result(confirmed ? '本拠点の復帰地点を受信しました。' : '復帰地点の設定通知を待っています。')
  }
  if (next.id === 'home_reserve') {
    const batching = homeIron.enabled(ctx)
    if (batching && state.reserveIron) {
      const iron = await supplies.prepareHomeIron(state.reserveIron)
      if (iron.done && !cancelled()) delete state.reserveIron
      return { ...iron, done: false }
    }
    if (state.gather && (!pinned(state.gather, home) || batching && homeIron.usesIron(state.gather.name) && !state.gather.homeEquipment)) delete state.gather
    if (state.gather) {
      const item = batching && state.gather.homeEquipment
        ? await supplies.acquire(state.gather.name, state.gather.count, { atHome: true })
        : await acquire(state.gather.name, state.gather.count)
      if ((item.done || item.replanIron) && !cancelled()) delete state.gather
      // The step's own outcome (return-result.js) goes up with the text.
      return item.result ? { ...result(item.reason), result: item.result } : result(item.reason)
    }
    // One of the house's two large chests, the one used before first (the kit is not split over both); the other
    // one while the first is broken or was not read three times.
    const unread = at => ({ stage: 'reserve', target: [at.x, at.y, at.z].join(','), code: 'CHEST_NOT_READ' })
    const choice = { prefer: state.reserveAt ?? null, spent: at => ctx.goal?.spent?.(unread(at)) === true }
    const chest = homeTarget(ctx, 'chest', choice).at
    if (!await approachHome(ctx, chest)) return result('本拠点の予備装備チェストへ戻っています。')
    const use = homeUse(ctx, 'chest', choice)
    if (!use.ok) return { ...result(use.reason), result: use.result }
    if (!same(use.at, chest)) return result('本拠点の使えるラージチェストへ移ります。')
    if (use.alternative && !same(state.reserveAt, use.at)) ctx.log?.(`プレイヤーモード: 本拠点のラージチェストのうち、使えるほう (${use.at.x}, ${use.at.y}, ${use.at.z}) に予備装備を置きます`)
    if (!cancelled()) state.reserveAt = { ...use.at }
    const stock = await supplies.reserve(chest, { mode: 'stock', kit: 'home' })
    // The chest stands and its 54 slots did not come: one failure of this chest, for the goal's ledger.
    if (stock.unread && !cancelled()) {
      const noted = ctx.goal?.fail?.(unread(chest), { paceMs: 20000 })
      if (noted?.exhausted) ctx.log?.(`プレイヤーモード: 本拠点のラージチェスト (${chest.x}, ${chest.y}, ${chest.z}) の54枠を ${noted.count} 回とも受信できなかったため、このチェストは使いません（${stock.unread}）`)
      return { ...result(stock.reason), result: failed('CHEST_NOT_READ', { detail: stock.unread }) }
    }
    if (!cancelled()) {
      if (stock.done) state.reserveReady = true
      else if (batching && stock.ironTarget > 0) state.reserveIron = { target: stock.ironTarget }
      else if (stock.missing) state.gather = { ...stock.missing, since: Date.now(), ...(batching && homeIron.usesIron(stock.missing.name) ? { homeEquipment: true } : {}) }
    }
    return result(stock.reason)
  }
  // A save between reserve withdrawals can still have the old ready
  // flag. Re-open the chest to finish the same loadout on the home leg.
  if ((next.id === 'diamond_kit' || next.id === 'diamond') && memory.lastDeath?.mineDrops &&
      state.reserveReady && state.reserveAt && !memory.recovery && !memory.lootRecovery &&
      !require('./mining/mine-location').insideMine(ctx, state.mine?.branch)) {
    const p = ctx.getFeet(), at = state.reserveAt, bag = runtime.inventory()
    if (p && Math.hypot(p.x - at.x, p.z - at.z) < 32 && Math.abs(p.y - at.y) < 16 &&
        bag?.known && !bag.uncertain && !bag.items.some(i => i.count > 0 && /^minecraft:(iron|diamond|netherite)_sword$/.test(i.name))) {
      memory.recovery = { fromStage: 'early', dimension: 'overworld', lootChecked: true, rearm: true, partial: true, at: memory.lastDeath.at }
      return result('復帰用チェストに残した剣と食料を確認します。')
    }
  }
  if (next.id === 'diamond_kit') {
    const held = runtime.inventory()?.items?.filter(item => item?.count > 0) ?? []
    const want = !hasWorkingPick(held, 'iron') ? ['iron_pickaxe', 1]
      : !(held.some(item => item.name === 'minecraft:shield') || runtime.armor?.()?.offhand?.name === 'minecraft:shield') ? ['shield', 1]
        : missingArmour(held, runtime.armor?.()) ? [`iron_${missingArmour(held, runtime.armor?.())}`, 1]
          : shared.waterguardAutoBuild === true && bucketsShort(held, memory.early?.waterguard) ? ['bucket', ROOF_BUCKETS] : ['food', DIAMOND_FOOD]
    const out = await acquire(want[0], want[1])
    return out.result ? { ...result(out.reason), result: out.result } : result(out.reason ?? `${want[0]} を用意しています。`)
  }
  if (next.id === 'diamond') { state.diamondStarted = true; return prepareDiamonds(ctx) }
  shared.dragonGoldBoots = true
  const worn = runtime.armor()
  const equipped = worn?.known === true ? worn.worn ?? [] : []
  const kit = await supplies.prepare('nether', { signal: ctx.signal })
  if (!kit.done || cancelled()) return kit.result ? { ...result(kit.reason), result: kit.result } : result(kit.reason)
  if (!scoutArmor(equipped)) {
    await ctx.operations.armor.equipBest()
    return result('金のブーツと残り3部位のダイヤ以上の防具を装着します。')
  }
  if (!await approachHome(ctx, state.reserveAt ?? chestOf(origin))) return result('ネザー偵察の出発点になる本拠点へ戻っています。')
  if (playerSpawn(shared.lastSpawnSet) && !atHomeBed(shared.lastSpawnSet, bedOf(origin))) {
    state.spawnReady = false
    return result('遠征中に変更された復帰地点を本拠点に戻します。')
  }
  if (!cancelled()) state.outfitted = true
  return { done: !cancelled(), reason: '本拠点に予備を残し、ネザー偵察用の装備を確認しました。' }
}

module.exports = { earlyObjective, objectiveNow, runDragonEarly }
