'use strict'

// A crafting table set into the wall of the mine beside the Bot, for what is made at a table of what the bag holds
// (stone pickaxes for the rock, the corridor's floor slabs, ladders, chests), instead of the climb to a table on the
// surface.
//
// Each such craft climbed out of the mine to a table above (mine-supplies.js `station`, dragon-supplies.js `station`
// through mine-controller.js `beforeSurfaceSupply`), and from dusk on the climb is held until morning
// (mine-night.js). Live 2026-12-25 08:40-11:05 JST (plan 3ca68b347d83f0d158a9, Y48): in five of the eight nights the
// Bot stood in its mine for 5 to 9 of the night's 10 minutes, four of them on 「← stone_pickaxe 0/1」 and 「採掘場の入口へ
// 戻り、必要な資材を補給します」, with a crafting table, the cobblestone and the wood in the bag.
//
// Where the table goes: a cell beside the Bot's corridor cell at the corridor's own height. Over the mine's slab floor
// the feet stand half a block up (mine-geometry.js stepCells: the floor is a bottom slab at the layer's y - 1), so the
// cell the feet are counted in is the slab's; a niche there would open half a block into the corridor
// (station-room.js `wallSpots` counts that cell). The cell belongs to no part of the plan (classifyMineCell
// 'vein_candidate': no corridor, floor, chest, shaft, torch or torch support), and it is either a pocket the mine opened
// already (a vein cell, an earlier niche) on a solid floor, or plain rock whose other five sides are received, solid,
// dry and no falling block, so the niche opens nothing else into the corridor. The table is put down through the
// storage ports (operations.interactions.placeBlock), so the workstation record knows it, and taken back after the
// craft (player-workstation-runtime.js recoverAt after each craft at it, recoverNearby here). The table is the one
// carried, or one made in the bag's own grid of the wood carried beyond what the craft's own parts take (`wood`, in
// planks); it stays in the bag after (mine-carry.js banks no table). Nothing is fetched for it: without a table or
// the wood for one, without the parts, or with no such cell beside the Bot, the craft goes to the surface as before;
// a cell that refused, or a craft that made nothing there, rests this REST_MS.
const { classifyMineCell } = require('./mine-geometry')
const { insideMine } = require('./mine-location')
const { solid } = require('./mine-common')
const { confirmed, bottomSlab, miningStatus } = require('./mine-observed')
const { count: kitCount, matches } = require('../dragon-supply-kit')
const { createOpenStand } = require('../open-stand')

const TABLE = 'minecraft:crafting_table'
const OPEN = /^minecraft:(?:air|cave_air)$/
const ROCK = /^minecraft:(?:stone|deepslate|andesite|diorite|granite|tuff|cobblestone|cobbled_deepslate|dirt|calcite)$/
const SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]]
const AROUND = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]
const LIQUID = /water|lava/
const TORCH = /torch/
const NEAR = 4
const REST_MS = 10 * 60000
// What the mine takes down for this table (`kit`, asked by mine-supplies.js `ensure` on the surface once the mine's own
// supplies are ready): a crafting table and KIT_WOOD planks' worth of wood beyond it (planks; a log is four; a stick half
// a plank): eight stone pickaxes' sticks, or a chest. It is asked for KIT_MS at most on the way down; what was not got
// by then is let go for KIT_REST_MS, and inside the mine its lack is no climb out. A gap of KIT_GAP_MS from the end of one
// ask (`kitAsked`) to the next begins another way down. Live 2026-12-25 12:34-12:44 and 12:54-13:04 JST (Y24, the first nights with the wall table):
// the Bot had gone down with no table and no wood (the torch refill burnt the last logs to charcoal at 12:24), so the
// corridor's slabs (cobblestone 392 carried) and then a stone pickaxe (「planks 0/2 ← log 0/1」) waited for the morning.
const KIT_WOOD = 8, KIT_MS = 4 * 60000, KIT_REST_MS = 30 * 60000, KIT_GAP_MS = 60000

