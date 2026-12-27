'use strict'

const { blocked, interrupted } = require('../return/return-result')
const { held, bare, solid, air, confirmed, slabHeld, FILL_BLOCKS } = require('./mine-observed')
const { createOpenStand } = require('../open-stand')
const { homeFurnace } = require('../station-yard')
const { fuelYield } = require('../house/house-furnace-visit')
const { mineLocation, insideMine, reservedShaftCell } = require('./mine-location')
const { takeSupplies } = require('./mine-stock')
const TRIP_LOGS = 10
const { supplyNeeds, seamNeeds, firstShaftNeeds, ladderBatches, builtWork, laddersPending } = require('./mine-needs')
const COBBLE_ENOUGH = 0.75
const { occupied } = require('./mine-carry')
const { count } = require('../dragon-supply-kit')
const { placementTopVisible, planPlacementAccess } = require('../../actions/action-access')
const { bareStance, nearGround, wallSpots } = require('../station-room')
const { prerequisiteResult } = require('./mine-common')
const { createMineTable } = require('./mine-table')

// Infrastructure is prepared in bounded batches. Torches can bootstrap from
// charcoal, so preparing a coal mine never recursively starts another mine.
function createMineSupplies (ctx, actions, storage) {
  const stopped = () => ctx.cancelled() || ctx.signal?.aborted
  const wait = (code, detail = null) => blocked(code, { kind: 'supplies_changed' }, { detail })
  const have = name => name === 'planks' || name === 'log'
    ? count(name, actions.inventory()?.items ?? [])
    : name === 'cobblestone_slab' ? slabHeld(actions.inventory()) ?? 0 : held(actions.inventory(), name) ?? 0
  const item = test => actions.inventory()?.items.find(i => i.count > 0 && test(bare(i.name)))
  const enoughLight = () => have('torch') >= 4 || (have('torch') >= 2 && have('stick') >= 4)
  async function localCoal (branch, id) {
    if (!ctx.shared?.expeditionStarterOnly || !storage?.withdraw || have('torch') > 3 || have('stick') < 1 ||
        have('coal') || have('charcoal') || ctx.shared.mineCharcoal || !branch.lobbyReady?.[id] ||
        branch.pendingAction || branch.segmentTask || branch.vein || !insideMine(ctx, branch)) return null
    const y = branch.plan.layers.find(l => l.id === id)?.y
    if (!(Math.abs(ctx.getFeet()?.y - y) < 2)) return null
    const stock = require('./mine-fetch').storedLayer(ctx, branch, 'coal', layer => layer === id)
    if (!stock) return null
    const stamp = [branch.plan.id, id, stock.stored, require('./mine-deposits').depositRevision(branch.storage, id)].join('/')
    const trial = { stage: 'mine-stock', target: stamp, code: 'MINE_TORCH_COAL_UNREACHABLE' }
    if (ctx.shared.mineCoalMiss === stamp || ctx.goal?.spent?.(trial)) return null
    const missed = out => {
      if (['MINE_ROUTE_UNKNOWN', 'MINE_ROUTE_BLOCKED', 'MINE_WALK_REFUSED', 'MINE_CHEST_ACCESS_UNCONFIRMED', 'MINE_STORAGE_ACCESS_UNKNOWN'].includes(out?.code)) {
        ctx.goal?.fail?.(trial, { paceMs: 5000 })
      }
      return out
    }
    const reached = await require('./mine-stock').reachStorage(ctx, branch, id)
    if (stopped()) return interrupted('MINE_INTERRUPTED')
    if (!confirmed(reached)) return missed(reached)
    const out = await storage.withdraw(branch.plan, { layer: id, resource: 'coal', targetHeld: Math.min(8, stock.stored) })
    if (stopped()) return interrupted('MINE_INTERRUPTED')
    if (!confirmed(out)) return missed(out)
    if (have('coal') > 0) {
      delete ctx.shared.mineCoalMiss
      ctx.log?.(`採掘場: Y${y}の収納室から松明用の石炭を${have('coal')}個受け取りました。`)
      return wait('MINE_COAL_RECEIVED')
    }
    ctx.shared.mineCoalMiss = stamp
    return null
  }
  const openStand = createOpenStand({ getBlock: (x, y, z) => actions.block({ x, y, z }), getFeet: ctx.getFeet, walk: to => actions.walk(to) })
  const mineTable = createMineTable(ctx, actions)
  async function acquire (name, amount) {
    if (stopped()) return interrupted('MINE_INTERRUPTED')
    const supplied = await ctx.supplies.acquire(name, amount)
    // The gathering goes on at the next tick: a wait for a change of supplies held the expedition when the step's own
    // work (a tree begun, a walk) changed nothing yet (live 2026-11-26 13:52-14:00 JST, 「log 0/2」 for eight minutes).
    return prerequisiteResult(supplied, blocked('MINE_SUPPLIES_IN_PROGRESS', { kind: 'time', ms: 1000 }, { detail: `${name} ${have(name)}/${amount}` }))
  }
  function nearby (name) {
    const p = ctx.getFeet()
    if (!p) return []
    const found = []
    // Twelve blocks around, not three: a table put down by the entrance on an earlier climb, a few blocks off, was not
    // seen and a new one was made of a log each time (live 2026-11-28 20:46 - 11-29 01:32 JST: 「crafting_table 0/1」 in
    // 34 minutes, each a log, each log a 48 m trip; tables left at (9857,70,10140), (9820,66,10172) and more).
    for (let dx = -12; dx <= 12; dx++) for (let dz = -12; dz <= 12; dz++) for (let dy = -3; dy <= 3; dy++) {
      const at = { x: Math.floor(p.x) + dx, y: Math.floor(p.y) + dy, z: Math.floor(p.z) + dz }, b = actions.block(at)
      if (b?.known === true && (b.name === 'minecraft:' + name || name === 'furnace' && b.name === 'minecraft:lit_furnace')) found.push(at)
    }
    const far = at => Math.hypot(at.x + 0.5 - p.x, at.y - p.y, at.z + 0.5 - p.z)
    return found.sort((a, b) => far(a) - far(b)).slice(0, 4)
  }
  async function placeStation (name, branch) {
    const eye = () => {
      const feet = ctx.getFeet()
      return feet && { ...feet, y: feet.y + 1.62 }
    }
    const feet = ctx.getFeet()
    if (!feet) return { result: wait('MINE_POSITION_UNKNOWN') }
    const centre = { x: Math.floor(feet.x), y: Math.floor(feet.y + 0.001), z: Math.floor(feet.z) }
    const reserved = p => reservedShaftCell(branch?.plan, p)
    const INTERACTIVE = /(?:crafting_table|furnace|chest|shulker_box|barrel|bed|door|trapdoor|fence_gate|button|lever|anvil|enchanting_table|brewing_stand|hopper|dropper|dispenser|smithing_table|cartography_table|grindstone|loom|stonecutter|bell|beacon|note_block|jukebox)$/
    const targets = [], ground = []
    for (let x = centre.x - 3; x <= centre.x + 3; x++) for (let z = centre.z - 3; z <= centre.z + 3; z++) {
      for (let y = centre.y - 2; y <= centre.y + 2; y++) {
        const position = { x, y, z }, floor = { x, y: y - 1, z }
        const block = actions.block(floor)
        if (!solid(block) || !air(actions.block(position)) || !air(actions.block({ x, y: y + 1, z }))) continue
        ground.push({ ...block, position: floor })
        if (!INTERACTIVE.test(String(block?.name ?? '')) && !reserved(position) && Math.hypot(x + 0.5 - feet.x, z + 0.5 - feet.z) >= 0.85) targets.push(position)
      }
    }
    const distance = p => Math.hypot(p.x + 0.5 - feet.x, p.y - feet.y, p.z + 0.5 - feet.z)
    targets.sort((a, b) => distance(a) - distance(b))
    const visible = position => placementTopVisible({ state: { position: eye() }, target: position, getBlock: actions.block })
    let position = targets.find(visible)
    if (!position) {
      const access = planPlacementAccess({ state: { position: eye() }, targets, blocks: ground, getBlock: actions.block })
      if (!access) return { result: wait('MINE_STATION_SPACE_UNAVAILABLE') }
      const moved = await actions.walk(access.standpoint)
      if (stopped()) return { result: interrupted('MINE_INTERRUPTED') }
      if (!confirmed(moved)) return { result: moved }
      if (!visible(access.target)) return { result: wait('MINE_STATION_SIGHT_CHANGED') }
      position = access.target
    }
    if (stopped()) return { result: interrupted('MINE_INTERRUPTED') }
    const placed = await actions.place({ position, name, clicked: { ...position, y: position.y - 1 }, face: 1 })
    return confirmed(placed) ? { position } : { result: placed }
  }
  async function makeStationRoom (name, branch) {
    const feet = ctx.getFeet()
    if (!feet || stopped()) return null
    const reserved = p => reservedShaftCell(branch?.plan, p)
    const getBlock = (x, y, z) => actions.block({ x, y, z })
    const label = name === 'crafting_table' ? '作業台' : name === 'furnace' ? 'かまど' : name
    const spot = bareStance(getBlock, feet) ?? nearGround(getBlock, feet)
    if (spot && typeof actions.walk === 'function') {
      ctx.log?.(`プレイヤーモード: ${label}を置く場所が周りにないため、近くの地面 (${spot.x}, ${spot.y}, ${spot.z}) へ移ってから置きます`)
      const moved = await actions.walk({ x: spot.x + 0.5, y: spot.y, z: spot.z + 0.5 })
      if (stopped()) return { result: interrupted('MINE_INTERRUPTED') }
      if (confirmed(moved)) {
        const retried = await placeStation(name, branch)
        if (retried.position || retried.result?.code !== 'MINE_STATION_SPACE_UNAVAILABLE') return retried
      }
    }
    if (typeof actions.mine === 'function') {
      for (const cell of wallSpots(getBlock, feet).filter(p => !reserved(p))) {
        if (stopped()) return { result: interrupted('MINE_INTERRUPTED') }
        ctx.log?.(`プレイヤーモード: ${label}を置く場所がないため、横の壁を1マス掘ります（${cell.x}, ${cell.y}, ${cell.z}）`)
        const dug = await actions.mine(cell)
        if (stopped()) return { result: interrupted('MINE_INTERRUPTED') }
        if (confirmed(dug)) {
          const placed = await actions.place({ position: cell, name, clicked: { ...cell, y: cell.y - 1 }, face: 1 })
          return confirmed(placed) ? { position: cell } : { result: placed }
        }
      }
    }
    if (typeof ctx.climbUp === 'function') {
      const before = ctx.getFeet()
      try { await ctx.climbUp() } catch {}
      if (stopped()) return { result: interrupted('MINE_INTERRUPTED') }
      const after = ctx.getFeet()
      if (before && after && Math.hypot(after.x - before.x, after.y - before.y, after.z - before.z) > 0.5) {
        return { result: blocked('MINE_STATION_CLIMBED', { kind: 'time', ms: 500 }) }
      }
    }
    return null
  }
  async function homeStation (name, { receivedOnly = false } = {}) {
    if (!ctx.shared?.playerHouse?.origin || stopped()) return null
    const facility = name === 'furnace' ? 'furnace' : 'table'
    if (receivedOnly && require('../dragon-home-use').homeTarget(ctx, facility).state !== 'standing') return null
    const home = await require('../dragon-home-iron').homeStation(ctx, facility)
    return home.at ? { position: home.at } : { result: home.result ?? wait('MINE_HOME_STATION_APPROACH', home.reason) }
  }
  async function surface (branch) {
    const out = await require('./mine-route').leaveMine(ctx, branch)
    if (!confirmed(out)) return { result: out }
    // Out of the mine nothing in the bag changes: the station is looked for on the next tick, not after a change of
    // supplies (live 2026-11-26 07:49-07:59 JST: ten minutes standing at the entrance until the goal's reset).
    return { result: blocked('MINE_SURFACE_SUPPLY_STATION', { kind: 'time', ms: 1000 }, { detail: '採掘場の坑道を保護し、地上で作業台・かまどを使います。' }) }
  }
  async function station (name, { accessibleOnly = false, wood = 0 } = {}) {
    const branch = ctx.memory?.early?.mine?.branch
    if (insideMine(ctx, branch)) {
      // A table is set into the corridor's wall here (mine-table.js); the furnace is still the surface's.
      const here = name === 'crafting_table' ? await mineTable.set(branch, { wood }) : null
      if (here) return { position: here.cell, mine: true }
      if (stopped()) return { result: interrupted('MINE_INTERRUPTED') }
      return surface(branch)
    }
    // A nearby block may face into a sealed room. Use the same received face
    // and stand calculation as the ordinary station owner, with a finite
    // movement budget; an unusable old furnace must not hide a held one.
    let attempts = 0
    for (const seen of nearby(name)) {
      if (stopped()) return { result: interrupted('MINE_INTERRUPTED') }
      if (openStand.here(seen)) return { position: seen }
      if (accessibleOnly) continue
      for (const stand of openStand.stands(seen)) {
        if (attempts >= 4) break
        if (stopped()) return { result: interrupted('MINE_INTERRUPTED') }
        attempts++
        const moved = await actions.walk(stand)
        if (stopped()) return { result: interrupted('MINE_INTERRUPTED') }
        if (moved?.status === 'interrupted') return { result: moved }
        if (confirmed(moved) && openStand.here(seen)) return { position: seen }
      }
    }
    if (accessibleOnly) return {}
    // Near the house the house's furnace is used; no portable one is put down by the mine entrance (station-yard.js).
    if (name === 'furnace') {
      // The door on the way lost its button and nothing to make one is carried: a plank first (door-button-fix.js),
      // before the walk back to that door.
      if (require('../house/door-button-fix').buttonWantsPlank((ctx.now ?? Date.now)()) && have('planks') < 1) return { result: await acquire('planks', 1) }
      const home = await homeFurnace(ctx)
      if (home?.at) return { position: home.at }
      if (home) return { result: home.result ?? wait('MINE_HOME_STATION_APPROACH', home.reason) }
    }
    if (have(name) < 1) {
      const fullInventory = occupied(actions.inventory()) === 36
      const preview = ctx.operations?.crafting?.preview
      if (name === 'crafting_table' && fullInventory && preview?.('minecraft:crafting_table', { times: 1 })?.ready === false) {
        const home = await homeStation(name)
        if (home) return home
      }
      return { result: await acquire(name, 1) }
    }
    const placed = await placeStation(name, branch)
    if (placed.result?.code === 'MINE_STATION_SPACE_UNAVAILABLE') {
      return await homeStation(name, { receivedOnly: true }) ?? await makeStationRoom(name, branch) ?? placed
    }
    return placed
  }
  async function planks (amount) {
    if (have('planks') < amount) return acquire('planks', amount)
    return null
  }
  async function craft (name, times, table = null) {
    if (stopped()) return interrupted('MINE_INTERRUPTED')
    const before = have(name)
    if (name === 'torch') ctx.goal?.mark?.('mine:torch-refill', -before, 1)
    await actions.house.craft('minecraft:' + name, times, table, { fitMaterials: true })
    if (stopped()) return interrupted('MINE_INTERRUPTED')
    const after = have(name)
    if (after <= before) return wait('MINE_CRAFT_UNCONFIRMED', actions.house.why())
    if (name === 'torch') ctx.goal?.mark?.('mine:torch-refill', -after, 1)
    return wait('MINE_SUPPLIES_CRAFTED', `${name} ${after}`)
  }
  async function makeSticks (target) {
    const times = Math.min(8, Math.ceil((target - have('stick')) / 4))
    const availablePlanks = have('planks')
    if (availablePlanks < times * 2 && occupied(actions.inventory()) === 36) {
      // A smaller useful batch can consume stacks and give the Bot room to
      // gather. Require the normal preview to prove a usable destination.
      for (let smaller = Math.floor(availablePlanks / 2); smaller > 0; smaller--) {
        if (ctx.operations?.crafting?.preview?.('minecraft:stick', { times: smaller })?.ready === true) return craft('stick', smaller)
      }
    }
    const missing = await planks(times * 2)
    return missing ?? craft('stick', times)
  }
  async function craftAtTable (name, times) {
    // The planks the craft itself takes are not made into the mine's table.
    const table = await station('crafting_table', { wood: name === 'chest' ? 8 * times : 0 })
    if (table.result) return table.result
    const before = have(name)
    const out = await craft(name, times, table.position)
    // The table set into the mine's wall is taken back after its craft; one that made nothing is not set again at once.
    if (table.mine && !stopped()) {
      if (have(name) <= before) mineTable.rest(actions.house.why?.() ?? `${name} を作れませんでした`)
      await mineTable.back()
    }
    return out
  }
  // The planks one batch of `name` takes of the wood carried, or null where its parts are not all in the bag: in the mine
  // the craft is made at a table set into the wall only of what the bag holds (sticks of planks and logs for a ladder,
  // planks for a chest, the cobblestone beyond the corridor's own for slabs).
  function partsWood (name, needs) {
    const wood = have('planks') + 4 * have('log')
    if (name === 'ladder') { const planks = Math.ceil(Math.max(0, 7 - have('stick')) / 4) * 2; return wood >= planks ? planks : null }
    if (name === 'chest') return wood >= 8 ? 8 : null
    if (name === 'cobblestone_slab') return have('cobblestone') - (needs.cobblestone ?? 0) >= 3 || have('cobbled_deepslate') - (needs.cobbled_deepslate ?? 0) >= 3 ? 0 : null
    return null
  }
  async function torches (amount) {
    const batches = Math.min(8, Math.ceil((amount - have('torch')) / 4))
    const resuming = !!ctx.shared?.mineCharcoal
    const heating = resuming && await require('./mine-charcoal').mineCharcoal(ctx, actions, batches)
    if (heating) return heating
    if (stopped() || !actions.inventory()) return interrupted('MINE_INTERRUPTED')
    const sticks = have('stick')
    const fuel = Math.max(have('coal'), have('charcoal'))
    const ready = Math.min(batches, sticks, fuel)
    if (ready > 0) return craft('torch', ready)
    if (sticks < batches) return makeSticks(fuel > 0 ? Math.min(batches, fuel) : batches)
    const log = item(name => /_log$/.test(name) && !/^stripped_/.test(name))
    const plank = item(name => /_planks$/.test(name))
    const amountToSmelt = Math.max(1, batches - fuel)
    const missing = !log ? 'log' : !plank ? 'planks' : null
    // Logs are fetched from the surface, so one trip brings a full refill's worth (eight charcoal and the planks to burn
    // them), not the torches short at this moment: each trip for a tree's 6 logs was 130 m home and back about every
    // 30 minutes while the corridor moved two steps in ten minutes (live 2026-11-29 16:41-17:12 JST).
    const gather = () => {
      const target = missing === 'log' ? Math.max(amountToSmelt, TRIP_LOGS) : Math.max(2, batches)
      ctx.activity?.(`坑道の松明用に${missing === 'log' ? '原木' : '板材'}を集めています（${have(missing)}/${target}）。`)
      return acquire(missing, target)
    }
    // Retrieve fuel already burning or output already ready from an accessible
    // furnace. Leave for ingredients before creating another one or walking
    // back to the same empty furnace from the gathering route.
    const furnace = await station('furnace', { accessibleOnly: missing !== null })
    if (furnace.result) return furnace.result
    if (!furnace.position) return gather()
    if (!resuming) {
      const together = await require('./mine-charcoal').mineCharcoal(ctx, actions, batches)
      if (together) return together
      if (stopped() || !actions.inventory()) return interrupted('MINE_INTERRUPTED')
      if (have('charcoal') > 0) return wait('MINE_CHARCOAL_RECEIVED')
    }
    // Four planks cook six logs. A request for eight left two cold in
    // the oven and waited out the timer. Only enlarge the fuel stack
    // from spare wood, never take a trip for this optional top-up.
    let load = amountToSmelt
    if (log && plank) {
      const perPlank = fuelYield(plank.name)
      const need = Math.ceil(load / perPlank), extra = Math.ceil((need - plank.count) / 4)
      if (extra > 0 && log.count >= load + extra && plank.name === log.name.replace(/_log$/, '_planks') &&
          have(plank.name) < need) return craft(bare(plank.name), extra)
      load = Math.min(load, Math.floor(plank.count * perPlank))
    }
    ctx.activity?.(`かまどで坑道の松明に使う木炭を焼いています（目標${load}個）。`)
    const made = await actions.house.smelt(furnace.position, log?.name ?? 'minecraft:oak_log', load, plank?.name, batches, 'minecraft:charcoal')
    if (made > 0) return wait('MINE_CHARCOAL_RECEIVED')
    const need = actions.house.smeltNeed()
    if (missing && actions.inventory() && (!need || need.input > 0 && !log || need.fuel && !plank)) return gather()
    return wait('MINE_CHARCOAL_UNCONFIRMED', actions.house.why())
  }
  async function carryKit () {
    const kit = mineTable.kit()
    if (!kit) return null
    ctx.activity?.(kit.name === 'log' ? `坑内で使う原木を集めています（${have('log')}/${kit.amount}本）。` : '坑内に持ち込む作業台を用意しています。')
    try { return await acquire(kit.name, kit.amount) } finally { mineTable.kitAsked() }
  }
  // Reading the supply chest can itself take the Bot all the way down
  // the shaft, past the last opportunity to collect wood for a long refit.
  async function refitKit (branch) {
    const req = branch?.request
    if (!ctx.shared?.expeditionStarterOnly || ctx.memory.stage !== 'nether' || !ctx.memory.nether?.roundTrip ||
        req?.requester !== 'nether' || req.resource !== 'raw_iron' || req.targetHeld - have('raw_iron') < 8 ||
        !branch.lobbyReady?.[req.layer] || !branch.shaft?.landings?.[req.layer] ||
        branch.pendingAction || branch.segmentTask || branch.vein || ctx.mineSupplyWork || stopped() ||
        !ctx.supplies?.acquire || insideMine(ctx, branch)) return null
    const prior = ctx.mineSupplyWork
    ctx.mineSupplyWork = true
    try { return await carryKit() } finally { ctx.mineSupplyWork = prior }
  }
  async function ensure (plan, { layer = 'upper', request = null, shaftOnly = false, singleLayer = false } = {}) {
    if (stopped()) return interrupted('MINE_INTERRUPTED')
    if (!actions.inventory()) return blocked('MINE_INVENTORY_UNKNOWN', { kind: 'inventory_update' })
    const id = typeof layer === 'string' ? layer : layer.id
    const branch = ctx.memory.early.mine.branch
    request ??= branch.request
    const needs = supplyNeeds(plan, id, {
      inventory: actions.inventory(), getBlock: actions.block, singleLayer, branch, request,
      refillCobblestone: branch.refillCobblestone === true, refillTorches: branch.refillTorches === true, built: builtWork(branch)
    })
    if (!needs) return wait('MINE_SUPPLY_LAYER_INVALID')
    // A batch placed overnight can still be in progress at dawn or on
    // reconnect. Finish at its recorded wall before leaving this level.
    if (branch.torchOven && !ctx.memory.recovery && !ctx.memory.lootRecovery && ctx.minePorts) {
      const resumed = await require('./mine-light-refill').refill(ctx, branch, 24000)
      if (resumed) return wait('MINE_LIGHT_REFILL', resumed.reason)
    }
    if (!shaftOnly) {
      const fuel = await localCoal(branch, id)
      if (fuel) return fuel
    }
    // A new landing along a completed shaft will need the first chest
    // pair as soon as it opens. Check the home stock on this visit only.
    // No extra craft or trip is required for shaft work.
    const home = ctx.shared?.playerHouse?.origin, feet = ctx.getFeet?.()
    const firstPair = shaftOnly && ctx.shared?.expeditionStarterOnly && home && feet &&
      require('./mine-commissioning').firstCargoPair(plan, id, request) &&
      branch.shaft?.depth <= plan.layers.find(row => row.id === id)?.y && !branch.shaft?.landings?.[id] &&
      Math.abs(feet.y - home.y) <= 8 && Math.hypot(feet.x - home.x, feet.z - home.z) <= 24 && !insideMine(ctx, branch)
      ? Math.min(2, needs.chest) : 0
    if (shaftOnly) needs.chest = 0
    const first = shaftOnly && ctx.shared?.expeditionStarterOnly === true && ctx.memory.stage === 'early' &&
      firstShaftNeeds(branch, id, actions.block)
    if (first) Object.assign(needs, first)
    // Apply the route budget before the room lookup as well as the
    // surface furnace. A supply chest can be 80 m behind the face.
    if (!shaftOnly && ctx.shared?.expeditionStarterOnly && (ctx.memory.stage === 'early' ||
        require('./mine-commissioning').refitDiamonds(ctx, request)) &&
        (have('torch') < 8 || have('cobblestone_slab') < 12) && insideMine(ctx, branch)) {
      const through = seamNeeds(branch, id)
      if (through) {
        if (have('torch') < 8 && have('torch') >= through.torch) {
          needs.torch = have('torch')
          delete branch.refillTorches
        }
        if (have('cobblestone_slab') < 12 && have('cobblestone_slab') >= through.cobblestone_slab) {
          needs.cobblestone_slab = have('cobblestone_slab')
        }
      }
    }
    const shortRun = !shaftOnly && ctx.shared?.expeditionStarterOnly && !ctx.shared?.mineCharcoal &&
      require('./mine-needs').shortIronRun(branch, id, actions.inventory())
    if (shortRun) { needs.torch = 8; delete branch.refillTorches }
    // The table kit deliberately carries logs for picks. They are not
    // ready fuel. On an iron/gold run, mine on to the next coal with
    // the same margin as at night, before fetching or burning wood.
    if (!shaftOnly && ctx.shared?.expeditionStarterOnly && ctx.memory.stage === 'nether' &&
        ['raw_iron', 'raw_gold'].includes(request?.resource) && branch.lobbyReady?.[id] &&
        !ctx.shared.mineCharcoal && !have('coal') && !have('charcoal') &&
        have('torch') < needs.torch && enoughLight() && (insideMine(ctx, branch) ||
          (have('torch') >= 6 && require('./mine-table').refitWoodReady(actions.inventory().items, request)))) {
      needs.torch = have('torch')
      delete branch.refillTorches
    }
    const requested = { ...needs }
    // A refill is an outstanding request until its full target is observed.
    // Crossing the normal carry reserve must not make the Bot leave early.
    const shaftUnderway = Number.isInteger(branch.shaft?.depth) && branch.shaft.depth < plan.shaft.topY
    if (shaftUnderway && have('cobblestone') < needs.cobblestone) branch.refillCobblestone = true
    // Only unopened deficits are withdrawn, and an existing supply pair is
    // physically read again. Stored estimates never masquerade as inventory.
    const deficits = Object.fromEntries(Object.entries(needs).map(([name, n]) => [name, Math.max(0, n - have(name))]).filter(([, n]) => n > 0))
    // Not through a shaft that waits on ladders the Bot does not carry: the walk to its room went back to the broken rung
    // from every wood trip (live 2026-12-09 11:15-11:17 JST, 「はしごと乗り降りする足場の地形を受信します」 at the entrance).
    // Cargo is consulted only for bulk stone. A newly opened room may
    // have no supply pair, so avoid a round trip that reads no slots.
    const bulk = FILL_BLOCKS.some(name => deficits[bare(name)] > 0)
    const usableRoom = plan.storage.find(room => room.layer === id)?.pairs.some(pair =>
      branch.storage?.pairs?.[pair.id] && (pair.purpose === 'supply' || bulk))
    if (Object.keys(deficits).length && !laddersPending(branch, have('ladder')) && usableRoom) {
      const out = await takeSupplies(ctx, branch, id, needs, storage)
      // The supply room behind a broken ladder: the ladders are made up here first (the shaft asks for them).
      if (!confirmed(out) && out?.code !== 'MINE_LADDER_SUPPLY') return out
      if (confirmed(out) && !first && actions.inventory()) {
        const target = needs.cobblestone + needs.cobbled_deepslate
        needs.cobbled_deepslate = Math.min(target, have('cobbled_deepslate'))
        needs.cobblestone = target - needs.cobbled_deepslate
      }
    }
    // Chests too: sixteen made for the lower room were stored at home by the return, and the room asked 32 planks
    // again, a wood search with the trees around cut out (live 2026-11-29 07:43-07:52 JST, 「planks 3/32 ← log 0/1」).
    const fromHome = await storage.takeHome?.({ ladder: needs.ladder, cobblestone_slab: needs.cobblestone_slab, stick: 7 * ladderBatches(needs.ladder, have('ladder')), chest: Math.max(needs.chest, firstPair) })
    if (fromHome) return (fromHome.progress?.confirmedTransferred ?? 0) > 0 && fromHome.status === 'completed'
      ? wait('MINE_HOME_SUPPLIES_RECEIVED') : fromHome
    // A refill up to 32 is not a reason to leave for wood while eight or more torches are carried and no wood is: the
    // coal for the cook waited on 4 planks, the planks on a tree, and the trees around were cut out (live 2026-11-29
    // 00:10-00:22 JST: 12 torches held, 「planks 0/4」 and three 48 m trips). The refill is asked again with wood in hand.
    const woodHeld = have('log') > 0 || have('planks') >= 2
    if (!shaftOnly && require('./mine-charcoal').shouldRefillAtHome(ctx, branch, actions.inventory()) && !insideMine(ctx, branch)) {
      branch.refillTorches = true
      needs.torch = 32
    }
    // Sixteen torches are two hours of corridor: the rest of the refill is not a climb out for logs to burn into
    // charcoal (live 2026-11-29 01:52 JST: torch 23 of 32, raw iron 10/26 in the bag, up the shaft for 「log 0/3」).
    const coalHeld = have('coal') > 0 || have('charcoal') > 0
    if (branch.refillTorches && have('torch') >= 16 && !coalHeld) {
      delete branch.refillTorches
      needs.torch = 8
    }
    if (branch.refillTorches && have('torch') >= 8 && !woodHeld) {
      delete branch.refillTorches
      needs.torch = 8
    }
    // With a few torches, no coal and no wood, the coal corridor itself is the way to the coal: the sticks are carried,
    // and the first coal mined makes torches there. Up to the surface for 7 logs to burn instead took the long wood
    // trips again (live 2026-11-29 02:26-02:32 JST: torch 7, stick 10, 「log 0/7」, three 48 m trips).
    // Four torches carry on without sticks too: sticks with no coal make no torch, and the climb out for two planks
    // was a 130 m walk home and back (live 2026-11-29 16:07-16:13 JST, 「raw_iron 2/21 ← planks 0/2 ← log 0/1」).
    // Overnight the surface furnace cannot be used. Apply the same
    // reserve as without wood so the mine can also collect exposed ore.
    // The work still requires every light and floor receipt.
    if (enoughLight() && have('torch') < needs.torch && !coalHeld &&
        (!woodHeld || insideMine(ctx, branch) && require('./mine-night').night(ctx))) {
      delete branch.refillTorches
      needs.torch = have('torch')
    }
    if (have('torch') < needs.torch) {
      branch.refillTorches = true
      // The same safe wall and receipt checks apply during a daytime
      // refit. No material is fetched for this optional local batch.
      if (!shaftOnly && !ctx.memory.recovery && !ctx.memory.lootRecovery && !ctx.shared?.mineCharcoal &&
          have('torch') < 8 && ctx.minePorts && require('./mine-commissioning').refitDiamonds(ctx, request) &&
          insideMine(ctx, branch)) {
        const time = require('./mine-night').night(ctx)?.phase.dayTime ?? 0
        const local = await require('./mine-light-refill').refill(ctx, branch, time)
        if (local) return wait('MINE_LIGHT_REFILL', local.reason)
      }
      return torches(needs.torch)
    }
    delete branch.refillTorches
    // Three quarters of a cobblestone refill is carried into the mine: the corridor gives stone as it goes. Short by nine
    // of 64, the Bot left the house on a long trip up a mountain for surface stone (live 2026-12-11 19:57-20:05 JST,
    // 「cobblestone を探して歩ける場所がまわりにないため、長距離移動で場所を変えます」 at 55/64, for an iron helmet).
    if (!first && have('cobblestone') < needs.cobblestone && have('cobblestone') >= Math.ceil(needs.cobblestone * COBBLE_ENOUGH)) needs.cobblestone = have('cobblestone')
    const missing = Object.entries(needs).find(([name, amount]) => have(name) < amount)
    if (!missing) {
      // Last, and on the way down only: the wall table's own table and wood (mine-table.js `kit`), for a few minutes.
      // Combat can leave the Bot just outside the cut. Finish the open
      // section first. A cave is neither a safe stand nor a trip down.
      const place = mineLocation(ctx, branch)
      const displaced = place && (branch.segmentTask || branch.vein) && place.feet.y < plan.shaft.topY - 3
      const kit = shortRun || place?.inside || displaced ? null : await carryKit()
      if (kit) return kit
      delete branch.refillCobblestone
      // Being able to continue with fewer torches or blocks does not
      // refill the supply room. Keep its read for the same outstanding
      // items until replenished, a deposit, a new need or a new life.
      if (branch.supplyChecked && Object.entries(requested).every(([name, amount]) => have(name) >= amount)) {
        delete branch.supplyChecked
        if (!await actions.save()) return wait('MINE_CHECKPOINT_FAILED')
      }
      return actions.done('MINE_SUPPLIES_READY', { layer: id, request, needs })
    }
    const [name, amount] = missing
    if (name === 'cobblestone') return acquire(name, amount)
    // Inside the mine, with the parts carried, a table carried (or made of the wood beyond the parts) goes into the
    // corridor's wall when it is wanted (mine-table.js): the slabs, ladders and chests are made there, also at night,
    // when the way out is held until the morning (mine-night.js). Without them the way to the surface comes first.
    const inside = insideMine(ctx, branch)
    if (inside) {
      const wood = partsWood(name, needs)
      if (wood === null || !await mineTable.carry(branch, { wood })) {
        if (stopped()) return interrupted('MINE_INTERRUPTED')
        const out = await surface(branch)
        if (out.result) return out.result
      }
    }
    // Collect the missing ingredients before going to the workbench. A
    // gather tick for wood can end outside and continue from there.
    if (name === 'ladder') {
      // In the mine only the batches of the wood carried: no tree is looked for from there.
      const own = Math.floor((have('stick') + 2 * have('planks') + 8 * have('log')) / 7)
      const batches = inside ? Math.max(1, Math.min(ladderBatches(amount, have(name)), own)) : ladderBatches(amount, have(name)), sticks = batches * 7
      if (have('stick') < sticks) return makeSticks(sticks)
      return craftAtTable(name, batches)
    }
    if (name === 'cobblestone_slab') {
      // The slabs the cobblestone in hand makes are made first: two short of the eighth batch, the Bot walked the house
      // for surface stone with no way to it, eleven times in three minutes, 「cobblestone 22/24」 (live 2026-12-05
      // 01:24-01:27 JST). Seven batches are 42 slabs, over the 12 that end the refill (mine-needs.js).
      // A full stack brought up from the supply room already meets the
      // refill. Use the same three-quarter carry limit as above when this
      // also supplies the missing floor, instead of walking home for 24 more.
      const reserve = branch.refillCobblestone && needs.cobblestone === 64 && have('cobblestone') >= 64
        ? Math.ceil(needs.cobblestone * COBBLE_ENOUGH) : needs.cobblestone
      const wanted = Math.min(8, Math.ceil((amount - have(name)) / 6)), spare = Math.floor((have('cobblestone') - reserve) / 3)
      // Below y 0 the slabs are made of the cobbled deepslate the corridor gives (mine-observed.js SLABS).
      const deep = Math.floor((have('cobbled_deepslate') - (needs.cobbled_deepslate ?? 0)) / 3)
      if (spare < 1 && deep >= 1) return craftAtTable('cobbled_deepslate_slab', Math.min(wanted, deep))
      const batches = spare >= 1 ? Math.min(wanted, spare) : wanted
      if (have('cobblestone') < batches * 3 + reserve) return acquire('cobblestone', batches * 3 + reserve)
      return craftAtTable(name, batches)
    }
    if (name === 'chest') {
      const own = inside ? Math.max(1, Math.floor((have('planks') + 4 * have('log')) / 8)) : 4
      const batches = Math.min(4, amount - have(name), own), missing = await planks(batches * 8)
      return missing ?? craftAtTable(name, batches)
    }
    return wait('MINE_SUPPLIES_MISSING')
  }
  return { ensure, refitKit }
}

module.exports = { createMineSupplies }
