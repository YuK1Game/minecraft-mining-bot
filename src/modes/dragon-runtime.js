'use strict'

const strongholdRoom = require('./stronghold/trip-room')
const { packRoom, crowded, packed } = require('./dragon-pack-room')
const { stashPackRoom, activeSupplyKeep } = require('./dragon-pack-stash')
const { createDragonExpedition } = require('./dragon-expedition')
const { createDragonState } = require('./dragon-state')
const { objectiveNow, runDragonEarly } = require('./dragon-early')
const { stepNether } = require('./dragon-nether')
const { createDragonStronghold } = require('./dragon-stronghold')
const { runDragonEndStep } = require('./dragon-end')
const { recoverDragon, starterKit } = require('./dragon-recovery')
const { createDragonSupplies } = require('./dragon-supplies')
const { nightHome, recoveryHoldsNight, nightTakes, nightYield, homeNightStage } = require('./dragon-night')
const { heal, hungry, feed } = require('./dragon-heal')
const { fireGuard } = require('./dragon-fire-guard')
const { createRest } = require('./dragon-rest-pit')
// Which night the result was: home to the bed, under the lid of the night pit, or out of it in the morning.
const nightWay = result => result?.way ?? 'home'
const { finishTree } = require('./dragon-tree')
// Loaded with this file, so a change to it is hot-reloaded with the runtime (a lazy require kept the old module).
const { plotTreeStep } = require('./house/waterguard-canopy')
const { createProgress } = require('./dragon-progress')
const { createGoalLedger } = require('./goal/goal-ledger')
const { goalKey, measure } = require('./dragon-goal-measure')
const { reserveCounts } = require('./dragon-reserve-seen')
const { mineWorldScope, sameWorld } = require('./mining/mine-state')
const { held, receivedInventory } = require('./mining/mine-observed')
const { constructionSupplies, builtWork } = require('./mining/mine-needs')
const { createJournal, expeditionJudge } = require('./decision-journal')
const { createIncidentRecorder } = require('./incident-snapshot')
const says = require('./dragon-judge')
const { inOwnMine, leaveOwnMine } = require('./dragon-mine-exit')
const { mergeKeep, waterguardKeep } = require('./house/waterguard-carry')

const HELD = '進まない目的を保留しています。場所・持ち物・接続が変わった時か、時間をおいて見直します。'
const LET_GO_MS = 60000
// The received day a night belongs to: the overworld clock counts on from the world's first tick (2608209 on the old
// world), and a night slept through moves it to the next day's 0. null while the clock is not received.
const dayRound = clock => Number.isSafeInteger(clock?.time) && /^server_/.test(String(clock?.source ?? '')) ? Math.floor(clock.time / 24000) : null
const ACTIVE_SUPPLY_TTL_MS = 15000
const cell16 = feet => feet && Number.isFinite(feet.x) ? [feet.x, feet.y, feet.z].map(v => Math.floor(v / 16)).join(',') : '?'

