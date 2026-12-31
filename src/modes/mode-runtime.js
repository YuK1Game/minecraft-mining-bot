'use strict'

// Wires the modes into the runtime's operations: adds operations.mode and makes
// a quarry start or resume refuse while player mode is selected. `runtime` holds
// functions that read the runtime's current bindings (host, autonomy, holds).
const path = require('node:path')
const { isMode, startRefusal } = require('./bot-mode')
const { modeFile, loadModeSync, saveMode } = require('./mode-store')
const { createModeControl } = require('./mode-control')
const { createPlayerMode, OBJECTIVE } = require('./player-mode')
const { createPlayerRecovery } = require('./player-recovery')
const { createPlayerShelter } = require('./player-shelter')
const { openLid } = require('../travel/pit-tool')
const { createDefenseWalks } = require('./defense-walks')
const { knownUnreachable } = require('../combat/threat-reachability')
const { walkableCells } = require('./player-drops')
const { createCombatExposure } = require('../combat/combat-exposure')
const { createPlayerScaffold } = require('./player-scaffold')
const { createScaffoldPorts } = require('./player-scaffold-ports')
const { riseToSky } = require('./player-rise')
const { recordedFloors } = require('./player-tunnel-exit')
const { underCover } = require('./player-surface')
const { boxedIn, stepOut } = require('./player-pit')
const { settle, offCentre, offGrid } = require('./player-settle')
const { openDoor } = require('./house/house-door')
const { toEntrance } = require('./house/house-entry')
const { leaveHouse } = require('./house/house-exit')
const { createBuildWalk } = require('./player-build-walk')
const { createPlayerTorch } = require('./player-torch')
const { createTorchPorts } = require('./player-torch-ports')
const { createPlayerStorage } = require('./player-storage')
const { chestBuildHeld } = require('./chest-build-held')
const { createStoragePorts } = require('./player-storage-ports')
const { stationWorldScope, supplyScope } = require('../common/world-scope')
const { nextObjective } = require('./player-goal')
const { guardDragonOperations } = require('./dragon-ports')
const { createDragonRuntime } = require('./dragon-runtime')
const { createMinePorts } = require('./mining/mine-ports')
const { expeditionTrip } = require('./dragon-trip')
const { pruneTunnelFloors } = require('./player-floor-prune')
const { noteDamage } = require('./damage-note')
const { createGroundRefresh } = require('../movement/ground-refresh')
const { playFile, createPlayerResume } = require('./player-resume')
const { createPlayerBase, baseFile, loadBaseSync } = require('./player-base')
const { returnFile, loadReturnSync } = require('./return/return-goal')
const { inside: insideHouse } = require('./house/house-exit')
const { createHouseWool } = require('./house/house-wool')
const { createHouseSand } = require('./house/house-sand')
const { createPlayerFood, hasFood } = require('./player-food')
const { createPlayerWater } = require('./player-water')
const { dryStart } = require('./travel-dry-start')
const { departPlayer } = require('./player-departure')
const { createIslandStart } = require('./island-start')
const { createHouseBuild, houseFile, houseDoc, loadHouseSync } = require('./house/house-build')
const { createHousePorts } = require('./house/house-ports')
const { chestOf, bedOf, setSpawn } = require('./house/house-spawn')
const { writeDurableJson } = require('../common/durable-json')
const { createScheduler } = require('../common/runtime-scheduler')
const { createWorkDispatcher, readSpatialContext } = require('./work-dispatcher')
const { createIncidentRecorder } = require('./incident-snapshot')
const { createFieldChestLedger, fieldChestsFile } = require('./player-field-chests')
const { createStandstillWatch } = require('./standstill-watch')
const { createStandstillResponse, createStandstillStats } = require('./standstill-response')
const { lifeKey: readLifeKey } = require('../common/life-key')