const count = (items, name) => kitCount(name, Array.isArray(items) ? items : [])
// Planks a bag's wood makes: its planks and four for each log.
const woodOf = items => count(items, 'planks') + 4 * count(items, 'log')

// A stone pick in hand is already paid for. Count each full half of
// its 131 uses as one stick, only against handles, never against the
// chest, workbench or the sticks needed for the next torch batch.
function refitWoodReady (bag, request) {
  if (request?.resource !== 'raw_iron' || request.targetHeld - count(bag, 'raw_iron') < 8 ||
      !count(bag, 'crafting_table')) return false
  const uses = bag.reduce((sum, i) => sum + (i?.count > 0 && i.name === 'minecraft:stone_pickaxe' &&
    i.durabilityKnown === true && Number.isFinite(i.durabilityRemaining) ? Math.max(0, i.durabilityRemaining) : 0), 0)
  const handles = Math.max(0, 2 * KIT_WOOD - Math.floor(2 * uses / 131))
  const lights = Math.ceil(Math.max(0, 32 - count(bag, 'torch')) / 4)
  return count(bag, 'stick') + Math.floor(woodOf(bag) / 2) * 4 >= handles + lights
}
// The corridor's air over the feet: the cell above a bottom slab the feet stand on, the feet's own cell on a full floor.
const levelOf = feet => Math.floor(feet.y + 0.55)