function createDragonRuntime (ports) {
  const { runtime, shared, root, getBlock } = ports
  const raw = runtime.raw
  const state = createDragonState({ root, shared, getState: raw, getBlock,
    getLife: () => runtime.host().getLife?.(), getWorldId: () => runtime.host().meta?.startGame?.seed })
  // The starter jobs get the player at the mine's entrance, not inside the mine (dragon-mine-exit.js). Their night near
  // the house bed is the expedition's (dragon-night.js `nightTakes`).
  const legacyNeeded = memory => objectiveNow({ runtime, shared, memory, getFeet: ports.getFeet }).legacy === true &&
    (!memory.lastDeath?.mineDrops || ports.threatened() || !require('./mining/mine-loot').mineLoot(memory, runtime)) &&
    (!starterKit(shared, memory, runtime, ports.getFeet?.()) || typeof runtime.hostiles !== 'function' || ports.threatened()) &&
    !inOwnMine({ runtime, getFeet: ports.getFeet ?? (() => raw()?.position), record: memory }) &&
    !nightTakes({ record: memory, runtime, shared, feet: ports.getFeet?.() ?? null, getBlock })
  let stepRecord = null, unpin = false, triedFinishHold = null
  // The parent goal of the work (goal/goal-ledger.js): its clock, its budget and its hold are in `shared`, and
  // its checkpoint is saved with the record, so neither a reload nor a restart starts them again.
  const now = ports.now ?? Date.now
  const ledger = createGoalLedger({ shared, now, world: () => state.scope(), restore: () => { try { return state.snapshot()?.goal ?? null } catch { return null } } })
  // What a step may tell its goal: a confirmed step, a mark, a failure of one way (`spent` after three), a wait on purpose.
  // What the step chose and why, for the log (decision-journal.js); nothing reads it back.
  const journal = createJournal({ shared, log: ports.log, now })
  const needClock = require('./goal/need-clock').createNeedClock({ shared, now, say: (text, about) => ports.log?.('プレイヤーモード: ' + text, { level: about?.warn ? 'WARN' : 'INFO', category: 'planning' }) })
  const incidents = ports.incidents ?? createIncidentRecorder({
    root, shared, getState: raw, getFeet: ports.getFeet, getBlock,
    getInventory: () => shared.inventoryUncertain ? null : runtime.inventory?.(),
    getGoal: () => ledger.goal(), log: ports.log, now
  })
  const goal = { step: key => ledger.step(key), mark: (key, value, by) => ledger.mark(key, value, by), fail: (failure, options) => ledger.fail(failure, options), spent: failure => ledger.spent(failure), clearFailures: () => ledger.clearFailures?.(), forget: failure => ledger.forget?.(failure),
    reached: kind => ledger.step(kind + '@' + cell16(raw()?.position)) }
  async function run (record, signal, recoverHealth, live = {}) {
    stepRecord = record
    ledger.run()
    // The choice a decision dropped is taken out of the record this run saves (the run before holds a copy of its own).
    if (unpin) { unpin = false; if (record.early) delete record.early.gather }
    const result = await step(record, signal, recoverHealth, live)
    const mark = ledger.checkpoint()
    if (mark) record.goal = mark
    return result
  }
  async function step (record, signal, recoverHealth, live) {
    const ctx = ports.stepPorts(signal)
    ctx.activity = live.activity
    ctx.goal = { ...goal, wait: code => live.wait?.(code) }
    const judge = ctx.judge = expeditionJudge({ journal, goal: () => ledger.goal(), clock: needClock, now })
    const dim = raw().dimension
    if (record.stage !== 'early') shared.dragonGoldBoots = dim === 'nether' || record.stage === 'nether'
    const opts = { signal, aborted: ctx.cancelled }
    const supplies = createDragonSupplies(ctx)
    Object.assign(ctx, { supplies, memory: record, rt: runtime, ports: ctx.hands, active: () => !ctx.cancelled(), ...opts })
    ctx.saveMine = async () => !ctx.cancelled() && await state.save(record) === true && !ctx.cancelled()
    // In the overworld the End handler only checks the received transition.
    // Commit a witnessed terminal return before construction/pack work can
    // claim this tick. Keep ordinary later-stage base migration available.
    const endReturn = dim === 'overworld' && record.stage === 'end' && record.end.returnAttempt
      ? await runDragonEndStep(ctx, record.end, opts) : null
    if (endReturn?.phase === 'complete') {
      judge(...says.stage('endReturn', dim))
      record.stage = 'complete'
      return { phase: 'completed', reason: endReturn.reason }
    }
    // In fire, out of it before any work (dragon-fire-guard.js).
    const fire = await fireGuard({ ctx, shared, raw: raw(), host: runtime.host?.() })
    if (fire) return fire
    if (recoverHealth && dim === 'nether' && record.nether?.blazeSpawner) {
      const away = await require('./nether/blaze-escape').escape(ctx, now())
      if (away) return away
    }
    // In the nether with no pickaxe for rock and the parts carried, one is made first (nether/rock-pick-guard.js).
    const pick = await require('./nether/rock-pick-guard').rockPickGuard(ctx, { dimension: dim })
    if (pick) return pick
    const stronghold = createDragonStronghold(ctx)
    // The health wait's covered pit (dragon-rest-pit.js): left as soon as the wait is over, before anything else goes on.
    const rest = createRest({ ctx, health: () => raw().health, hostileDistance: () => runtime.nearestHostile?.(), dig: runtime.travel?.()?.travelNightPit, climb: ctx.rise, now,
      night: () => dim === 'overworld' && require('../travel/night-stop').dayPhase(runtime.travel?.()?.travelClock?.()).shelter === true })
    // At night the wait's pit is kept until the morning (dragon-rest-pit.js `keeps`).
    if (rest.inside() && !recoverHealth) { judge(...(rest.keeps() ? says.night(runtime.travel?.()?.travelClock?.(), 'kept') : says.restLeave(raw().health))); return rest.leave() }
    // From dusk the overworld part before the Nether goes home to its bed when
    // on the surface (not safely working underground in the branch mine) (dragon-night.js).
    const inMine = dim === 'overworld' && require('./mining/mine-location').insideAnyMine(ctx, record)
    const gateDig = dim === 'overworld' && require('./nether/gate-excavation').undergroundGate(ctx)
    if (gateDig && rest.sleeping() && rest.under()) {
      const back = await require('./nether/gate-excavation').leaveTunnelPit(ctx)
      if (back) return back
    }
    if (dim === 'overworld' && homeNightStage(record, shared, ctx.getFeet?.()) && !inMine && !gateDig && !recoveryHoldsNight(record, { shared, feet: ctx.getFeet?.(), clock: runtime.travel?.()?.travelClock?.(), now: now() }) && !rest.inside() && !(recoverHealth && ports.threatened())) {
      const night = await nightHome(ctx, { clock: () => runtime.travel?.()?.travelClock?.(), rest })
      if (night) { judge(...says.night(runtime.travel?.()?.travelClock?.(), nightWay(night))); return night }
    }
    // Night closes the exit, not the current mine level.
    if (inMine) {
      if (record.goal?.key === 'early.home_reserve' && !recoverHealth && !shared.inventoryUncertain && !ports.threatened()) {
        const iron = await require('./mining/mine-return-fuel').returnReserve(ctx)
        if (iron) return iron
      }
      if (record.early?.reserveIron?.rawTarget && !recoverHealth && !shared.inventoryUncertain && !ports.threatened()) {
        const fuel = await require('./mining/mine-return-fuel').returnFuel(ctx)
        if (fuel) return fuel
      }
      const held = require('./mining/mine-night').held(ctx)
      if (held) {
        const danger = ports.threatened()
        if (!recoverHealth && !shared.inventoryUncertain) {
          const dig = await require('./mining/mine-night-work').workAtNight(ctx, { danger })
          if (dig) { judge('night_mining', '夜間は採掘場に残り、計画済みの坑道を掘ります', dig.reason); return dig }
        }
        if (danger) return { ...held, reason: '夜間採掘を中断し、坑道付近の敵を警戒しています。' }
        judge(...says.night(runtime.travel?.()?.travelClock?.(), 'mine'))
        if (!recoverHealth && !ports.threatened()) await require('./mining/mine-night').observeBelow(ctx)
        return held
      }
    }
    if (dim === 'overworld' && record.lastDeath?.mineDrops && !recoverHealth && !shared.inventoryUncertain && !ports.threatened()) {
      const recovery = await require('./mining/mine-loot').recoverMineLoot(ctx, record)
      if (recovery) return recovery
    }
    // Planned mining stores its cargo in confirmed chests. Other expedition work retains its pack-room policy.
    const mine = record.early?.mine?.branch
    const capacityPending = mine?.capacityDestination || mine?.homeCapacityPending === true
    const migration = record.early?.waterguard?.migration
    const carryingMigration = migration?.pending || migration?.pendingDeposit || migration?.inTransit
    const stashPending = shared.dragonStashPending === true
    const keepForPack = () => mergeKeep(waterguardKeep(record.early?.waterguard), activeSupplyKeep(ctx))
    // Between the nether kit's acceptance and the gate only safety turns the Bot round (nether/kit-commit.js onTrip).
    const onTrip = require('./nether/kit-commit').onTrip(shared, dim, now())
    // With no slot left at all the pack room comes first, before the storage trips below: they return before it is
    // reached, and a craft of the base's closing materials stood on 「クラフト結果を置く空きスロットがありません」 with
    // leftovers in the bag that nobody was asked to throw (live 2026-12-01 05:37-05:43 JST).
    // In the Nether too: there the fortress tunnel's every dig was refused 「持ち物が満杯です。」 with 113 basalt and 32
    // netherrack in the bag, and the tunnel turned between four dead ends 99 times in six minutes (live 2026-12-08
    // 22:47-22:49 JST, (1934, 91, 1477)). Outside the overworld no side is dug to throw from (lava lies behind rock).
    // Nothing is thrown from the water: no cell to walk to is there, and each look tried four dig-walks to a side, 8 s a
    // minute of the time the way out of a pond needed (live 2026-12-09 22:28-22:32 JST, afloat at (15370, 62, 11566)).
    const afloat = dim === 'overworld' && require('./player-water').wet(getBlock, ctx.getFeet())
    // After loading the expedition kit, keep two free slots without routing a nearly full bag back home.
    // Pending mine/storage work keeps its owner. Water, healing and combat always take precedence.
    const outbound = dim === 'overworld' && !inMine && !carryingMigration && !capacityPending && !stashPending &&
      (strongholdRoom.onSurfaceTrip(record, ctx.getFeet()) || strongholdRoom.atSite(record, ctx.getFeet(), shared.playerHouse?.origin))
    shared.dragonSurfaceTrip = outbound
    // Regeneration can stop below 18 with no edible food and a full bag.
    // On safe ground let a recovering player make space for the catch.
    const needsFoodSlot = outbound && recoverHealth && !afloat && !shared.inventoryUncertain &&
      raw().health > 12 && now() - (shared.travelLastDamageAt ?? 0) >= 10000 &&
      packed(runtime.inventory()) && Number.isFinite(ctx.operations.food?.snapshot?.()?.hunger) &&
      ctx.operations.food.snapshot().hunger < 18 && ctx.operations.food.preview?.()?.code === 'FOOD_NOT_IN_INVENTORY'
    if (outbound && (!recoverHealth || needsFoodSlot) && !rest.inside()) {
      const room = await strongholdRoom.makeRoom(ctx, ports.threatened)
      if (room) { judge('pack', '要塞遠征の空きを確保します', room.reason); return room }
    }
    // At the nether stage the bag keeps room for the tunnel's kit, wherever the Bot stands (nether/trip-room.js).
    if (dim === 'overworld' && record.stage === 'nether' && ctx.drop && !afloat && !carryingMigration && !inMine && !recoverHealth && !ports.threatened()) {
      const room = await require('./nether/trip-room').makeRoom(ctx, { goalKey: ledger.goal()?.key, dig: require('./discard-dig').discardDigger(ctx), seal: require('./discard-dig').discardSealer(ctx) })
      if (room) { judge('pack', 'ネザーへ持って行く道具の枠を空けます', room.reason); return room }
    }
    if (!outbound && (dim === 'overworld' || dim === 'nether') && ctx.drop && !afloat && !carryingMigration && !ports.threatened() && packed(shared.inventoryUncertain ? null : runtime.inventory())) {
      const sideDig = dim === 'overworld'
      const freed = await packRoom({ shared, getInventory: () => shared.inventoryUncertain ? null : runtime.inventory(), getFeet: ctx.getFeet, drop: ctx.drop, walk: ctx.walk, why: () => ctx.hands.why?.(), cells: ctx.cells, keep: keepForPack, log: ctx.log, dig: sideDig ? require('./discard-dig').discardDigger(ctx) : null, seal: sideDig ? require('./discard-dig').discardSealer(ctx) : null })
      if (freed) { judge(...says.pack(runtime.inventory())); return freed }
    }
    if (!outbound && dim === 'overworld' && !recoverHealth && ctx.drop && !carryingMigration &&
        (capacityPending || stashPending || crowded(shared.inventoryUncertain ? null : runtime.inventory()) && !ports.threatened())) {
      // A full home must be allowed to add its next verified chest pair
      // before the mine's repeated capacity return consumes the whole tick.
      if (!inMine && !onTrip && shared.waterguardAutoBuild === true && !ports.threatened()) {
        const storage = await require('./house/waterguard-runtime').runWaterguard(ctx, { capacityOnly: true })
        if (storage) return storage
      }
      const returningToMine = record.stage === 'early' && ['early.diamond', 'early.diamond_kit', 'early.home_reserve'].includes(ledger.goal()?.key)
      const stored = onTrip ? null : await require('./mining/mine-controller').minePackRoom(ctx, { returningToMine })
      if (stored) { judge(...says.mineCargo(runtime.inventory(), capacityPending)); return stored }
      if (!ports.threatened()) {
        const stashed = onTrip ? null : await stashPackRoom(ctx, { goalKey: ledger.goal()?.key, inMine })
        if (stashed) { judge(...says.stash(runtime.inventory(), stashed.where)); return stashed }
        const packed = afloat ? null : await packRoom({ shared, getInventory: () => shared.inventoryUncertain ? null : runtime.inventory(), getFeet: ctx.getFeet, drop: ctx.drop, walk: ctx.walk, why: () => ctx.hands.why?.(), cells: ctx.cells, keep: keepForPack, log: ctx.log, dig: require('./discard-dig').discardDigger(ctx), seal: require('./discard-dig').discardSealer(ctx) })
        if (packed) { judge(...says.pack(runtime.inventory())); return packed }
      }
    }
    // Reconcile any timed-out mine placement before heal/hungry/recovery too:
    // low-health heal and hungry paths can delegate into mine work and hit
    // MINE_ACTION_UNCONFIRMED forever if they return before reconcilePlacement
    // runs (live 2026-11-27 19:27 JST, 2026-11-28 06:28 JST). Every stage mines in the overworld (gold for the nether
    // boots, diamonds for the End), so the stage is not asked.
    if (dim === 'overworld') {
      const mineGoal = ['early.home_reserve', 'early.diamond', 'early.diamond_kit'].includes(ledger.goal()?.key)
      if (mineGoal || record.recovery || record.lootRecovery || mine?.pendingAction) {
        const digging = mine?.pendingAction?.kind === 'dig'
        const reconciled = await ctx.minePorts?.reconcilePlacement?.()
        if (reconciled) {
          judge(...says.mineMend(false))
          return { phase: 'waiting', reason: digging ? '採掘先が空気になったことを受信しました。坑道の作業を続けます。' : '設置先の受信結果を確認しました。縦坑・坑道の作業を続けます。' }
        }
      }
    }
    // The wait for health: a meal, the regeneration, or the way to food (dragon-heal.js).
    if (recoverHealth && dim !== 'end') {
      // Healing is the work now: more health than at any time since the last result is a mark, a hit and a heal in turn is none.
      ledger.mark('health', 20 - Number(raw().health), 2)
      judge(...says.heal(raw().health, ctx.operations.food?.snapshot?.()?.hunger, live.recoveryAt))
      return heal({ ctx, record, dim, shared, runtime, threatened: ports.threatened, supplies, nether: stepNether, recover: recoverDragon, rest })
    }
    // The house's door lost its button and nothing to make one is carried: the plank first (house/door-button-need.js).
    const door = dim === 'overworld' && !inMine && !onTrip ? await require('./house/door-button-need').buttonNeed({ ctx, supplies }) : null
    if (door) return door
    // Hunger of 6 or less and nothing to eat: a meal or the way to food before the work (dragon-heal.js).
    const want = hungry({ ctx, record, dim, shared, runtime, threatened: ports.threatened })
    // An active flooded leak in the Waterguard (e.g. a missing dry wall block flooding the porch) is plugged with
    // carried/home cobblestone before leaving on a food search while hunger is still above starvation damage (> 0):
    // otherwise food trips from the flooded house looped without sealing the leak even at hunger 6 / health 19.1
    // (live 2026-12-04 09:03-09:15 and 09:28-09:38 JST).
    if (want === 'food' && dim === 'overworld' && !inMine && !ports.threatened() && shared.waterguardAutoBuild === true && Number(ctx.operations.food?.snapshot?.()?.hunger) > 0) {
      const leak = await require('./house/waterguard-runtime').runWaterguard(ctx, { urgentLeakOnly: true })
      if (leak) return leak
    }
    const delivering = want === 'food' && outbound && !afloat && !rest.inside() &&
      require('./stronghold/refit-iron').nearDelivery(ctx)
    if (want && !delivering) {
      judge(...says.hungry(ctx.operations.food?.snapshot?.()?.hunger, want))
      if (want !== 'food' || !outbound || afloat || rest.inside()) return feed(want, { ctx, supplies })
      // Only this step owns the preference. Recheck the stage after walking.
      ctx.fieldFishingSafe = () => !ctx.cancelled() && !rest.inside() &&
        strongholdRoom.onSurfaceTrip(record, ctx.getFeet()) && !ports.threatened()
      try { return await feed(want, { ctx, supplies }) } finally { delete ctx.fieldFishingSafe }
    }
    // Bare while the house reserve already holds iron gear (a death while it was being stocked): the recovery is opened
    // once to take it back from the partial reserve (dragon-rearm.js, dragon-recovery.js `partial`).
    if (!record.recovery && dim === 'overworld' && record.stage === 'early' && !record.early?.reserveReady && require('./dragon-rearm').rearmWanted(ctx, record)) record.recovery = { at: Date.now(), cause: 'rearm', lootChecked: true, rearm: true }
    const hadRecovery = Boolean(record.recovery)
    if (dim === 'overworld' && (record.stage === 'early' || record.stage === 'nether') && record.recovery?.gather) {
      const way = supplies.weapon()
      if (way && (way.code === 'NOT_MADE' || !ports.threatened())) { judge(...says.weapon()); return supplies.arm(way) }
    }
    // Armour carried for an empty armour slot is worn before other work (dragon-wear.js).
    if (dim === 'overworld' && ctx.shared.mineArmedEntry === true && !ports.threatened()) await require('./dragon-wear').wearCarried(ctx)
    // While actively fetching or gathering a supply item (or past the early base-building stage),
    // do not let surface side chores (saplings, base lighting, plot-tree starts) preempt the work.
    const supplyActive = Boolean(shared.mineFetch || shared.playerTree || shared.playerScaffoldDebt) ||
      (shared.activeSupply != null && now() - Number(shared.activeSupply.at ?? 0) < ACTIVE_SUPPLY_TTL_MS)
    // Saplings and bone meal by the house, so its wood grows back; before the recovery, which ran for hours while the saplings stayed in the bag (dragon-saplings.js).
    if (dim === 'overworld' && record.stage === 'early' && !inMine && !supplyActive && ctx.shared.mineArmedEntry === true && !ports.threatened()) {
      const planting = await require('./dragon-saplings').plantSaplings(ctx)
      if (planting) return planting
    }
    // A closed pocket of air in the house bed's reach is lit by day through a window, one torch each (bed-pocket-light.js):
    // a monster kept in one refused the bed every night (live 2026-12-25 12:14-14:44 JST). At every stage, before the
    // supplies' own work: it is one window and one torch.
    if (dim === 'overworld' && !inMine && !rest.inside() && !record.recovery && !record.lootRecovery && !ports.threatened()) {
      const pocket = await require('./bed-pocket-light').lightBedPockets(ctx, record)
      if (pocket) { judge('bed_pocket', 'ベッドの近くの閉じた空洞を松明で照らします', pocket.reason); return pocket }
    }
    // The surface round the house and the mine's entrance is lit until nothing there is dark (dragon-surface-light.js).
    const passingHome = shared.expeditionStarterOnly && record.early?.waterguard?.operational && !shared.playerTree && !shared.playerScaffoldDebt &&
      !record.recovery && !record.lootRecovery && (record.stage === 'early' || record.stage === 'nether')
    if (dim === 'overworld' && (record.stage === 'early' && !supplyActive || passingHome) && !inMine && !gateDig && !rest.inside() && !ports.threatened()) {
      const lighting = await require('./dragon-surface-light').lightSurface(ctx, record, { onRoute: !!(supplyActive || record.stage !== 'early') })
      if (lighting) { judge('surface_light', '地上を松明で湧き潰しします', lighting.reason); return lighting }
      if (passingHome && !recoverHealth) ctx.lightOnWay = async () => {
        if (ctx.cancelled() || ports.threatened() || shared.inventoryUncertain) return
        await require('./dragon-surface-light').lightSurface(ctx, record, { onRoute: true })
      }
    }
    const kit = !inMine && !ports.threatened() && starterKit(shared, record, runtime, ctx.getFeet?.())
    if (kit) {
      const gained = await require('./supply-drops').pickUpSupply(ctx, kit, 22)
      if (gained) return { phase: 'recovering', reason: `拠点近くで ${kit} を回収しました。` }
      shared.starterKitRetry = Date.now() + 30000
    }
    // Rebuilding the kit can start a tree itself. Finish that trunk before
    // the next recipe consumes the first log or takes us back down the shaft.
    // Recovery of dropped equipment here still has priority.
    const fellingStep = async () => {
      const logs = shared.playerTree?.logs?.length, felling = await finishTree(ctx)
      if (felling) judge(...says.tree(logs))
      return felling
    }
    if (dim === 'overworld' && !inMine && !rest.inside() && record.recovery?.rearm && record.recovery.gather &&
        record.recovery.lootChecked && record.lootRecovery?.dimension !== 'overworld' &&
        shared.playerTree?.by === 'expedition' && !ports.threatened()) {
      const felling = await fellingStep()
      if (felling) return felling
    }
    if (record.recovery || record.lootRecovery) {
      if (hadRecovery) judge(...says.recover(record))
      const recovery = await recoverDragon(ctx, record)
      if (!hadRecovery && !recovery.done) judge(...says.recover(record))
      if (!recovery.done) return { phase: 'recovering', reason: recovery.reason }
      // When recovery cleared immediately (e.g. no reserve kit stocked yet) at night, re-check nightHome before leaving the house.
      if (hadRecovery && !record.recovery && dim === 'overworld' && record.stage === 'early' && !rest.inside() && !(recoverHealth && ports.threatened())) {
        const night = await nightHome(ctx, { clock: () => runtime.travel?.()?.travelClock?.(), rest })
        if (night) { judge(...says.night(runtime.travel?.()?.travelClock?.(), nightWay(night))); return night }
      }
    }
    // Work of the starter jobs is due and the Bot is inside the mine: out by the ladder first (dragon-mine-exit.js).
    if (dim === 'overworld' && record.stage === 'early' && objectiveNow({ runtime, shared, memory: record, getFeet: ports.getFeet }).legacy === true) {
      const leaving = await leaveOwnMine(ctx)
      if (leaving) { judge(...says.mineExit(objectiveNow({ runtime, shared, memory: record, getFeet: ports.getFeet }).label)); return leaving }
    }
    // No weapon in the bag: a stone sword is made of what is carried before other work (carry-weapon.js). On the overworld
    // at every stage: at the nether stage the Bot fought with its diamond pickaxe, cobblestone and sticks carried, and
    // died among skeletons in the mine (live 2026-12-09 07:21 JST, swordHeld=false on every guard line).
    if (dim === 'overworld') {
      const way = supplies.weapon()
      // With the parts carried the sword is made even while hostiles are about: it is a moment's crafting, and the
      // fight preempts it as any other step. Waiting for a quiet moment kept the Bot unarmed among zombies (live
      // 2026-11-26 04:38-05:13 JST after the death at 04:34: 74 cobblestone, logs and a stick carried, no sword made,
      // 「被弾したため、攻撃を中断して退避します」 again and again at 10-15 health). Fetching wood still waits.
      if (way && (way.code === 'NOT_MADE' || !ports.threatened())) { judge(...says.weapon()); return supplies.arm(way) }
    }
    // A tree that was begun is cut down to its last log before other work (dragon-tree.js); a tree standing over the
    // base's plot is begun here (house/waterguard-canopy.js).
    if (dim === 'overworld' && record.stage === 'early' && !inMine && !supplyActive && !shared.playerTree && !ports.threatened()) {
      const crown = await plotTreeStep(ctx)
      if (crown) { judge(...says.tree(1)); return crown }
    }
    if (dim === 'overworld' && (shared.playerTree || shared.playerScaffoldDebt) && !ports.threatened()) {
      const felling = await fellingStep()
      if (felling) return felling
    }
    if (dim === 'overworld' && record.stage === 'nether' && !inMine && !recoverHealth && !record.recovery &&
        !record.lootRecovery && !shared.playerTree && !shared.playerScaffoldDebt && !ports.threatened()) {
      const recovered = await require('./dragon-recovery').passTools(ctx, record, now())
      if (recovered) return recovered
    }
    // An enemy that stands near without coming (a zombie in a hole, seven metres off) held the build for half an hour:
    // the build waits for it twenty seconds at a time, as the other steps do (dragon-threat-wait.js), then goes on
    // while combat answers what comes (live 2026-11-29 21:55-22:25 JST, 「付近の敵を警戒して待機中（zombie 7m）」).
    // Asked to stand somewhere else after a standstill (standstill-aside.js): before the work that stood.
    if (dim === 'overworld' && shared.standstillAside) {
      const aside = await require('./standstill-aside').standAside(ctx, { allowed: !recoverHealth && !rest.inside() && !inMine && !ports.threatened(), now })
      if (aside) return aside
    }
    const buildHeld = ports.threatened() && require('./dragon-threat-wait').threatWait(shared, 'waterguard', { fighting: runtime.combatOwns?.() === true || Date.now() - Number(shared.travelLastDamageAt ?? 0) < 10000, slot: 'dragonBuildWait' })
    if (dim === 'overworld' && shared.waterguardAutoBuild === true && !buildHeld) {
      if (record.stage === 'early' && !inMine && !ports.threatened() && !record.recovery) {
        const wool = await require('./wool-stock').starterWool(ctx)
        if (wool) return wool
      }
      // On the walk to the gate with the nether kit accepted, and past the early stage on any walk away from home, the
      // build does not call the Bot back (house/build-away.js).
      const building = await require('./house/waterguard-runtime').runWaterguard(ctx, require('./house/build-away').buildOptions(shared, { stage: record.stage, feet: ctx.getFeet?.(), death: record.lastDeath }))
      if (building) return building
    }
    const currentGoal = ledger.goal()
    if (currentGoal?.hold) {
      ledger.clearHold?.()
      currentGoal.hold = null
    }
    if (dim === 'end') {
      judge(...says.stage('end', dim))
      const result = await runDragonEndStep(ctx, record.end, opts)
      record.stage = 'end'
      return result
    }
    if (record.stage === 'end') {
      judge(...says.stage('endReturn', dim))
      if (dim !== 'overworld') return { phase: 'waiting', reason: 'エンド出撃所のある現世への復帰を待ちます。', wait: { code: 'DIMENSION' } }
      const result = endReturn ?? (record.end.returnAttempt ? await runDragonEndStep(ctx, record.end, opts) : {})
      if (result.phase === 'complete') {
        record.stage = 'complete'
        return { phase: 'completed', reason: result.reason }
      }
      return stronghold.enter(record, opts)
    }
    if (dim === 'nether' || record.stage === 'nether') {
      judge(...says.stage('nether', dim))
      const result = await stepNether(ctx)
      if (result.done && raw().dimension === 'overworld') { record.nether.finished = true; record.stage = 'stronghold'; shared.dragonGoldBoots = false }
      return result
    }
    if (dim !== 'overworld') { judge(...says.stage('dimension', dim)); return { phase: 'waiting', reason: '現在の次元を確認しています。', wait: { code: 'DIMENSION' } } }
    if (record.stage === 'stronghold') {
      judge(...says.stage('stronghold', dim))
      const result = await stronghold.step(record, opts)
      if (result.patch) Object.assign(record, result.patch)
      if (result.ready) { record.stronghold.prepared = true; record.stage = 'end' }
      return result
    }
    judge(...says.early(objectiveNow({ runtime, shared, memory: record, getFeet: ports.getFeet }), record))
    const result = await (ports.early ?? runDragonEarly)(ctx)
    if (result.done) { record.early.finished = true; record.stage = 'nether' }
    return result
  }
  const retryState = () => {
    const host = runtime.host?.(), inventory = shared.inventoryStore, chest = ports.operations?.chest?.snapshot?.()
    const night = require('../travel/night-stop').dayPhase(runtime.travel?.()?.travelClock?.())
    return {
      position: ports.getFeet?.(), terrainRevision: typeof host?.world?.revision === 'function' ? host.world.revision() : host?.world?.revision ?? null,
      inventoryRevision: JSON.stringify([inventory?.revision ?? null, Object.values(inventory?.containers?.main ?? {}).map(slot => slot.at)]),
      containerRevision: chest ? JSON.stringify([chest.window?.epoch, chest.contentsKnown, chest.slots]) : null,
      buildFree: ports.retryBuildFree?.() === true,
      priority: [ports.threatened?.() === true, ports.operations?.food?.snapshot?.()?.hunger ?? null, night.known, night.shelter, shared.inventoryUncertain === true]
    }
  }
  const expedition = createDragonExpedition({ ...ports, now, state, raw, run, legacyNeeded, retryState })
  // What a goal decided again forgets (dragon-progress.js): the pinned kit item, the home-approach rests, and the step itself.
  const progress = createProgress({ shared, ledger, now, log: ports.log, getFeet: ports.getFeet, onReset: ({ waiting = null } = {}) => {
    expedition.reconsider()
    // Only a step that has not returned for LET_GO_MS is let go: one that answers every two seconds is asked again anyway.
    const letGo = expedition.stepMs() >= LET_GO_MS && expedition.abandon('進まない遠征の1歩をやめて、状態を再確認します。') && 'step'
    // Remembered places received as gone are let go on every decision, a wait's too (goal/landmark-check.js).
    const seenNow = raw()
    const stale = require('./goal/landmark-check').staleLandmarks({ record: stepRecord, shared, dimension: seenNow?.dimension ?? null,
      scope: require('../common/world-scope').stationWorldScope(seenNow), getBlock, log: ports.log })
    if (stale.length && stepRecord && !expedition.busy()) { try { Promise.resolve(state.save(stepRecord)).catch(() => {}) } catch { /* saved by the next step */ } }
    // A wait past its limit (another owner, the night) is only looked at again; the step's choices are for work that stood.
    if (waiting) return [...stale, letGo].filter(Boolean).join('・')
    const targets = require('./goal/stall-release').releaseAndSave(stepRecord, { now, save: value => state.save(value), running: () => expedition.busy(), shared })
    const dropped = [stepRecord?.early?.gather && 'gather ' + stepRecord.early.gather.name, shared.dragonHomeWalk && 'homeWalk', shared.dragonHomeInner && 'homeInner', ...stale, ...targets, letGo].filter(Boolean)
    unpin = true
    delete shared.dragonHomeWalk; delete shared.dragonHomeInner; delete shared.activeSupply
    return dropped.join('・')
  }, onStall: ({ code = 'NO_PROGRESS' } = {}) => {
    if (ledger.goal()?.key === 'early.base_finish') {
      const handoff = require('./house/waterguard-defer').deferWaterguardOnStall(stepRecord, shared)
      if (handoff.deferred) ports.log?.('遠征: 拠点拡張（early.base_finish）の進捗が止まったため、閉じた拠点を維持したまま次の採掘・装備目標を先に進め、次回帰還時に再開します。')
    }
    void incidents.capture({ source: 'expedition', code, reason: '進捗が止まったため診断スナップショットを保存し、選択を捨てて決め直します。', stage: stepRecord?.stage ?? null })
  } })
  // The goal the expedition works toward now; null while it cannot be told (nothing received yet).
  function keyNow () {
    let record = stepRecord
    if (!record) { try { record = state.peek ? state.peek() : state.snapshot() } catch { return null } }
    if (!record || state.scope() == null) return null
    if (record.stage !== 'early') return { key: goalKey(record), record }
    const objective = objectiveNow({ runtime, shared, memory: record, getFeet: ports.getFeet })
    // No objective of its own to name (the inventory is not received, or the expedition owns the player only to
    // recover what a death left): the goal it had goes on.
    return { key: goalKey(record, objective) ?? ledger.goal()?.key ?? 'early.recover', record }
  }
  // Looked at on every tick, not after a step: a step that never returns is a stall too. While another owner has
  // the player nothing is counted and nothing is cleared: the same goal goes on when the expedition has it again.
  // What was given up on is kept over a restart (goal/durable-memory.js).
  const given = require('./goal/durable-memory').createDurableMemory({ root, shared, scope: () => state.scope(), now, log: ports.log })
  function tick () {
    const owned = expedition.tick()
    try { given.tick() } catch { /* the next tick looks again */ }
    if (!owned) return owned
    const at = keyNow()
    if (!at?.key) return owned
    const seen = raw(), armor = runtime.armor?.(), shown = expedition.status(), live = expedition.runState(), stepMs = expedition.stepMs()
    // Measured only from a received inventory and received armour; while either is open, nothing is counted as a result.
    const items = shared.inventoryUncertain || seen?.inventory?.known !== true || seen.inventory.uncertain ? null : seen.inventory.items
    const sized = armor && armor.known !== true ? null : measure({ key: at.key, items, worn: armor?.worn ?? [], reserve: reserveCounts(shared), record: at.record })
    // The night's wait comes back once a day, and has its allowance in each (goal/goal-ledger.js `round`).
    const wait = live.wait?.code === 'DAWN' ? { ...live.wait, round: dayRound(runtime.travel?.()?.travelClock?.()) } : live.wait
    progress.note(at.key, { feet: seen?.position, health: seen?.health, value: sized?.value ?? null, extras: sized?.extras ?? null, scope: ports.lifeKey?.() ?? null },
      { n: live.n, wait, reason: String(shown?.reason ?? '').replace(/。$/, '') + (live.outcome ? '・結果 ' + live.outcome.status + '/' + live.outcome.code : '') + (stepMs >= 60000 ? '・同じ1歩が ' + Math.round(stepMs / 1000) + ' 秒' : '') })
    return owned
  }
  function mineKeep (inventory) {
    if (!ports.active() || !receivedInventory(inventory)) return null
    let record = stepRecord
    if (!record) { try { record = state.peek ? state.peek() : state.snapshot() } catch { return null } }
    const building = waterguardKeep(record?.early?.waterguard)
    const buildingOnly = Object.keys(building).length ? building : null
    const branch = record?.early?.mine?.branch, request = branch?.request
    // The ore a later stage asked the mine for is kept as well (raw gold for the nether boots was banked by a
    // deposit while the boots waited on it, live 2026-12-08 17:16-17:27 JST): the stage is not asked.
    if (!request || branch.retiring ||
      !sameWorld(branch.plan?.scope, mineWorldScope(runtime.mineState?.() ?? raw()))) return buildingOnly
    const needOre = request.delivered !== true && held(inventory, request.resource) < request.targetHeld
    const producingReserve = request.delivered !== true && request.requester === 'home_reserve' && record.early.reserveReady !== true
    if (!needOre && !branch.segmentTask && !branch.vein && !producingReserve) return buildingOnly
    const layer = branch.segmentTask?.layer ?? branch.vein?.layer ?? request.layer
    const supplies = constructionSupplies(branch.plan, layer, {
      inventory, getBlock: p => getBlock(p.x, p.y, p.z), refillCobblestone: branch.refillCobblestone === true, built: builtWork(branch), branch
    })
    return waterguardKeep(record?.early?.waterguard, { ...supplies, [request.resource]: request.targetHeld })
  }
  // The early objective as it reads now, for whoever names the owner in the log; null outside the early stage.
  const objective = () => { const record = keyNow()?.record; return record?.stage === 'early' ? objectiveNow({ runtime, shared, memory: record, getFeet: ports.getFeet }) : null }
  const inMine = () => {
    let record = stepRecord
    if (!record) { try { record = state.peek ? state.peek() : null } catch { record = null } }
    // The early-job handoff above is stage-specific. Spatial guards and
    // the restart watch need actual occupancy on later refit trips too.
    if (!record || raw()?.dimension !== 'overworld') return false
    return require('./mining/mine-location').insideAnyMine({
      runtime, shared, getBlock, getFeet: ports.getFeet ?? (() => raw()?.position)
    }, record)
  }
  // What a standstill is answered with (standstill-response.js); each says whether it did anything.
  const standstill = {
    // The wait a step was left in is dropped (dragon-retry.js); a step that runs is not touched by it.
    look: () => { if (!expedition.owns()) return false; expedition.reconsider(); return true },
    decide: report => {
      if (!expedition.owns()) return false
      const ok = progress.decideNow(String(report?.elapsedSec ?? '?') + ' 秒')
      if (ok && ledger.goal()?.key === 'early.base_finish' && (ledger.goal()?.decisions ?? 0) >= 3) {
        const handoff = require('./house/waterguard-defer').deferWaterguardOnStall(stepRecord, shared)
        if (handoff.deferred) ports.log?.('遠征: 拠点拡張（early.base_finish）で立ち止まりが重なったため、閉じた拠点を維持したまま次の採掘・装備目標を先に進めます。')
      }
      return ok
    },
    capture: report => { void incidents.capture({ source: 'standstill', code: 'STANDSTILL', reason: String(report?.reason ?? ''), stage: stepRecord?.stage ?? null, extra: { cause: report?.cause ?? null, ops: report?.ops ?? null, seconds: report?.elapsedSec ?? null, run: expedition.runState() } }); return true },
    aside: (report, turn) => expedition.owns() && raw()?.dimension === 'overworld' && require('./standstill-aside').request(shared, { turn, reason: report?.reason, now }),
    // A wait on purpose where the Bot stands (the night under cover, the covered pit while health comes back).
    deliberate: () => expedition.runState().wait?.code === 'DAWN' || require('./dragon-rest-pit').owned(shared) ||
      !!shared.travelNight?.cover && shared.travelNight.reason === 'night' &&
      require('../travel/night-stop').inPit(shared.travelNight.cover, ports.getFeet?.())
  }
  // A long trip at dusk asks whether it ends where it stands instead of digging its own night pit (dragon-night.js
  // `nightYield`, through mode-runtime.js `shared.travelNightYield`).
  const tripNight = () => {
    let record = stepRecord
    if (!record) { try { record = state.peek ? state.peek() : state.snapshot() } catch { return null } }
    return nightYield({ record, runtime, shared, feet: ports.getFeet?.() ?? null, getBlock, now: now() })
  }
  return { ...expedition, tick, record: state.record, goal, mineKeep, objective, inMine, standstill, tripNight }
}
module.exports = { createDragonRuntime }