function attachModeOperations (operations, runtime, { root = path.resolve(__dirname, '..', '..') } = {}) {
  const shared = runtime.host().shared, file = modeFile(root), log = (...args) => runtime.host().log(...args)
  // First runtime of this process: `npm run auto` means player mode, otherwise the saved choice.
  if (!isMode(shared.botMode)) shared.botMode = shared.autoWanted === true ? 'player' : loadModeSync(file)
  // Raw meat on its way to the furnace is not eaten by any meal path (raw-meat-keep.js).
  require('./raw-meat-keep').wire(() => runtime.food?.(), () => shared, () => shared.inventoryUncertain ? null : runtime.inventory?.()?.items ?? null)
  const resume = createPlayerResume({ file: playFile(root), shared, getMode: () => shared.botMode, log })
  resume.restore()
  const quarry = operations.quarry
  // The modes start and stop the autonomy through these. Anyone else (the /stop
  // and /agent commands, the local API) goes through operations.agent, where a
  // stop also means "the player stops playing".
  let expedition
  const inner = operations.agent, agent = { start: options => { if (expedition?.owns()) { expedition.tick(); return agentStatus() } if (flee.status().active) throw Error('敵から離れている間は始めません。'); return inner.start(aimed(options)) }, stop: reason => inner.stop(reason) }
  // In player mode every start plays for the next goal (player-goal.js).
  let aim = null
  const aimed = options => {
    if (control.get() !== 'player') return options
    const next = nextObjective(options, shared.inventoryUncertain ? null : runtime.raw().inventory)
    if (next?.diamondCount > 1 && next.diamondCount !== aim) log(`プレイヤーモード: 次の目標はダイヤモンド ${next.diamondCount} 個です`)
    aim = next?.diamondCount ?? aim
    return next
  }
  operations.agent = { ...inner, start: options => { if (control.get() === 'player') shared.playerWanted = true; return agent.start(options) }, stop: reason => { shared.playerWanted = false; cancelExpedition(); recovery.cancel(); base.cancel('MANUAL_STOP'); return inner.stop(reason) } }
  const agentStatus = () => runtime.autonomy()?.snapshot() ?? { running: false }
  const disposed = () => runtime.disposed?.() === true
  const idle = () => { const value = agentStatus(); return value.running !== true && value.busy !== true && value.actionActive !== true }
  const control = createModeControl({
    shared, save: mode => saveMode(file, mode), log,
    getQuarryStatus: () => quarry.status(), getAgentStatus: () => expedition?.busy() || expedition?.owns() || recovery.status().active || shelter.status().active || flee.status().active || cover.status().active || scaffold.status().active || torch.status().active || storage.status().active || base.status().active || wool.status().active || sand.status().active || food.status().active || water.status().active || house.status().active ? { running: true } : agentStatus(),
    isBusy: () => runtime.chunkMoveHeld() || runtime.manualChestStorage()?.isBusy() === true || runtime.resetHeld()
  })
  // Where the Bot is: the working position. The last received position can be
  // minutes old on this Realm (live 2026-11-15 21:24-21:42 JST: every walk
  // looked like "got nowhere", so the search turned 60 degrees each time and
  // circled a hexagon around the stale point).
  // A hostile near enough to stop a side job (storage, food, house...), and who it is (work-danger.js).
  const dangerOf = require('./work-danger').createWorkDanger({ health: () => runtime.raw()?.health, where: () => where(), hostiles: () => runtime.hostiles(), nearest: () => runtime.nearestHostile(), unreachable: actor => knownUnreachable({ ...runtime.raw(), position: where() }, actor), world: () => runtime.host().world })
  const danger = dangerOf.near
  const where = () => { const position = runtime.position?.(); return position && [position.x, position.y, position.z].every(Number.isFinite) ? position : runtime.raw().position ?? null }
  // Ordinary walking, mining, placement and the pillar step, shared by the scaffold and the climb out of a tunnel.
  const buildHands = (done, actions = operations) => {
    const house = createHousePorts({ operations: actions, disposed: done, memory: shared.playerChestMemory ??= { seen: new Map() }, getBlock: (x, y, z) => runtime.host().world.getBlock(x, y, z), getInventory: () => shared.inventoryUncertain ? null : runtime.inventory() })
    const hands = createScaffoldPorts({
    operations: actions, disposed: done, log, pillarStep: (step, settings) => runtime.pillarStep(step, settings), noteScaffold: (at, name) => shared.scaffoldLedger?.note(at, name),
    getScope: () => {
      const state = runtime.raw(), host = runtime.host()
      // Host keeps its received lifecycle separate from the raw packet state.
      // A missing/stale counter cannot make a failure current for another life.
      if (typeof host.getLife !== 'function') return supplyScope(state)
      const life = host.getLife()
      return life && life.connectionId === state.connectionId ? supplyScope({ ...state, lifecycle: life }) : null
    },
    getBlock: (x, y, z) => runtime.host().world.getBlock(x, y, z), getInventory: () => shared.inventoryUncertain ? null : runtime.inventory(), getMotion: () => runtime.motion(), getHealth: () => runtime.raw().health, getHeld: () => runtime.raw().heldItem,
    getFeet: () => { const position = where(); return position ? { x: position.x, y: position.y - 1.62, z: position.z } : null }
    })
    // Standing in water, every ordinary walk and approach is refused at once (「Water prediction is experimental and
    // disabled」): the torch round and the Waterguard's door-enter retried from the base's 2×2 pool every 2 s for half an
    // hour (live 2026-12-03 22:46-23:15 JST, feet (15318.5, 72.2, 11514.3), the shore one step east). Out onto the
    // nearest ledge first (player-water.js), then the walk asked for.
    const wetAt = at => { try { return !!at && require('./player-water').wet((x, y, z) => runtime.host().world.getBlock(x, y, z), at) } catch { return false } }
    const dryFirst = async target => {
      let exit = null
      try { exit = water } catch { return }
      // Inside the enclosed Waterguard porch there is no reachable dry ledge over its cobblestone walls and iron doors;
      // water.exit() can only fail all 8 ledges synchronously (live 2026-12-04 14:22-14:32 JST). Door crossings handle porch water.
      try {
        const origin = routedHouse()?.origin, here = hands.feet()
        if (origin && here && require('./house/waterguard-blueprint').isWaterguardOrigin(origin)) {
          const { waterguardInside, waterguardRoom } = require('./house/waterguard-access')
          if (waterguardInside(origin, here) && !waterguardRoom(origin, here) && here.y < origin.y + 4) return
        }
      } catch {}
      if (done() || !exit?.needed?.() || wetAt(target)) return
      try { await exit.exit(() => done()) } catch { /* the walk below reports its own refusal */ }
    }
    return { ...hands, house, useBlock: house.useBlock,
      walk: async (target, ...rest) => { if (rest[0]?.allowWater !== true) await dryFirst(target); return hands.walk(target, ...rest) },
      approach: async (target, ...rest) => { await dryFirst(target); return hands.approach(target, ...rest) } }
  }
  const hands = buildHands(disposed)
  const routedHouse = () => require('./house/waterguard-home-access').routingHouse({ shared, getBlock: (x, y, z) => runtime.host().world.getBlock(x, y, z) })
  // The starter house read as built: the way out of a pit never cuts it (safety/house-protection.js).
  const protectedHouse = () => ({ ...shared.playerHouse, protectedOrigins: [...(shared.playerHouse?.protectedOrigins ?? []), ...(shared.playerWaterguard?.origin ? [shared.playerWaterguard.origin] : [])] })
  const houseBuilt = require('../safety/house-protection').createHouseProtection(protectedHouse)
  const buildWalk = createBuildWalk({ hands, getHouse: protectedHouse, log })
  const houseWayOut = (target, done) => buildWalk(target, { done, aborted: disposed })
  const leaveIsland = createIslandStart({ getBlock: (x, y, z) => runtime.host().world.getBlock(x, y, z), getFeet: () => { const position = where(); return position ? { x: position.x, y: position.y - 1.62, z: position.z } : null }, walkable: feet => walkableCells({ x: feet.x, y: feet.y + 1.62, z: feet.z }, (x, y, z) => runtime.host().world.getBlock(x, y, z)), openSky: () => !underCover((x, y, z) => runtime.host().world.getBlock(x, y, z), where()), skyAt: cell => !insideHouse(routedHouse()?.origin, cell) && !underCover((x, y, z) => runtime.host().world.getBlock(x, y, z), { x: cell.x + 0.5, y: cell.y + 1.62, z: cell.z + 0.5 }), build: (target, done) => houseWayOut(target, done), log })
  // A long trip from inside the starter house first walks out through its door (house/house-exit.js).
  // Still in the water after the exit: the land trip is not started (it only fails leg after leg from there).
  const landing = { scope: () => lifeKey(), confirmedDry: () => water.confirmedDry(),
    confirmStand: cancelled => require('./player-departure').confirmDeparture({ runtime, getBlock, getFeet: feetNow, cancelled }) }
  const travelTo = (input, { aborted: cancelled = () => false } = {}) => {
    const aborted = () => cancelled() || disposed() || shared.botMode !== 'player' || shared.playerWanted !== true
    const check = () => { if (aborted()) throw Object.assign(new Error('長距離移動を中断しました。'), { code: 'LONG_TRAVEL_CANCELLED' }) }
    return departPlayer({
      input, aborted, landing, canPack: () => runtime.raw().health > 10 && !danger() && !hungryWithoutFood() && !flee.status().active && !shelter.status().active && !water.needed(),
      pack: () => operations.playerWorkstations?.recoverNearby(),
      leave: async () => {
        try { await require('./house/crossing-origin').reconcileCrossingOrigin(runtime, { log }) } catch {}
        check()
        return leaveHouse({ house: routedHouse(), getFeet: feetNow, getBlock: (x, y, z) => runtime.host().world.getBlock(x, y, z), walk: (target, options) => { check(); return options ? hands.walk(target, options) : hands.walk(target) }, door: options => { check(); return houseDoor(options) }, why: () => hands.why(), build: houseWayOut, log })
      },
      stillInside: () => insideHouse(routedHouse()?.origin, feetNow()),
      dry: () => dryStart({ needed: () => water.needed(), exit: () => { check(); return water.exit(() => aborted() || flee.status().active || shelter.status().active) }, ready: () => aborted() || idle(), log }),
      waterNeeded: () => water.needed(), travel: (value, options) => quarry.travelTo(value, options),
      ground: () => { check(); return leaveIsland(input?.destination ?? input ?? null) }
    })
  }
  // Out of a tunnel to the open sky, shared by the recovery and the base trip.
  async function climbUp (aborted, options = {}) {
    const opts = options && typeof options === 'object' ? options : {}
    for (let i = 0; i < 50 && !aborted() && !idle(); i++) await new Promise(resolve => setTimeout(resolve, 200))
    const stop = () => aborted() || flee.status().active || shelter.status().active
    if (opts.pitCover) return require('./player-climb').climbOut({ ports: hands, log, aborted: stop, pitCover: opts.pitCover })
    // The tunnel it dug itself on foot, a walk to the open sky, or straight up (player-rise.js).
    return riseToSky({ ports: hands, floors: recordedFloors(shared, runtime.raw()), log, aborted: stop, sky: () => !underCover((x, y, z) => runtime.host().world.getBlock(x, y, z), where()), build: createBuildWalk({ hands, getHouse: protectedHouse, log }), dry: () => water.needed() ? water.exit(stop) : null, force: opts.force === true, minY: opts.minY })
  }
  // The keeper of the house: observed damage starts the repair, a repair out of time is held (house/house-damage.js).
  const houseDamage = require('./house/house-damage').createHouseDamage({ shared, getBlock: (x, y, z) => runtime.host().world.getBlock(x, y, z), getFeet: () => feetNow(), getInventory: () => shared.inventoryUncertain ? null : runtime.inventory(), dimension: () => runtime.raw().dimension, scope: () => lifeKey(), building: () => house.status().active === true, save: house => writeDurableJson(houseFile(root), houseDoc(house)), log })
  // The long trip's own way on when no walk leads on (travel/travel-detour.js): lent only while the play mode plays.
  const tripDetour = require('../travel/travel-detour').createTravelDetour({ getFeet: () => feetNow(), getBlock: (x, y, z) => runtime.host().world.getBlock(x, y, z), covered: () => underCover((x, y, z) => runtime.host().world.getBlock(x, y, z), where()), climb: aborted => climbUp(aborted), wet: () => water.needed(), dryConfirmed: () => water.confirmedDry(), dry: aborted => water.exit(aborted), onWet: () => { shared.waterTroubleAt = Date.now() }, build: (target, options) => createBuildWalk({ hands, getHouse: protectedHouse, log })(target, options), log })
  shared.travelDetour = (destination, { signal } = {}) => disposed() || control.get() !== 'player' || shared.playerWanted !== true ? null : tripDetour(destination, { aborted: () => signal?.aborted === true || disposed() || shared.playerWanted !== true })
  // One memory of failed climbs for every expedition step (dragon-rise.js).
  const tripRise = require('./dragon-rise').createTripRise({ covered: () => underCover((x, y, z) => runtime.host().world.getBlock(x, y, z), where()), coverDepth: () => require('./player-surface').coverDepth((x, y, z) => runtime.host().world.getBlock(x, y, z), where()), getFeet: () => feetNow(), log, goal: () => expedition?.goal ?? null })
  const recovery = createPlayerRecovery({
    getMode: control.get, shared, log, disposed, held: () => !!shared.travelNight?.cover,
    agent: { objective: OBJECTIVE, start: options => agent.start(options), stop: reason => agent.stop(reason), running: () => agentStatus().running === true },
    travel: { to: travelTo, status: () => quarry.travelStatus(), cancel: () => quarry.cancelTravel() },
    getBlock: (x, y, z) => runtime.host().world.getBlock(x, y, z), getPosition: where,
    prey: () => operations.foraging?.snapshot()?.target?.position ?? null,
    water: {
      needed: () => water.needed(),
      exit: async aborted => { for (let i = 0; i < 50 && !aborted() && !idle(); i++) await new Promise(resolve => setTimeout(resolve, 200)); return water.exit(() => aborted() || flee.status().active || shelter.status().active) }
    },
    pit: {
      boxed: () => boxedIn((x, y, z) => runtime.host().world.getBlock(x, y, z), where()),
      out: async aborted => {
        for (let i = 0; i < 50 && !aborted() && !idle(); i++) await new Promise(resolve => setTimeout(resolve, 200))
        return stepOut({ ports: { ...hands, block: (x, y, z) => houseBuilt(hands.block(x, y, z), x, y, z) }, getBlock: (x, y, z) => runtime.host().world.getBlock(x, y, z), log, aborted: () => aborted() || flee.status().active || shelter.status().active })
      }
    },
    settle: {
      needed: () => !!offCentre((x, y, z) => runtime.host().world.getBlock(x, y, z), hands.feet()) || offGrid(hands.feet()),
      run: async aborted => {
        for (let i = 0; i < 50 && !aborted() && !idle(); i++) await new Promise(resolve => setTimeout(resolve, 200))
        return settle({ ports: hands, aborted: () => aborted() || flee.status().active || shelter.status().active })
      }
    },
    climb: aborted => climbUp(aborted)
  })
  // The runtime restarts a finished run from shared.autoOptions without passing
  // through the starts above (real Realm 2026-11-16 08:11-08:34 JST: with one
  // diamond held, 3,510 runs started and completed at once): the goal there is
  // kept current, with every progress snapshot and every two seconds.
  const keepAim = () => {
    const options = shared.autoOptions
    if (control.get() !== 'player' || options?.objective !== 'diamond') return
    const next = aimed(options).diamondCount
    if (Number.isSafeInteger(next) && next !== options.diamondCount) options.diamondCount = next
  }
  shared.onAutonomyProgress = snapshot => { if (expedition?.owns()) return; keepAim(); return recovery.onProgress(snapshot) }
  let lidSaid = null
  const hunger = () => { const value = shared.vitals?.hunger; return Number.isFinite(value) ? value : Number.isFinite(value?.value) ? value.value : null }
  const bypass = async (pit, dayTime, stopped = () => false) => {
    const cancelled = () => disposed() || stopped() || control.get() !== 'player' || !shared.playerWanted ||
      shared.travelNight !== pit || shared.inventoryUncertain || runtime.combatOwns?.() || runtime.raw().dimension !== 'overworld'
    if (cancelled() || !(dayTime >= 1200 && dayTime < 10000)) return false
    return require('./pit-bypass').advance(pit, {
      hands, log, block: (x, y, z) => houseBuilt(getBlock(x, y, z), x, y, z),
      hostiles: () => runtime.hostiles(), cancelled, dayTime,
      armed: () => {
        const armor = runtime.armor?.(), bag = runtime.inventory()
        return armor?.known && armor.worn?.filter(i => /(?:iron|diamond|netherite)_(helmet|chestplate|leggings|boots)$/.test(i.name)).length === 4 &&
          bag?.known && !bag.uncertain && bag.items.some(i => i.count > 0 && /:(iron|diamond|netherite)_sword$/.test(i.name) && i.durabilityRemaining > 12)
      }
    })
  }
  shared.playerPitBypass = bypass
  runtime.onDispose?.(() => { if (shared.playerPitBypass === bypass) delete shared.playerPitBypass })
  const shelter = createPlayerShelter({
    getMode: control.get, shared, log, disposed, recovery,
    agent: { objective: OBJECTIVE, start: options => agent.start(options), stop: reason => agent.stop(reason), running: () => agentStatus().running === true, settled: () => { const value = agentStatus(); return value.running !== true && value.busy !== true && value.actionActive !== true } },
    getClock: () => runtime.travel().travelClock(), getVitals: () => ({ health: runtime.raw().health, hunger: hunger() }),
    hostileDistance: () => runtime.nearestHostile(), travelBusy: () => quarry.travelStatus().busy === true,
    dig: () => runtime.travel().travelNightPit(),
    atExit: (lid, time) => {
      const danger = require('../travel/night-stop').exitThreat(lid, runtime.hostiles?.(), getBlock, time)
      if (danger) return danger
      if (shared.travelNight?.bypass?.lid === lid) {
        if (!require('../travel/night-stop').inPit(lid, feetNow())) return '横穴の中で出口の位置を確認しています。'
        if (!require('./pit-bypass').clear(getBlock, lid)) return '頭上を開けられる別の出口を探しています。'
      }
      return null
    },
    bypass,
    prepare: (pit, activity) => {
      if (!shared.expeditionStarterOnly || runtime.raw().dimension !== 'overworld') return
      const cancelled = () => disposed() || !shared.playerWanted || shared.inventoryUncertain || runtime.combatOwns?.() || runtime.raw().dimension !== 'overworld' ||
        !require('../travel/night-stop').dayPhase(runtime.travel().travelClock()).shelter
      const tools = {
        getBlock: (x, y, z) => houseBuilt(getBlock(x, y, z), x, y, z), inventory: chestPack, feet: feetNow, cancelled,
        mine: hands.mine, craft: hands.house.craft, place: storagePorts.place, recover: at => operations.playerWorkstations?.recoverAt(at), log
      }
      if (!shared.playerHouse?.origin) return require('./pit-tools').prepareTools(pit, tools)
      if (!(runtime.raw().health >= 14) || !Number.isFinite(hunger()) || hunger() < 14) return
      return require('./pit-meals').prepareMeals(pit, {
        ...tools, activity, origin: shared.playerHouse.origin, smelt: hands.house.smelt,
        time: require('../travel/night-stop').dayPhase(runtime.travel().travelClock()).dayTime
      })
    },
    // The cover is mined with its pickaxe in the hand (by hand when there is none) and counts once the received block
    // is air (travel/pit-tool.js `openLid`). A refusal is said once for each lid and reason.
    climb: cover => require('./pit-tools').refillPit(cover, hands, () => disposed() || !shared.playerWanted || runtime.combatOwns?.() || runtime.raw()?.dimension !== 'overworld'),
    uncover: async cover => {
      const opened = await openLid(cover, { getBlock, items: () => shared.inventoryUncertain ? [] : runtime.inventory()?.items ?? [], hand: () => runtime.raw().heldItem ?? null, equip: slot => operations.inventory.equip(slot), start: cells => operations.mining.start(cells), cancelled: disposed })
      const said = opened.ok ? null : `${cover.x},${cover.y},${cover.z} ${opened.refused ?? opened.reason}`
      if (said && said !== lidSaid) log(`プレイヤーモード: 穴のふたを開けられません（${said}）`)
      lidSaid = said
      return opened.ok === true
    }
  })
  // The flee and the cover, and who holds the input near enemies (defense-walks.js, control-owner.js).
  const { owner, flee, cover } = createDefenseWalks({
    shared, getMode: control.get, log, disposed, runtime, agent, agentStatus, quarry, where, hunger: () => hunger(), expedition: () => expedition, cancelExpedition: () => cancelExpedition(),
    hands: lease => buildHands(() => disposed() || !lease.live(), lease.guard(operations)), stopMotion: reason => operations.movement.stop(reason), scope: () => lifeKey(), unreachable: knownUnreachable,
    exposure: options => createCombatExposure({ world: runtime.host().world, entities: {}, scopeOf: () => null, ...options }),
    cells: position => walkableCells(position, (x, y, z) => runtime.host().world.getBlock(x, y, z)).values(),
    blocked: () => shelter.status().active || scaffold.status().active
  })
  // Logs out of reach: a dirt pillar in the trunk's place, taken down again afterwards.
  const scaffold = createPlayerScaffold({
    getMode: control.get, shared, log, disposed,
    agent: { objective: OBJECTIVE, start: options => agent.start(options), stop: reason => agent.stop(reason), settled: () => { const value = agentStatus(); return value.running !== true && value.busy !== true && value.actionActive !== true } },
    blocked: () => recovery.status().active || shelter.status().active || flee.status().active || cover.status().active || house.status().active || quarry.travelStatus().busy === true,
    ports: hands
  })
  // Underground, a torch every eight blocks (player-torch.js).
  // The finished house's door, opened by an ordinary click before going in (house/house-door.js).
  const houseDoor = (options = {}) => routedHouse()?.origin ? openDoor({ origin: routedHouse().origin, getBlock: (x, y, z) => runtime.host().world.getBlock(x, y, z), useDoor: target => operations.interactions.useDoor(target), useBlock: hands.useBlock, ladderMove: request => runtime.mineLadderMove(request), reconcileOrigin: () => require('./house/crossing-origin').reconcileCrossingOrigin(runtime, { log }), aborted: disposed, ...options, walk: (target, walkOptions) => walkOptions ? hands.walk(target, walkOptions) : hands.walk(target), getFeet: feetNow, reach: () => toEntrance({ origin: routedHouse().origin, getBlock: (x, y, z) => runtime.host().world.getBlock(x, y, z), getFeet: feetNow, hands, build: buildWalk, aborted: disposed }), log }) : Promise.resolve(true)
  const feetNow = () => { const position = where(); return position ? { x: position.x, y: position.y - 1.62, z: position.z } : null }
  const torch = createPlayerTorch({
    getMode: control.get, shared, log, disposed, getFeet: feetNow,
    getHouseOrigin: () => shared.playerHouse?.origin ?? null,
    getClock: () => { try { return runtime.travel?.()?.travelClock?.() ?? null } catch { return null } },
    getBlock: (x, y, z) => runtime.host().world.getBlock(x, y, z), getInventory: () => shared.inventoryUncertain ? null : runtime.inventory(),
    agent: { objective: OBJECTIVE, start: options => agent.start(options), stop: reason => agent.stop(reason), running: () => agentStatus().running === true, settled: idle },
    blocked: () => recovery.status().active || shelter.status().active || flee.status().active || cover.status().active || scaffold.status().active || house.status().active || quarry.travelStatus().busy === true || danger(),
    hands: createTorchPorts({ operations, disposed, getBlock: (x, y, z) => runtime.host().world.getBlock(x, y, z), getInventory: () => shared.inventoryUncertain ? null : runtime.inventory() })
  })
  const fieldChests = createFieldChestLedger({
    shared, file: fieldChestsFile(root), write: writeDurableJson,
    worldScope: () => stationWorldScope(runtime.raw()), getBase: () => shared.playerBase ?? null, log
  })
  // A full inventory goes into a large chest beside the Bot (player-storage.js).
  // The chest work reads its inventory as the chest operation does: not received while a main slot is missing (chest-pack.js).
  // The branch mine is entered only with a weapon carried (mine-controller.js MINE_UNARMED).
  shared.mineArmedEntry = true
  // Diamonds before the house reserve (dragon-early.js; user 2026-11-29 05:09 JST).
  shared.playerDiamondFirst = true
  // Production player mode always builds the semantic JSON. The legacy jobs
  // still make the first tools; construction belongs to the expedition owner.
  shared.waterguardAutoBuild = true
  shared.expeditionStarterOnly = true
  // The received chest contents are kept per server in .local/chest-index/ and read back after a restart.
  require('./player-chest-index').attachChestIndex({ memory: shared.playerChestMemory ??= { seen: new Map() }, root, state: () => runtime.raw(), getBlock: (x, y, z) => runtime.host().world.getBlock(x, y, z), pairAt: typeof operations.interactions?.chestPair === 'function' ? at => operations.interactions.chestPair(at) : null, log })
  // Every temporary block the Bot stacks on its way, per server in .local/scaffold-ledger/; the finished build takes them back.
  shared.scaffoldLedger = require('./scaffold-ledger').createScaffoldLedger({ root, state: () => runtime.raw(), log })
  const chestPack = require('./chest-pack').createChestPack({ uncertain: () => !!shared.inventoryUncertain, rawItem: slot => runtime.mainSlot(slot), inventory: () => runtime.inventory() })
  const storagePorts = createStoragePorts({ operations, disposed, held: () => runtime.combatOwns?.() === true, getFeet: feetNow, getBlock: (x, y, z) => runtime.host().world.getBlock(x, y, z), getInventory: chestPack, memory: shared.playerChestMemory ??= { seen: new Map() } })
  // Every door crossing (furnace, chests, build, mode) puts back a knocked-off button with these hands (door-button-fix.js).
  const buttons = require('./house/door-button-fix')
  buttons.setButtonFixer(step => disposed() ? false : buttons.createButtonFix({
    operations, getBlock: (x, y, z) => runtime.host().world.getBlock(x, y, z),
    getInventory: chestPack, craftSmall: storagePorts.craftSmall, log
  })(step), runtime.onDispose)
  const storage = createPlayerStorage({
    file: path.join(root, '.local', 'player-chest-pairs.json'), write: writeDurableJson, worldScope: () => stationWorldScope(runtime.raw()),
    fieldChests,
    getMode: control.get, shared, log, disposed, getFeet: feetNow, mine: async cell => (await hands.pick(cell)) && hands.mine(cell), dig: cell => hands.dig(cell), why: () => hands.why(), walk: target => hands.walk(target), cells: () => { const at = where(); return at ? walkableCells(at, (x, y, z) => runtime.host().world.getBlock(x, y, z)) : null },
    getBlock: (x, y, z) => runtime.host().world.getBlock(x, y, z), getInventory: chestPack,
    agent: { objective: OBJECTIVE, start: options => agent.start(options), stop: reason => agent.stop(reason), settled: idle },
    blocked: () => recovery.status().active || shelter.status().active || flee.status().active || cover.status().active || scaffold.status().active || torch.status().active || base.status().active || wool.status().active || sand.status().active || food.status().active || water.status().active || house.status().active || quarry.travelStatus().busy === true || danger(),
    hands: storagePorts
  })
  // A base on the surface: spare diamonds and valuables go into its large chest (player-base.js).
  if (shared.playerBase === undefined) shared.playerBase = loadBaseSync(baseFile(root))
  // The return goal and its failure memory outlive a restart (return/return-goal.js).
  if (shared.playerReturn === undefined) { const saved = loadReturnSync(returnFile(root)); shared.playerReturn = saved.goal; shared.playerReturnFailures = saved.failures }
  const jobs = () => recovery.status().active || shelter.status().active || flee.status().active || cover.status().active || scaffold.status().active || torch.status().active || storage.status().active || wool.status().active || sand.status().active || food.status().active || water.status().active || house.status().active
  // Who holds the controls ahead of the return: a fight, a meal, or one of the jobs above.
  const eating = () => { try { return operations.food?.snapshot?.()?.busy === true } catch { return false } }
  const ahead = () => flee.status().active ? '敵から離れる' : cover.status().active ? '射線から外れる' : shelter.status().active ? '避難' : runtime.combatOwns?.() === true ? '戦闘' : eating() ? '食事' : jobs() ? 'ほかの作業' : null
  const base = createPlayerBase({
    getMode: control.get, shared, log, disposed, getFeet: feetNow, getPosition: where, file: baseFile(root), returnFile: returnFile(root), getWorn: () => { try { return runtime.armor?.() ?? null } catch { return null } },
    getBlock: (x, y, z) => runtime.host().world.getBlock(x, y, z), getInventory: chestPack,
    getMineKeep: inventory => expedition?.mineKeep(inventory),
    agent: { objective: OBJECTIVE, start: options => agent.start(options), stop: reason => agent.stop(reason), settled: idle, running: () => agentStatus().running === true || shared.autoWanted === true },
    hands: storagePorts, pendingChest: at => storage.pendingChest(at), chest: options => storage.chest(options), porch: () => require('./house/waterguard-home').basePorch(routedHouse()?.origin), canBuild: () => !!shared.playerHouse?.origin && shared.playerHouse.origin.blueprint !== 'waterguard-storage-rooftop' && require('./house/house-repair').houseDuty(shared.playerHouse) === null && storage.canMakeChest(), buildHeld: () => shared.playerHouse?.origin?.blueprint === 'waterguard-storage-rooftop' ? require('./house/waterguard-storage').expansionHold(shared.playerWaterguard, { getBlock, memory: shared.playerChestMemory }) : chestBuildHeld({ house: shared.playerHouse, pairs: storage.chestWork }), climb: climbUp, door: () => houseDoor(), porchWalk: () => shared.playerHouse?.origin?.blueprint === 'waterguard-storage-rooftop' ? toEntrance({ origin: routedHouse().origin, getBlock, getFeet: feetNow, hands, aborted: disposed }) : shared.playerHouse?.origin ? house.closeIn(shared.playerHouse.origin) : false, spares: () => { const o = shared.playerHouse?.origin; return o?.blueprint === 'waterguard-storage-rooftop' ? require('./house/house-large-chests').chestPairs(o).slice(1).map(pair => pair[0].position) : o ? [{ x: o.x + 5, y: o.y + 1, z: o.z + 3 }] : [] }, walk: target => hands.walk(target), approach: (target, within) => hands.approach(target, within), build: require('./player-build-walk').createBuildWalk({ hands, getHouse: protectedHouse, log }),
    // The return checks each precondition itself: out of the water, out of the house, then the raw long travel.
    travel: { to: (input, options) => quarry.travelTo(input, options), status: () => quarry.travelStatus(), cancel: () => quarry.cancelTravel() },
    water: { needed: () => water.needed(), exit: aborted => water.exit(aborted) },
    house: { inside: () => insideHouse(routedHouse()?.origin, feetNow()), leave: () => leaveHouse({ house: routedHouse(), getFeet: feetNow, getBlock: (x, y, z) => runtime.host().world.getBlock(x, y, z), walk: (target, options) => options ? hands.walk(target, options) : hands.walk(target), door: options => houseDoor(options), why: () => hands.why(), build: houseWayOut, log }) },
    scope: () => { try { return runtime.scope?.() ?? null } catch { return null } }, dimension: () => { try { return runtime.raw()?.dimension ?? null } catch { return null } }, interrupter: ahead,
    onIncident: info => incidents.capture(info),
    hostile: () => danger()
  })
  const hungryWithoutFood = () => { const value = hunger(); return Number.isFinite(value) && value <= 14 && !shared.inventoryUncertain && !hasFood(runtime.inventory()) }
  // No food, hungry, deep underground: up to the surface where the animals are (player-food.js).
  const food = createPlayerFood({
    getMode: control.get, shared, log, disposed, getHunger: hunger, getState: () => ({ health: runtime.raw()?.health, position: where(), inventory: shared.inventoryUncertain ? null : runtime.inventory() }), getBlock: (x, y, z) => runtime.host().world.getBlock(x, y, z),
    agent: { objective: OBJECTIVE, start: options => agent.start(options), stop: reason => agent.stop(reason) }, climb: climbUp,
    travel: { to: travelTo, status: () => quarry.travelStatus(), cancel: () => quarry.cancelTravel() }, prey: () => { const seen = operations.foraging?.snapshot(); return seen && seen.busy !== true && seen.phase !== 'moving' ? seen.target?.position ?? null : null },
    localSource: () => {
      const seen = operations.foraging?.preview?.()
      return seen?.ready === true && Number.isFinite(seen.distance) && seen.distance <= 12
    },
    blocked: () => recovery.status().active || shelter.status().active || flee.status().active || cover.status().active || scaffold.status().active || torch.status().active || storage.status().active || base.status().active || wool.status().active || sand.status().active || food.status().active || water.status().active || house.status().active || quarry.travelStatus().busy === true || danger()
  })
  // Afloat and not moving: onto the nearest ledge with the water exit (player-water.js).
  const water = createPlayerWater({
    getMode: control.get, shared, log, disposed, getBlock: (x, y, z) => runtime.host().world.getBlock(x, y, z), getPosition: () => hands.feet(),
    // Out of breath the exit holds the input against the fight and ends the expedition's step (player-water.js AIR_FRACTION).
    getConfirmedPosition: () => {
      const seen = runtime.raw(), p = seen?.position
      return seen?.phase === 'spawned' && !seen.dead && !seen.spawnPending && seen.positionSource !== 'client_prediction' && p
        ? { x: p.x, y: p.y - 1.62, z: p.z } : null
    },
    scope: () => lifeKey(),
    getConfirmedStamp: () => runtime.mineState?.()?.rawServerPositionUpdatedAt ?? null,
    proveDryExit: async (at, { radius, current }) => {
      if (!current()) return null
      const { observedScope } = require('../movement/server-position-verifier')
      const value = observedScope(runtime.mineState())
      if (!value) return null
      const proof = await runtime.mineConfirmPosition(at, { radius, operationId: 'player_water_dry_shore' })
      return current() && observedScope(runtime.mineState()) === value && proof?.scope === value ? proof : null
    },
    reconcileExitOrigin: current => require('./house/crossing-origin').reconcileCrossingOrigin({
      mineState: runtime.mineState, mineConfirmPosition: (at, options) => current() ? runtime.mineConfirmPosition(at, options) : null,
      discardPrediction: reason => current() ? runtime.discardPrediction(reason) : false
    }, { log }),
    getBreath: () => runtime.raw()?.breath ?? null, owner, stopWork: () => { if (!expedition?.owns()) return false; cancelExpedition(); return true },
    agent: { objective: OBJECTIVE, start: options => agent.start(options), stop: reason => agent.stop(reason), settled: idle },
    start: (target, options) => operations.movement.start(target, options), moving: () => ['moving', 'settling'].includes(runtime.motion()?.phase),
    why: () => { const reason = runtime.motion()?.reason; return reason ? `${String(reason).slice(0, 80)}${/frame guard/.test(reason) && shared.waterGuardWhy ? ` [${shared.waterGuardWhy}${shared.waterGuardDetail ? ':' + shared.waterGuardDetail : ''}]` : ''}` : null },
    // Held in the water 15 s without moving a metre is stuck whatever job holds the controls: the torch round and the
    // Waterguard's door-enter kept the Bot bobbing in the base's 2×2 pool, 「Water prediction is experimental and
    // disabled」 every 2 s, while this exit waited for them (live 2026-12-03 22:46-23:02 JST). Only the safety owners wait.
    blocked: () => recovery.status().active || shelter.status().active || flee.status().active || cover.status().active || quarry.travelStatus().busy === true || danger()
  })
  // The starter house's wool from sheep (house/house-wool.js).
  const wool = createHouseWool({
    getMode: control.get, shared, log, disposed, getState: () => ({ ...runtime.raw(), position: where(), inventory: shared.inventoryUncertain ? null : runtime.inventory() }), getBlock: (x, y, z) => runtime.host().world.getBlock(x, y, z),
    actors: () => runtime.host().entities.snapshot({ kind: 'all' }), gather: input => quarry.prepGather(input),
    agent: { objective: OBJECTIVE, start: options => agent.start(options), stop: reason => agent.stop(reason), settled: idle },
    blocked: () => recovery.status().active || shelter.status().active || flee.status().active || cover.status().active || scaffold.status().active || torch.status().active || storage.status().active || base.status().active || house.status().active || sand.status().active || quarry.travelStatus().busy === true || danger()
  })
  // The starter house's sand for the glass: walk to received sand or search for it (house/house-sand.js).
  const sand = createHouseSand({
    getMode: control.get, shared, log, disposed, getState: () => ({ ...runtime.raw(), position: where(), inventory: shared.inventoryUncertain ? null : runtime.inventory() }), getBlock: (x, y, z) => runtime.host().world.getBlock(x, y, z),
    travel: { to: travelTo, status: () => quarry.travelStatus(), cancel: () => quarry.cancelTravel() }, climb: climbUp, approach: (target, within) => hands.approach(target, within),
    agent: { objective: OBJECTIVE, start: options => agent.start(options), stop: reason => agent.stop(reason), settled: idle },
    blocked: () => !(runtime.raw().health > 10) || hungryWithoutFood() || recovery.status().active || shelter.status().active || flee.status().active || cover.status().active || scaffold.status().active || torch.status().active || storage.status().active || base.status().active || wool.status().active || house.status().active || quarry.travelStatus().busy === true || danger()
  })
  // The starter house from the user's blueprint, right after the wooden tools (house/house-build.js).
  if (shared.playerHouse === undefined) shared.playerHouse = loadHouseSync(houseFile(root))
  const house = createHouseBuild({
    chestWork: storage.chestWork,
    getMode: control.get, shared, log, disposed, getFeet: feetNow, getPosition: where, file: houseFile(root), write: writeDurableJson,
    getBlock: (x, y, z) => runtime.host().world.getBlock(x, y, z), getInventory: () => shared.inventoryUncertain ? null : runtime.inventory(),
    agent: { objective: OBJECTIVE, start: options => agent.start(options), stop: reason => agent.stop(reason), settled: idle },
    ports: createHousePorts({ operations, disposed, memory: shared.playerChestMemory ??= { seen: new Map() }, getBlock: (x, y, z) => runtime.host().world.getBlock(x, y, z), getInventory: () => shared.inventoryUncertain ? null : runtime.inventory() }),
    hands, build: buildWalk, openEntrance: houseDoor, climb: climbUp,
    travel: { to: travelTo, status: () => quarry.travelStatus(), cancel: () => quarry.cancelTravel() },
    hostile: () => danger(), hostileWhy: () => dangerOf.text(),
    // Not with 10 health or less: eating, the shelter and fleeing come first (live 2026-11-17 05:53 JST: the build began at 1.9 health with no food).
    // Nor hungry with no food: the forage comes first (live 2026-11-17 08:26-08:29 JST: hunger 12, the build stopped the forage for a cow).
    blocked: () => shared.waterguardAutoBuild === true || !(runtime.raw().health > 10) || hungryWithoutFood() || recovery.status().active || shelter.status().active || flee.status().active || cover.status().active || scaffold.status().active || torch.status().active || storage.status().active || base.status().active || wool.status().active || sand.status().active || food.status().active,
    // Done: chest A is the base, and the bed sets the respawn point.
    onDone: async (origin, { largeChests = [] } = {}) => {
      const at = chestOf(origin), here = (x, y, z) => runtime.host().world.getBlock(x, y, z)
      if (largeChests.some(p => p.x === at.x && p.y === at.y && p.z === at.z) && /chest$/.test(here(at.x, at.y, at.z)?.name ?? '') && !(shared.playerBase && shared.playerBase.x === at.x && shared.playerBase.y === at.y && shared.playerBase.z === at.z)) {
        shared.playerBase = at
        try { await writeDurableJson(baseFile(root), { version: 1, chest: at, savedAt: new Date().toISOString() }) } catch { /* Kept in shared. */ }
        log(`プレイヤーモード: 拠点を家のラージチェスト (${at.x}, ${at.y}, ${at.z}) にしました`)
      }
      const bed = bedOf(origin)
      if (bed && /bed$/.test(here(bed.x, bed.y, bed.z)?.name ?? '') && shared.playerHouse?.spawn !== true) {
        await houseDoor()
        if (await setSpawn({ origin, shared, useBed: target => operations.interactions.useBed(target), wakeBed: target => operations.interactions.wakeBed(target), walk: target => hands.walk(target), getFeet: feetNow, getBlock: here, previewUse: target => operations.interactions.previewUseBed?.(target), log })) shared.playerHouse = { ...shared.playerHouse, spawn: true }
      }
    }
  })
  const crew = [recovery, shelter, flee, cover, scaffold, torch, storage, base, wool, sand, food, water, house]
  const CREW = ['立て直し', '避難', '敵から離れる', '射線から外れる', '足場', '松明', '収納', '拠点への帰還', '羊毛', '砂', '食料', '水から上がる', '家の建築']
  const spatialNow = ({ includeTerrain = true } = {}) => readSpatialContext({
    dimension: runtime.raw()?.dimension,
    feet: feetNow(),
    position: where(),
    getBlock: includeTerrain ? (x, y, z) => runtime.host().world.getBlock(x, y, z) : null,
    includeTerrain,
    houseOrigin: shared.playerHouse?.origin ?? null,
    baseChest: shared.playerBase ?? null,
    inBranchMine: () => { try { return expedition?.inMine?.() === true } catch { return false } },
    runtime
  })
  const dispatcher = createWorkDispatcher([
    { id: 'recovery', label: '立て直し', task: recovery, preconditions: { forbidBranchMine: true } },
    { id: 'shelter', label: '避難', task: shelter, preconditions: { requireOverworld: true, forbidBranchMine: true } },
    { id: 'flee', label: '敵から離れる', task: flee },
    { id: 'cover', label: '射線から外れる', task: cover },
    { id: 'scaffold', label: '足場', task: scaffold, preconditions: { requireOverworld: true, forbidBranchMine: true } },
    { id: 'torch', label: '松明', task: torch },
    { id: 'storage', label: '収納', task: storage },
    { id: 'base', label: '拠点への帰還', task: base, preconditions: { requireOverworld: true, forbidBranchMine: true } },
    { id: 'wool', label: '羊毛', task: wool, preconditions: { requireOverworld: true, forbidBranchMine: true } },
    { id: 'sand', label: '砂', task: sand, preconditions: { requireOverworld: true, forbidBranchMine: true } },
    { id: 'food', label: '食料', task: food, preconditions: { requireOverworld: true, forbidBranchMine: true } },
    { id: 'water', label: '水から上がる', task: water },
    { id: 'house', label: '家の建築', task: house, preconditions: { requireOverworld: true, forbidBranchMine: true } }
  ], { getSpatial: spatialNow })
  const incidents = createIncidentRecorder({
    root, shared, getState: () => runtime.raw(), getFeet: feetNow,
    getBlock: (x, y, z) => runtime.host().world.getBlock(x, y, z),
    getInventory: () => shared.inventoryUncertain ? null : runtime.inventory(),
    getGoal: () => shared.dragonGoal ?? null, log
  })
  // Who has the player, said to the log when it changes (decision-journal.js).
  const journal = require('./decision-journal'), book = journal.createJournal({ shared, log })
  const whoOwns = owned => { try { if (shared.playerWanted === true) journal.owner(book, { expedition: owned, label: expedition.objective()?.label, ahead: owned && expedition.runState().wait?.code === 'OWNER' ? dispatcher.activeName() ?? (owner.held() ? '戦闘か退避' : 'ほかの操作') : null }) } catch { /* A log line only. */ } }
  // Cancellation can check the life while the replacement is loading.
  // Use the original reader, without importing code into the new cache.
  const lifeKey = () => readLifeKey(runtime.host(), () => runtime.raw())
  const active = () => !disposed() && control.get() === 'player' && shared.playerWanted === true
  const getBlock = (x, y, z) => runtime.host().world.getBlock(x, y, z)
  const continuation = require('./dragon-continuation').createDragonContinuation({ active, disposed, tick: () => whoOwns(expedition.tick()) })
  runtime.onFailure?.(() => { continuation.clear(); expedition?.cancel() })
  const clearFastExpedition = continuation.clear
  const cancelExpedition = () => {
    clearFastExpedition()
    if (expedition?.busy() && quarry.travelStatus?.()?.busy) void Promise.resolve(quarry.cancelTravel()).catch(() => {})
    expedition?.cancel()
  }
  expedition = createDragonRuntime({
    operations, runtime, shared, root, active, log, getBlock, lifeKey, getFeet: () => feetNow(), incidents, loading: () => shared.loadingScreenEnded === false || shared.respawnTerrain?.pending === true || shared.inventoryUncertain === true, threatened: danger,
    onStepDone: continuation.onStepDone,
    retryBuildFree: () => chestBuildHeld({ house: shared.playerHouse, pairs: storage.chestWork }) === null,
    finish: () => { shared.playerWanted = false; shared.autoWanted = false; void resume.note() },
    legacyIdle: () => idle() && shared.autoWanted !== true,
    legacyBusy: () => dispatcher.anyActive() || runtime.chunkMoveHeld() || runtime.manualChestStorage()?.isBusy() === true || runtime.resetHeld() || owner.held(),
    stopLegacy: (reason, why) => why?.hurtOnly === true && owner.held() ? runtime.autonomy().stop(reason) : inner.stop(reason),
    stepPorts: signal => {
      const owner = lifeKey()
      const cancelled = () => signal.aborted || !active() || lifeKey() !== owner || shared.loadingScreenEnded === false
      // Inside the branch mine the way out is its own shaft (mine-controller.js `beforeSurfaceSupply`), never the
      // climb or the stair that digs through the rock above: live 2026-11-26 04:31-04:34 JST at (9744, 15, 10238)
      // a trip to a table on the surface began 「地下（y=16）にいるため、長距離移動の前に地上へ出ます」, the climb
      // broke into the cave over the branches and the Bot died there among zombies and skeletons. Both the trip and
      // the expedition's own climb (`ctx.climbUp`, used by the walk home: 17:52 JST from the storage room) ask here.
      const shaftFirst = async () => {
        const mine = require('./mining/mine-controller'), { insideAnyMine, mineLocation } = require('./mining/mine-location'), branch = ctx.memory?.early?.mine?.branch
        if (!insideAnyMine(ctx, ctx.memory)) {
          // Clinging to a shaft's top rung counts as outside every mine: the trip's climb dug at the exit's own floor
          // and wall, and the Bot hung on the ladder at (15318.7, 100.8, 11382.5) with 「PILLAR_NO_FLOOR」 for good (live
          // 2026-12-11 21:30-21:36 JST, a return to the base's build). The shaft's own way off the top rung goes first
          // (mine-controller.js beforeSurfaceSupply → leaveTopRung); while it is working the trip does not start.
          const off = await mine.beforeSurfaceSupply(ctx)
          if (off) return false
          const at = branch ? mineLocation(ctx, branch) : null
          if (at && at.feet.y < (branch.plan?.shaft?.topY ?? Infinity) - 2 && underCover(getBlock, where())) {
            const said = `${Math.floor(at.feet.x)},${Math.floor(at.feet.y)},${Math.floor(at.feet.z)}`
            if (shared.mineOutsideRiseSaid !== said) {
              shared.mineOutsideRiseSaid = said
              log(`採掘場: 縦坑の外として地上へ出ます（足元 ${Math.floor(at.feet.x)}, ${Math.floor(at.feet.y)}, ${Math.floor(at.feet.z)}）`)
            }
          }
          return true
        }
        delete shared.mineOutsideRiseSaid
        await mine.beforeSurfaceSupply(ctx)
        return !insideAnyMine(ctx, ctx.memory)
      }
      const travel = (input, options = {}) => {
        if (cancelled() || runtime.raw().dimension !== 'overworld') throw Error('地上の長距離移動は現世でのみ開始できます。')
        // The step keeps its trip until it ends (dragon-trip.js); nothing else of the expedition starts between two legs.
        // At dusk near the house bed the trip ends, and the night step walks home (dragon-night.js `duskEndsTrip`).
        // The step's own goal (`ctx.goal`, with its run's `wait`) hears the trip's night in its pit as the night's wait.
        const kitchen = () => !!shared.travelNight?.cover && shared.expeditionStarterOnly && runtime.raw().dimension === 'overworld' &&
          runtime.raw().health >= 14 && hunger() >= 14 && !runtime.combatOwns?.() &&
          require('./pit-meals').mealStop(quarry.travelStatus(), shared.travelNight, {
            origin: shared.playerHouse?.origin, inventory: chestPack, feet: feetNow,
            getBlock: (x, y, z) => houseBuilt(getBlock(x, y, z), x, y, z),
            time: require('../travel/night-stop').dayPhase(runtime.travel().travelClock()).dayTime
          })
        const aborted = () => cancelled() || options.aborted?.() === true || kitchen() ||
          require('./dragon-night').duskEndsTrip({ ctx, runtime, shared, feet: feetNow(), log })
        const dest = input?.destination ?? input ?? null
        const deepTrip = () => {
          const at = feetNow()
          return !!at && (at.y < 32 || (Number.isFinite(dest?.y) && at.y < dest.y - 48))
        }
        // The way out of the shaft goes before the trip and its spent check: on the top rung a trip spent from there
        // (three ends short) was never started again, so the shaft's step off never ran (live 2026-12-11 21:34 JST).
        // A step off still working is no failure of the trip.
        return (async () => {
          if (quarry.travelStatus()?.busy === true) { try { await quarry.cancelTravel() } catch { /* It ends by itself; the next step reads its state. */ } }
          if (!await shaftFirst()) return { ...(quarry.travelStatus() ?? {}), ended: 'mine_exit' }
          return expeditionTrip({ start: async () => { const force = deepTrip(); await tripRise(dest, () => climbUp(cancelled, { force, minY: force && Number.isFinite(dest?.y) ? Math.max(32, dest.y - 48) : undefined }), { force }); return travelTo(input, { aborted }) }, status: () => quarry.travelStatus(), cancel: () => quarry.cancelTravel(), cancelled: aborted, until: require('./stronghold/local-bow').bowStop(ctx, options.until), resting: () => !!shared.travelNight?.cover, log, goal: ctx.goal ?? expedition?.goal ?? null, destination: dest, getFeet: () => feetNow() })
        })()
      }
      const actions = guardDragonOperations(operations, cancelled)
      const hands = buildHands(cancelled, actions)
      const ctx = { operations: actions, runtime, shared, root, log, getBlock, where, feetNow, getFeet: feetNow, getInventory: () => shared.inventoryUncertain ? null : runtime.inventory(),
        hands, house: hands.house, walk: hands.walk, drop: (slot, count) => cancelled() ? null : storagePorts.drop(slot, count), cells: () => { const at = where(); return at ? walkableCells(at, (x, y, z) => runtime.host().world.getBlock(x, y, z)) : null }, travelTo: travel, climbUp: async (options = {}) => { const opts = options && typeof options === 'object' ? options : {}; return (await shaftFirst()) ? tripRise(null, () => climbUp(cancelled, opts), opts) : { rose: false, code: 'MINE_SHAFT_EXIT' } }, rise: (options = {}) => climbUp(cancelled, options && typeof options === 'object' ? options : {}), storage, cancelled, signal }
      ctx.minePorts = createMinePorts(ctx)
      return ctx
    }
  })
  // Direct resumes inside the runtime also consult the selected player's owner.
  shared.dragonOwnsWork = () => !disposed() && expedition.owns()
  shared.holdBlazePost = state => !disposed() && expedition.holdBlazePost(state)
  // Every long trip at dusk, before its own night pit (long-travel-runtime.js travelBeforeLeg): the line it ends with
  // where the expedition takes the night in the house bed (dragon-night.js `nightYield`), else null.
  shared.travelNightYield = () => !disposed() && active() ? expedition.tripNight?.() ?? null : null
  // Where a deploy's restart may be taken (runtime/safe-restart.js): 'house' inside the house, 'mine' inside one of the
  // expedition's mines, else null.
  shared.restartShelter = () => {
    if (disposed()) return null
    try {
      if (runtime.raw()?.dimension !== 'overworld') return null
      if (insideHouse(routedHouse()?.origin, feetNow())) return 'house'
      return expedition?.inMine?.() === true ? 'mine' : null
    } catch { return null }
  }
  // What the defenses were doing at a hit (live 2026-11-17 23:13-23:16 JST: three
  // minutes of arrows with no flee, cover or combat line in the log).
  const defenseNote = () => { const safe = (() => { try { return operations.safety.snapshot() } catch { return null } })(); return `離れる ${flee.status().skip ?? (flee.status().active ? '実行中' : '-')}・射線 ${cover.status().skip ?? (cover.status().active ? '実行中' : '-')}・待機保護 ${safe?.phase ?? '?'}${safe?.active ? `/${safe.active}` : ''}・プレイ ${shared.playerWanted === true ? '中' : '外'}` }
  const workSpans = require('../common/work-spans')
  const scheduler = createScheduler({ isDisposed: disposed, log, wrapSpan: workSpans.wrap })
  runtime.onFailure?.(() => scheduler.disposeAll())
  scheduler.every('player-flee', 500, () => {
    owner.sample()
    if (expedition.owns()) expedition.guard()
    else void flee.tick().catch(() => {})
    void cover.tick().catch(() => {})
    try { noteDamage({ shared, health: runtime.raw().health, position: where(), actors: runtime.host().entities.snapshot({ kind: 'all' }), getBlock: (x, y, z) => runtime.host().world.getBlock(x, y, z), log, why: defenseNote }) } catch { /* A log line only. */ }
  }, { preventOverlap: false })
  // The received world behind the server under the feet: the terrain there is asked for again
  // (live 2026-11-18 07:09-09:48 JST, movement/ground-refresh.js).
  const ground = createGroundRefresh({ getCorrection: () => shared.lastServerCorrection, getBlock: (x, y, z) => runtime.host().world.getBlock(x, y, z), getDimension: () => runtime.raw().dimension, send: request => runtime.host().client.queue('subchunk_request', request), log })
  // Out of breath with the head in water: the water exit is asked every half second, under the expedition too (the
  // two-second tick below does not run while the expedition owns the play).
  scheduler.every('player-air', 500, () => {
    if (disposed() || shared.playerWanted !== true) return
    try { if (water.drowning()) void water.runStep().catch(() => {}) } catch { /* The next tick looks again. */ }
  }, { preventOverlap: false })
  // The shelter is checked every two seconds; a reloaded runtime's timer ends itself.
  scheduler.every('player-mode', 2000, () => {
    if (disposed()) { clearFastExpedition(); expedition.cancel(); scheduler.disposeAll(); return }
    void resume.note()
    try { const gone = control.get() === 'player' ? pruneTunnelFloors(shared, runtime.raw(), where()) : 0; if (gone) log(`プレイヤーモード: 帰路の床の記録が多いため、遠いものから ${gone} 個を外しました`) } catch { /* The next tick retries. */ }
    try { if (shared.playerWanted === true) ground.tick() } catch { /* The next tick retries. */ }
    try { if (shared.playerWanted === true) houseDamage.tick() } catch { /* The next tick looks again. */ }
    const owned = expedition.tick()
    whoOwns(owned)
    if (owned) {
      if ((shelter.status().active || (shared.travelNight?.cover && !require('./dragon-rest-pit').owned(shared))) && runtime.raw().dimension === 'overworld') void shelter.tick().catch(() => {})
      if (base.status().active) {
        if (base.status().goal?.pendingTransfer) void base.tick().catch(() => {})
        else if (!base.status().working) base.cancel('EXPEDITION_OWNED')
      }
      return
    }
    if (shared.playerWanted === true && runtime.raw()?.dimension == null) return
    keepAim()
    dispatcher.tickMany(['shelter', 'scaffold', 'torch', 'storage', 'base', 'wool', 'sand', 'food', 'water', 'house'])
    try { recovery.keepPlaying({ running: agentStatus().running === true, resting: dispatcher.anyActive('recovery') }) } catch { /* The next tick retries. */ }
  }, { preventOverlap: false })
  // The previous runtime was reloaded in the middle of a recovery: play on.
  if (shared.playerRecovering === true) { shared.playerRecovering = false; if (control.get() === 'player' && !expedition.owns()) shared.autoWanted = true }
  // The runtime restarts a stopped run with the options it was last started with: a reload brings the player objective's current flags.
  if (control.get() === 'player' && shared.autoOptions && typeof shared.autoOptions === 'object') shared.autoOptions = { ...shared.autoOptions, deferOptionalShelter: true, nearThreatDistance: 8 }
  const player = createPlayerMode({
    getMode: control.get, log, expedition, safety: operations.safety, recovery: { ...recovery, cancel: () => { if (shared.playerWanted !== true) { cancelExpedition(); base.cancel('MANUAL_STOP') } return recovery.cancel() } }, shelter, flee, scaffold: { status: () => house.status().active ? house.status() : wool.status().active ? wool.status() : sand.status().active ? sand.status() : food.status().active ? food.status() : base.status().active ? base.status() : storage.status().active ? storage.status() : torch.status().active ? torch.status() : scaffold.status() }, shared,
    agent: { start: options => agent.start(options), stop: reason => agent.stop(reason), snapshot: agentStatus },
    getInventory: () => shared.inventoryUncertain ? null : runtime.raw().inventory,
    getWorn: () => { try { return runtime.armor?.() ?? null } catch { return null } }
  })
  for (const name of ['start', 'resume']) {
    const inner = quarry[name]
    quarry[name] = (...args) => {
      const refused = startRefusal(control.get(), 'quarry')
      if (refused) throw Object.assign(new Error(refused.message), { code: refused.code })
      return inner(...args)
    }
  }
  operations.mode = {
    get: control.get,
    set: mode => control.set(mode),
    status: () => ({ mode: control.get(), player: player.status() }),
    startPlayer: () => player.start(),
    stopPlayer: reason => player.stop(reason)
  }
  const standstill = createStandstillWatch({
    active: () => control.get() === 'player' && shared.playerWanted === true && runtime.raw()?.phase === 'spawned',
    getFeet: () => { const p = where(); return p ? { x: p.x, y: p.y - 1.62, z: p.z } : null },
    inspect: () => {
      const ps = player.status()
      const mining = (() => { try { return require('./mining/mine-observed').miningStatus(operations) } catch { return null } })()
      const motion = (() => { try { return runtime.motion?.() } catch { return null } })()
      const travel = (() => { try { return quarry.travelStatus?.() } catch { return null } })()
      const combat = (() => { try { return operations.combat?.status?.() } catch { return null } })()
      const furnace = (() => { try { return operations.furnace?.snapshot?.() } catch { return null } })()
      const crafting = (() => { try { return operations.crafting?.snapshot?.() } catch { return null } })()
      const chest = (() => { try { return operations.chest?.snapshot?.() } catch { return null } })()
      const target = mining?.activeTarget ? `${mining.activeTarget.x},${mining.activeTarget.y},${mining.activeTarget.z}` : null
      return {
        playerReason: ps?.reason,
        playerDecision: ps?.decision,
        combatActive: combat?.phase === 'fighting' || combat?.active === true,
        fleeActive: flee.status().active === true,
        coverActive: cover.status().active === true,
        miningPhase: mining?.phase ?? null,
        miningTarget: target,
        motionPhase: motion?.phase ?? null,
        travelBusy: travel?.busy === true,
        travelPhase: travel?.phase ?? null,
        foodActive: food.status().active === true || eating(),
        craftActive: crafting?.pendingRequestId != null || crafting?.openContainer != null,
        chestActive: chest?.busy === true || chest?.window != null,
        furnaceActive: furnace?.busy === true || furnace?.waitingOutput === true || furnace?.window != null,
        inventoryUncertain: shared.inventoryUncertain === true,
        nearDanger: danger() ? (dangerOf.text?.() ?? '敵接近') : null
      }
    },
    log
  })
  // What follows from a standstill (standstill-response.js): look again, decide again, stand somewhere else; and the
  // table of standstills by answer, for `npm run diagnose`.
  const standstillFile = path.join(root, '.local', 'standstill', 'summary.json')
  const standstillStats = createStandstillStats({
    load: () => { try { return JSON.parse(require('node:fs').readFileSync(standstillFile, 'utf8')) } catch { return null } },
    save: doc => { void writeDurableJson(standstillFile, doc).catch(() => {}) }
  })
  const answers = () => expedition?.standstill ?? {}
  const standstillResponse = createStandstillResponse({ log, stats: standstillStats,
    look: report => answers().look?.(report) === true, decide: report => answers().decide?.(report) === true,
    capture: report => answers().capture?.(report) === true, aside: (report, turn) => answers().aside?.(report, turn) === true })
  scheduler.every('standstill-watch', 1000, () => {
    const report = standstill.tick()
    if (report) standstillResponse.note(report, standstill.state().since, { activity: shared.inventoryStore?.revision ?? null, deliberate: (() => { try { return answers().deliberate?.() === true } catch { return false } })() })
  }, { preventOverlap: false })
  return operations.mode
}

module.exports = { attachModeOperations }