function createMineTable (ctx, actions = null, { localOnly = false } = {}) {
  const block = (x, y, z) => (typeof ctx.getBlock === 'function' ? ctx.getBlock(x, y, z) : actions?.block?.({ x, y, z })) ?? null
  // The expedition's shared state; a context without one keeps its notes here (nothing is added to the context).
  const local = {}
  const store = () => ctx.shared ?? local
  const now = () => (ctx.now ?? Date.now)()
  const openStand = createOpenStand({ getBlock: block, getFeet: () => ctx.getFeet?.(), walk: async () => false })
  const say = line => {
    if (store().mineTableSaid === line) return
    store().mineTableSaid = line
    ctx.log?.('採掘場: ' + line)
  }
  const items = () => {
    const inventory = typeof actions?.inventory === 'function' ? actions.inventory() : ctx.runtime?.inventory?.()
    return !store().inventoryUncertain && inventory?.known === true && inventory.uncertain !== true && Array.isArray(inventory.items) ? inventory.items : null
  }
  const branchOf = () => ctx.memory?.early?.mine?.branch ?? null
  const resting = () => {
    const note = store().mineTableRest
    const lastMine = note?.why === '採掘を停止してから操作してください。' && !stopped() && miningStatus(ctx.operations)
    if (lastMine && !lastMine.activeTarget && ['completed', 'idle', 'stopped', 'failed'].includes(lastMine.phase) ||
        note?.why === 'MINE_TOOL_SUPPLY' && require('../dig-tool').digTool(items(), 'minecraft:stone')) {
      delete store().mineTableRest
      return false
    }
    return now() < (note?.until ?? 0)
  }
  function rest (why) {
    const note = store().mineTableRest = { until: now() + REST_MS, why: String(why ?? '').slice(0, 120) }
    say(`坑道の中で作業台を使えなかったため（${note.why || '理由不明'}）、${REST_MS / 60000} 分は地上の作業台を使います`)
  }

  // A crafting table within NEAR cells that opens from where the Bot stands.
  function near () {
    const feet = ctx.getFeet?.()
    if (!feet) return null
    const at = { x: Math.floor(feet.x), y: levelOf(feet), z: Math.floor(feet.z) }
    let best = null, far = Infinity
    for (let dx = -NEAR; dx <= NEAR; dx++) for (let dz = -NEAR; dz <= NEAR; dz++) for (let dy = -2; dy <= 2; dy++) {
      const cell = { x: at.x + dx, y: at.y + dy, z: at.z + dz }
      if (block(cell.x, cell.y, cell.z)?.name !== TABLE) continue
      const d = Math.hypot(cell.x + 0.5 - feet.x, cell.y + 0.5 - feet.y, cell.z + 0.5 - feet.z)
      if (d < far && openStand.here(cell)) { best = cell; far = d }
    }
    return best
  }

  // The cells beside the feet the table may go into: pockets first, then rock to be dug. Only from a floor: not from a
  // rung of the shaft's ladder or in the air.
  function spots (plan, feet = ctx.getFeet?.()) {
    if (!feet || !plan) return []
    const at = { x: Math.floor(feet.x), y: levelOf(feet), z: Math.floor(feet.z) }
    const under = block(at.x, Math.floor(feet.y - 0.05), at.z)
    if (under?.known !== true || /^minecraft:(?:air|cave_air|void_air|ladder|water|lava|flowing_water|flowing_lava|scaffolding)$/.test(under.name ?? '')) return []
    const known = cell => block(cell.x, cell.y, cell.z)?.known === true
    const out = []
    for (const [dx, dz] of SIDES) {
      const cell = { x: at.x + dx, y: at.y, z: at.z + dz }, here = block(cell.x, cell.y, cell.z)
      if (here?.known !== true || here.extra?.length || classifyMineCell(plan, cell).role !== 'vein_candidate') continue
      const others = AROUND.filter(([ox, , oz]) => !(ox === -dx && oz === -dz)).map(([ox, oy, oz]) => ({ x: cell.x + ox, y: cell.y + oy, z: cell.z + oz }))
      if (others.some(p => !known(p))) continue
      const wet = others.some(p => { const b = block(p.x, p.y, p.z); return LIQUID.test(b.name ?? '') || b.extra?.some(layer => LIQUID.test(layer?.name ?? '')) })
      // No torch on any side of it, the corridor's own included: one hung on its face falls with the dig.
      const lit = [...others, at].some(p => TORCH.test(block(p.x, p.y, p.z)?.name ?? ''))
      if (wet || lit) continue
      const floor = block(cell.x, cell.y - 1, cell.z)
      // A new niche opens nothing of the shaft's and no chest's side. Beside a corridor still to be dug it is a cave
      // cell that corridor's finish closes as any other (mine-lighting.js `boundary`); the table never stays in it
      // (`back`).
      const apart = others.every(p => classifyMineCell(plan, p).role !== 'shaft' && !/chest|shulker|barrel/.test(block(p.x, p.y, p.z)?.name ?? ''))
      if (OPEN.test(here.name ?? '') && solid(floor)) out.push({ ...cell, dig: false })
      else if (ROCK.test(here.name ?? '') && !here.protected && !here.protectionSource && apart && others.every(p => solid(block(p.x, p.y, p.z)))) out.push({ ...cell, dig: true })
    }
    return out.sort((a, b) => Number(a.dig) - Number(b.dig))
  }

  // In the middle of a storage room the walls are several blocks away.
  // Walk only to an open aisle on an already received bottom slab of this
  // level. The placement cell is re-evaluated from the actual new stand.
  function wallStands (branch) {
    const feet = ctx.getFeet?.(), plan = branch?.plan
    if (!feet || !plan || branch.pendingAction || branch.vein || typeof actions?.walk !== 'function') return []
    const y = levelOf(feet), stands = []
    if (!plan.layers?.some(layer => layer.y === y)) return []
    for (let x = Math.floor(feet.x) - NEAR; x <= Math.floor(feet.x) + NEAR; x++) {
      for (let z = Math.floor(feet.z) - NEAR; z <= Math.floor(feet.z) + NEAR; z++) {
        const gap = Math.hypot(x + 0.5 - feet.x, z + 0.5 - feet.z)
        if (gap < 0.7 || gap > NEAR + 0.3 || !bottomSlab(block(x, y - 1, z))) continue
        if (![y, y + 1].every(h => { const b = block(x, h, z); return b?.known === true && !b.extra?.length && OPEN.test(b.name) })) continue
        if (!['storage', 'main', 'branch'].includes(classifyMineCell(plan, { x, y, z }).role)) continue
        const to = { x: x + 0.5, y: y - 0.5, z: z + 0.5 }
        if (spots(plan, to).length) stands.push({ gap, to })
      }
    }
    return stands.sort((a, b) => a.gap - b.gap).slice(0, 3).map(entry => entry.to)
  }

  const stopped = () => ctx.cancelled?.() === true || ctx.signal?.aborted === true
  const ports = () => require('../player-storage-ports').createStoragePorts({ operations: ctx.operations, getBlock: block, getFeet: ctx.getFeet,
    getInventory: () => { const bag = items(); return bag ? { known: true, items: bag } : null }, disposed: stopped, ...(ctx.sleep ? { sleep: ctx.sleep, now } : {}) })

  // Whether a craft whose parts take `wood` planks would be made here: inside the mine, not resting, and a table carried,
  // standing near, or made of the wood beyond those planks.
  function ready (branch = branchOf(), { wood = 0 } = {}) {
    if (resting() || !branch?.plan || !localOnly && !insideMine(ctx, branch)) return false
    const bag = items()
    if (localOnly) return !!bag && (count(bag, TABLE) > 0 || !!near())
    return !!bag && (count(bag, TABLE) > 0 || !!near() || woodOf(bag) - wood >= 4)
  }

  // A table this mine left standing (its craft cut off, by a fight or the end of the step) is taken back when the Bot
  // is by it again, before another is made: left in the wall it would hold the finish of a corridor beside it.
  async function reclaim () {
    const left = store().mineTablePlaced, feet = ctx.getFeet?.()
    if (!left || stopped()) return
    const there = block(left.x, left.y, left.z)
    if (there?.known === true && there.name !== TABLE) { delete store().mineTablePlaced; return }
    if (!feet || Math.hypot(left.x + 0.5 - feet.x, left.z + 0.5 - feet.z) > NEAR || Math.abs(left.y - levelOf(feet)) > 1) return
    await back()
  }

  // A table in the bag (or standing near) for the craft, made of the wood beyond `wood` planks when none is carried.
  async function carry (branch = branchOf(), { wood = 0 } = {}) {
    await reclaim()
    if (!ready(branch, { wood }) || stopped()) return false
    if (count(items(), TABLE) > 0 || near()) return true
    const hands = ports()
    // The table of the planks beyond the parts' own, after planks of one log at a time where they are short (or of
    // another kind than the table takes).
    for (let tries = 0; tries < 4 && !stopped() && count(items(), TABLE) < 1; tries++) {
      const bag = items()
      if (!bag) return false
      if (count(bag, 'planks') - wood >= 4 && await hands.craftSmall(TABLE, 1)) break
      const log = bag.find(item => matches('log', item))
      if (!log || !await hands.craftPlanks(log.name, 1)) return false
    }
    const made = count(items(), TABLE) > 0
    if (made) say('坑道の中で使う作業台を、持っている木で作りました')
    return made
  }

  // → { cell, placed } with a table standing within reach for this craft, or null (the craft goes to the surface).
  async function set (branch = branchOf(), { wood = 0 } = {}) {
    if (!await carry(branch, { wood }) || stopped()) return null
    const standing = near()
    if (standing) return { cell: standing, placed: false }
    return install(branch, TABLE)
  }

  async function setFurnace (branch = branchOf()) {
    if (!branch?.plan || stopped() || !insideMine(ctx, branch) || count(items(), 'furnace') < 1 ||
        require('../station-yard').inHomeYard(ctx)) return null
    return install(branch, 'minecraft:furnace')
  }

  async function install (branch, name) {
    const furnace = name === 'minecraft:furnace'
    const hands = ports()
    let cells = spots(branch.plan).slice(0, 3)
    if (!cells.length && !localOnly) for (const to of wallStands(branch)) {
      const moved = await actions.walk(to)
      if (stopped() || moved?.status === 'interrupted') return null
      if (!confirmed(moved)) continue
      cells = spots(branch.plan).slice(0, 3)
      if (cells.length) break
    }
    // Nothing beside the Bot here (in the shaft's bay, the storage room): the craft goes the old way, and is looked at
    // again from the next place.
    if (!cells.length) { if (!furnace) say('ここでは坑道の横に作業台を置けるマスがないため、地上の作業台を使います'); return null }
    let why = null
    for (const cell of cells) {
      if (stopped()) return null
      if (cell.dig) {
        const dug = typeof actions?.mine === 'function' ? await actions.mine({ x: cell.x, y: cell.y, z: cell.z }) : null
        if (stopped()) return null
        if (!confirmed(dug)) { why = dug?.detail ?? dug?.reason ?? dug?.code ?? '横の壁を掘れません'; continue }
      }
      const at = { x: cell.x, y: cell.y, z: cell.z }
      const stock = count(items(), name)
      if (await hands.place(at, name)) {
        if (furnace) return !stopped() && items() && count(items(), name) === stock - 1 ? { cell: at, placed: true } : null
        store().mineTablePlaced = { ...at }
        say(`作業台を坑道の横 (${at.x}, ${at.y}, ${at.z}) に置き、地上へ上がらずにここで作ります`)
        return { cell: at, placed: true }
      }
      if (stopped()) return null
      why = hands.refusal() ?? '作業台を置けません'
      if (!hands.placementRetrySafe()) break
    }
    if (!furnace && !stopped()) rest(why ?? '作業台を置けません')
    return null
  }

  // The next thing of the kit to ask for, { name, amount } (amount: the count to hold), or null: carried, let go for now,
  // or the bag unknown.
  function kit () {
    const bag = items()
    if (!bag) return null
    const state = store(), at = now()
    if (at < (state.mineKitRest ?? 0)) return null
    const table = count(bag, TABLE) > 0, request = branchOf()?.request
    // An extra diamond landing can be commissioned on the same trip.
    // Sticks help with tools, but only planks or logs can make its pair.
    const branch = branchOf()
    const carryPair = ctx.shared?.expeditionStarterOnly && request?.resource === 'raw_iron' &&
      !branch.lobbyReady?.[request.layer] && branch.plan && require('./mine-commissioning').firstCargoPair(branch.plan, request.layer, request)
    // The outpost rechecks both chests before departure if the mine
    // uses them. Do not also fetch the wood to craft the carried pair.
    const wantsPair = carryPair || (ctx.shared?.expeditionStarterOnly && require('./mine-commissioning').gearDiamonds(request))
    const room = wantsPair ? Math.max(0, 2 - count(bag, 'chest')) * 8 : 0
    // A long iron order starting with eight torches spent six of the
    // pick handles as soon as it found coal. Reserve one stick for each
    // batch of four torches, at most one more log on this surface trip.
    const longIron = ctx.shared?.expeditionStarterOnly && request?.resource === 'raw_iron' &&
      request.targetHeld - count(bag, 'raw_iron') >= 8
    if (longIron && !room && refitWoodReady(bag, request)) { delete state.mineKit; return null }
    // Four of the logs stay when the mine burns its own torches (mine-light-refill.js): six more than the pick handles'.
    // Not once the diamonds or the pick made of them are carried: the way down is then for the obsidian.
    const lights = !longIron && count(bag, 'torch') < 24 && !count(bag, 'diamond_pickaxe') && count(bag, 'diamond') < request?.targetHeld && require('./mine-commissioning').lostPick(ctx, request) ? 24 : 0
    const handles = KIT_WOOD + lights + (longIron ? Math.ceil(Math.max(0, 32 - count(bag, 'torch')) / 8) : 0)
    const wood = woodOf(bag) + Math.min(handles - lights, Math.floor(count(bag, 'stick') / 2))
    if (table && wood >= handles + room) { delete state.mineKit; return null }
    const last = state.mineKit, since = last && at - last.at <= KIT_GAP_MS ? last.since : at
    if (at - since >= KIT_MS) {
      delete state.mineKit
      state.mineKitRest = at + KIT_REST_MS
      say(`坑道で使う作業台と木材を ${KIT_MS / 60000} 分で用意できなかったため、${KIT_REST_MS / 60000} 分は持たずに採掘場へ下ります`)
      return null
    }
    state.mineKit = { since, at }
    // The wood first, the table's four planks with it; then the table, made of it.
    const want = handles + room + (table ? 0 : 4)
    if (wood < want) return { name: 'log', amount: count(bag, 'log') + Math.ceil((want - wood) / 4) }
    return { name: 'crafting_table', amount: 1 }
  }
  // The end of an ask for the kit: a gather can walk to a tree within one ask.
  function kitAsked () { const k = store().mineKit; if (k) k.at = now() }

  // The table this mine put down is taken back for the next craft; true when one came back.
  async function back () {
    if (stopped()) return false
    let results = null
    try { results = await ctx.operations?.playerWorkstations?.recoverNearby?.({ tablesOnly: true }) } catch { results = null }
    const came = Array.isArray(results) && results.some(result => result?.phase === 'completed')
    const left = store().mineTablePlaced
    if (!left) return came
    const standing = block(left.x, left.y, left.z)
    if (standing?.known === true && standing.name !== TABLE) { delete store().mineTablePlaced; return came }
    if (stopped() || standing?.known !== true || typeof actions?.mine !== 'function') return came
    // Not taken back through the workstation record (the pickup refused or not offered): dug as the mine digs its rock,
    // it drops beside the Bot. A table left in the wall would hold the corridor's finish (mine-lighting.js).
    const dug = await actions.mine({ x: left.x, y: left.y, z: left.z })
    if (!confirmed(dug)) return came
    delete store().mineTablePlaced
    return true
  }

  return { set, setFurnace, back, carry, reclaim, ready, near, spots, wallStands, rest, resting, kit, kitAsked }
}

// A diamond recipe with every ingredient in hand uses no planks, so a
// missing workbench can be made from spare wood. The wake-up and the
// craft must agree that a received stand and a usable wall are available.
function diamondTable (ctx) {
  const refit = require('./mine-commissioning').refitDiamonds(ctx, ctx.memory?.early?.mine?.branch?.request)
  if (!ctx.shared?.expeditionStarterOnly || (!refit && ctx.memory?.goal?.key !== 'early.diamond') ||
      !ctx.minePorts || ctx.shared.inventoryUncertain || !ctx.getBlock) return null
  const branch = ctx.memory.early?.mine?.branch
  if (!branch?.plan || branch.segmentTask || branch.vein || branch.pendingAction || branch.retiring) return null
  const bag = ctx.runtime.inventory?.()
  if (!bag?.known || bag.uncertain || !Array.isArray(bag.items)) return null
  const { GEAR, nextGearNeed } = require('../player-diamond-gear')
  const worn = ctx.runtime.armor?.()
  let piece = nextGearNeed({ items: bag.items, worn })
  if (!piece && worn?.known && Array.isArray(worn.worn) &&
      count(bag.items, 'diamond_pickaxe') < require('../dragon-supply-kit').outpostPickGoal(ctx)) {
    piece = GEAR.find(p => p.output === 'diamond_pickaxe')
  }
  if (!piece || count(bag.items, 'diamond') < piece.diamonds || count(bag.items, 'stick') < piece.sticks) return null
  const table = createMineTable(ctx, ctx.minePorts)
  if (!table.ready(branch) || !(table.near() || table.spots(branch.plan).length || table.wallStands(branch).length)) return null
  return { table, output: piece.output }
}

module.exports = { createMineTable, diamondTable, levelOf, woodOf, refitWoodReady, REST_MS, KIT_WOOD, KIT_MS, KIT_REST_MS }
