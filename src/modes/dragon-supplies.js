'use strict'

const { createStoragePorts } = require('./player-storage-ports')
const { bestWool } = require('./house/house-needs')
const { createHousePorts } = require('./house/house-ports')
const { createContainerPorts } = require('./return/container-ports')
const { approach, findCells, inView, collect, collectSafeNearbyDiamond, SOURCES, MOBS } = require('./dragon-supply-gather')
const { createDragonBrewing } = require('./dragon-brew')
const refitIron = require('./stronghold/refit-iron')
const TOPPED = new Set(['arrow', 'food', 'cobblestone'])
const OTHER_KIT_FLOOR = { arrow: 32, food: 8, cobblestone: 32 }
const NETHER_OPTIONAL = new Set(['bow', 'shield', 'flint_and_steel'])
const { NETHER_FOOD_ENTER, NETHER_FOOD_MIN } = require('./nether/nether-food')
const kitCommit = require('./nether/kit-commit')
const { toolWanted: kitTool } = require('./nether/kit-tools')
const { home, end, endLight, countOrBetter, nether, spare, combined, compactReserveKit, matches, count, full, bare, homeCarryNeed, hasWorkingPick } = require('./dragon-supply-kit')
const { provisionFood } = require('./dragon-early-food')
const { placeStation } = require('./station-room')
const { homeFurnace } = require('./station-yard')
const { reserveRoom, recoveryOrder, returnKit, mealsEnough } = require('./dragon-reserve-room')
const { createOpenStand } = require('./open-stand')

const { ingredient, smelted, small, pickFor, arrowBatch, stickBatch } = require('./dragon-supply-recipes')
const { diggerWanted } = require('./dig-tool')
const { openAbove } = require('./player-surface')
const { weaponWanted } = require('./carry-weapon')
const { noteReserve } = require('./dragon-reserve-seen')
const mining = require('./mining/mine-controller')
const { supportsResource } = require('./mining/mine-layers')
const { reservedShaftCell, insideMine } = require('./mining/mine-location')
const { mineWorldScope, sameWorld } = require('./mining/mine-state')
const { occupied } = require('./mining/mine-carry')
const homeIron = require('./dragon-home-iron')
// Gravel taken from a chest for flint: ten digs give about one flint, and the arrows ask for one flint at a time.
const SIFT_GRAVEL = 16
const BANKED_ORE = /^(?:raw_(?:iron|gold|copper)|iron_ingot|gold_ingot|coal|diamond)$/
const COMMON_SURFACE = new Set(['log', 'planks', 'stick', 'cobblestone', 'sand'])
const DIGGER = { stage: 'digger', target: 'stone_pickaxe', code: 'NOT_MADE' }
const WOOD = { stage: 'digger', target: 'log', code: 'NOT_FOUND' }
const SWORD = { stage: 'weapon', target: 'stone_sword', code: 'NOT_MADE' }
const SWORD_WOOD = { stage: 'weapon', target: 'log', code: 'NOT_FOUND' }
const DIGGER_SAYS = { flag: 'dragonDiggerWood', wood: '岩を掘る石のツルハシの棒がないため、掘り始める前に原木を1本取ります（良いツルハシは、それが要るブロックに残します）', made: '岩を掘るための石のツルハシを作りました（良いツルハシは、それが要るブロックに残します）', none: '石のツルハシにする木が近くに見つからないため、持っているツルハシで掘り進みます' }
const SWORD_SAYS = { flag: 'dragonSwordWood', wood: '武器がなく、石の剣にする木も足りないため、先に原木を1本取ります', made: '武器がないため、石の剣を作りました', none: '石の剣にする木が近くに見つからないため、武器なしで作業を続けます' }
const pending = reason => ({ done: false, reason })
const done = reason => ({ done: true, reason })

function createDragonSupplies (ctx) {
  const { operations, runtime, getBlock, cancelled } = ctx
  const getInventory = () => {
    const inv = runtime.inventory()
    return !ctx.shared.inventoryUncertain && inv?.known === true && inv.uncertain !== true ? inv : null
  }
  const rows = () => (getInventory()?.items ?? []).map(row => ({ ...row, metadata: row.metadata ?? runtime.dragonItems?.rawItem(row.slot)?.metadata }))
  const held = name => name === 'wool' ? bestWool(rows()) : count(name, rows())
  const worn = () => {
    const armor = runtime.armor?.(), result = armor?.known ? (armor.worn ?? []).filter(i => i.name).map(i => ({ ...i, count: 1 })) : []
    if (armor?.offhand?.name) result.push({ ...armor.offhand, count: 1 })
    return result
  }
  // One memory of received chest contents with the return and the storage (mode-runtime.js): what any of them last received of a chest.
  const deps = { operations, getFeet: ctx.getFeet, getBlock, getInventory, disposed: cancelled, memory: ctx.shared.playerChestMemory ??= { seen: new Map() }, ...(ctx.sleep ? { sleep: ctx.sleep, now: ctx.now } : {}) }
  const reserved = cell => {
    // Cells a step names as its own way (the nether tunnel's dug cells, nether/tunnel-picks.js): no station stands in them.
    if (ctx.stationKeepOut?.(cell) === true) return true
    if (require('./house/waterguard-site').reservedCell(ctx.memory?.early?.waterguard, cell)) return true
    const plan = ctx.memory?.early?.mine?.branch?.plan
    return reservedShaftCell(plan, cell) && sameWorld(plan.scope, mineWorldScope(runtime.mineState?.() ?? runtime.raw?.()))
  }
  const bench = createStoragePorts({ ...deps, reservedPlacement: reserved }), house = createHousePorts(deps), box = createContainerPorts(deps)
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
  // Why the last step of this run did nothing (a refused open click, …): shown with the reason, so a stall is not silent.
  let trouble = null
  // A furnace that stands near and cannot be opened from anywhere the Bot can stand: one failure of that furnace
  // for the goal's ledger (three, and it is spent). Live 2026-11-20 02:55-03:03 JST: underground, a furnace in
  // the bag, raw iron and fuel in hand, and a furnace within eight blocks that no walk reached. Every two seconds
  // the smelt was asked of that furnace and refused (「かまど: 操作対象が手の届く範囲外です。」) for eight minutes,
  // until the pinned item ran out; the held furnace was never put down.
  const stand = createOpenStand({ getBlock, getFeet: ctx.getFeet, walk: to => ctx.hands.walk(to) })
  const shut = cell => ({ stage: 'station', target: [cell.x, cell.y, cell.z].join(','), code: 'STATION_NOT_OPENED' })

  const stations = name => findCells(ctx, b => b.name === full(name) || name === 'furnace' && b.name === 'minecraft:lit_furnace', 8, 3)
  const available = cell => ctx.goal?.spent?.(shut(cell)) !== true

  // A table carried into the mine (mine-supplies.js takes one down), for any craft at a table there: it goes into the
  // corridor's wall beside the Bot (mining/mine-table.js), so that the craft climbs out of the mine only where no cell
  // for it is beside the Bot, and is not held until the morning at night (mine-night.js). Only a ready diamond
  // recipe may also use a table made from the spare wood here.
  function carriedWallTable () {
    const branch = ctx.memory?.early?.mine?.branch
    if (!ctx.minePorts || !branch?.plan || runtime.raw?.()?.dimension !== 'overworld' || !insideMine(ctx, branch)) return null
    if (!held('crafting_table')) {
      const gear = require('./mining/mine-table').diamondTable(ctx)
      return gear && activeAcquire.has(gear.output) ? gear.table : null
    }
    const table = require('./mining/mine-table').createMineTable(ctx, ctx.minePorts)
    return table.resting() ? null : table
  }

  async function station (name, { existingOnly = false, fieldCook = false, alreadyHere = null, resumeIron = false } = {}) {
    // The table the mine sets into its corridor's wall for this craft (mining/mine-table.js): no climb out of the mine,
    // and no other table is put down, made or walked to; after a craft took it back it is set beside the Bot again.
    const mineTable = name === 'crafting_table' && typeof ctx.mineCraftHere?.set === 'function'
    if (name === 'crafting_table' && !mineTable && !existingOnly && !alreadyHere) {
      const wall = carriedWallTable()
      const cell = wall && !cancelled() ? (await wall.set())?.cell ?? null : null
      if (cell || cancelled()) return cell
    }
    const returning = mineTable ? null : await mining.beforeSurfaceSupply(ctx)
    if (returning) { trouble = returning.reason; return null }
    if (alreadyHere) return alreadyHere()
    const saved = ctx.memory?.early
    const previous = name === 'brewing_stand' && saved?.brewingStand
    if (previous && runtime.raw().dimension === 'overworld') {
      const b = getBlock(previous.x, previous.y, previous.z)
      const far = Math.hypot(ctx.getFeet().x - previous.x, ctx.getFeet().z - previous.z)
      if (far > 16 && !cancelled()) {
        if (!operations.quarry.travelStatus().busy) await ctx.travelTo({destination:{x:previous.x,z:previous.z}}, {aborted:cancelled})
        return null
      }
      if (b?.known !== true || b.name === full(name)) {
        if (b?.known && await approach(ctx,previous)) return previous
        return null
      }
      delete saved.brewingStand
    }
    function remember (cell) {
      if (saved && name === 'brewing_stand' && runtime.raw().dimension === 'overworld') saved.brewingStand = {x:cell.x,y:cell.y,z:cell.z}
      return cell
    }
    // A furnace standing nearby is used from where its open click has a line (open-stand.js: the rule of the click
    // itself). One that gave no such place three times is left for another, or for the held one to be put down.
    const near = name === 'furnace' ? refitIron.furnaceFor(ctx, stations(name), available, resumeIron) : stations(name).find(available)
    // A crafting table too: the house's table seen through no line from where the walk ended gave 「作業台への既知の視線が
    // ありません」 ten times a second (live 2026-11-29 05:24 JST); the open stand puts the Bot where the click has a line.
    if (near && (name === 'furnace' || name === 'crafting_table')) {
      if (!(fieldCook && name === 'crafting_table' && stand.here(near))) await approach(ctx, near)
      if (cancelled()) return null
      if (await stand.go(near, cancelled)) return remember(near)
      if (cancelled()) return null
      const noted = ctx.goal?.fail?.(shut(near), { paceMs: 10000 })
      trouble = `${name === 'furnace' ? 'かまど' : '作業台'} (${near.x}, ${near.y}, ${near.z}) を開けられる場所に立てません`
      if (noted?.exhausted) ctx.log?.(`プレイヤーモード: かまど (${near.x}, ${near.y}, ${near.z}) を開けられる場所に ${noted.count} 回立てなかったため、このかまどは使いません（ほかのかまどを使うか、持っているかまどを置きます）`)
      return null
    }
    if (near) { await approach(ctx, near); return remember(near) }
    if (mineTable) return cancelled() ? null : (await ctx.mineCraftHere.set())?.cell ?? null
    if (existingOnly) return null
    // Near the house the house's furnace is used; no portable one is put down beside it (station-yard.js).
    if (name === 'furnace') {
      // The door on the way lost its button and nothing to make one is carried: a plank first (door-button-fix.js),
      // before the walk to the house's furnace, which would take the Bot back to the door between the steps to a tree
      // (live 2026-12-09 04:28-04:29 JST, 「木を用意します」 then the door again).
      if (require('./house/door-button-fix').buttonWantsPlank((ctx.now ?? Date.now)()) && !held('planks') && !rows().some(i => /button$/.test(i.name ?? ''))) {
        trouble = '拠点の扉のボタンを作る板材がないため、木を用意します'
        if (ctx.shared?.buttonPlankSaid !== true) { if (ctx.shared) ctx.shared.buttonPlankSaid = true; ctx.log?.('プレイヤーモード: ' + trouble) }
        await acquire('planks', 1)
        return null
      }
      if (ctx.shared) delete ctx.shared.buttonPlankSaid
      const home = await homeFurnace(ctx)
      if (home?.at) return remember(home.at)
      if (home) { trouble = home.reason; return null }
    }
    if (!held(name)) { await acquire(name, 1, { fieldCook }); return null }
    // Open cells first; in a one-wide tunnel a niche is mined for it (station-room.js).
    const pos = await placeStation({ getBlock, reserved, feet: ctx.getFeet(), getFeet: ctx.getFeet, place: cell => bench.place(cell, full(name)), retrySafe: () => bench.placementRetrySafe(), why: () => bench.refusal(), hands: ctx.hands, cancelled, log: ctx.log, label: name === 'crafting_table' ? '作業台' : name === 'furnace' ? 'かまど' : name,
      buildWalk: ctx.hands?.block ? require('./player-build-walk').createBuildWalk({ hands: ctx.hands, getHouse: () => ctx.shared?.playerHouse, log: ctx.log }) : null })
    return pos ? remember(pos) : null
  }

  async function useWater (item, pos, { stay = false } = {}) {
    const stack = rows().filter(i => i.name === full(item)).sort((a, b) => a.count - b.count || Number(b.slot < 9) - Number(a.slot < 9))[0]
    if (!stack || !pos || cancelled()) return false
    const { nearbyStands, standable, eyeAt, read } = require('./house/waterguard-placement-plan')
    const { interactionSightError } = require('../actions/interaction-sight')
    const feet = ctx.getFeet?.()
    const point = { x: pos.x + 0.5, y: pos.y + (item === 'water_bucket' ? 1 : 0.875), z: pos.z + 0.5 }
    const canUseFrom = at => {
      if (!at) return false
      const eye = eyeAt(at)
      return eye.y > point.y && Math.hypot(eye.x - point.x, eye.y - point.y, eye.z - point.z) <= 4.3 &&
        !interactionSightError(p => read(getBlock, p), eye, point, pos)
    }
    if (!canUseFrom(feet)) {
      if (stay) return false
      let stood = false
      if (typeof ctx.hands?.walk === 'function') {
        const stands = nearbyStands(getBlock, pos, feet).filter(at => standable(getBlock, at) && canUseFrom(at)).slice(0, 6)
        for (const at of stands) {
          if (cancelled()) return false
          try { if (await ctx.hands.walk({ x: at.x + 0.5, y: at.y, z: at.z + 0.5 }) && canUseFrom(ctx.getFeet?.())) { stood = true; break } } catch {}
        }
      }
      if (!stood && !await approach(ctx, pos)) return false
      if (cancelled()) return false
    }
    const equipped = await operations.inventory.equip(stack.slot)
    const slot = equipped?.slot ?? stack.slot
    if (cancelled() || slot > 8 || !rows().some(i => i.slot === slot && i.name === full(item))) return false
    try {
      await operations.interactions.useDragonItem({ item: full(item), position: { x:pos.x,y:pos.y,z:pos.z }, slot })
      return !cancelled()
    } catch { return false }
  }
  // The stone pickaxe for digging rock (dig-tool.js `diggerWanted`), and the way to it that is open now.
  // DIGGER: its parts are carried, it is made. WOOD: the cobblestone is carried and no stick, plank or log; a log
  // is fetched where that is a short walk: one in view, or the open sky overhead (a tree is looked for as any other
  // material is; a head under ground, a roof or unreceived cells is not the open sky). Underground with no log in
  // view nothing is fetched and the digging goes on with what is carried. A way that failed three times is left.
  // The way open now to a stone tool of the Bot's own making: `made` with its parts carried, `wood` where a log is
  // a short walk, null where neither is or the way failed three times.
  const sky = () => {
    if (insideMine(ctx, ctx.memory?.early?.mine?.branch)) return false
    const feet = ctx.getFeet()
    return !!feet && openAbove(getBlock, Math.floor(feet.x), Math.floor(feet.y + 0.001), Math.floor(feet.z))
  }
  const wayTo = (want, made, wood) => want === 'make' ? (ctx.goal?.spent?.(made) === true ? null : made) : ctx.goal?.spent?.(wood) === true || insideMine(ctx, ctx.memory?.early?.mine?.branch) ? null : inView(ctx, 'log').length > 0 || sky() || require('./dig-tool').premiumRock(rows()) ? wood : null
  function digger () {
    const want = diggerWanted(rows(), held)
    return want && (held('crafting_table') || bench.tableNear()) ? wayTo(want, DIGGER, WOOD) : null
  }
  // A stone sword when no weapon is carried (carry-weapon.js), by the same ways.
  function weapon () {
    const want = getInventory() ? weaponWanted(rows(), held, { table: () => held('crafting_table') > 0 || !!bench.tableNear(), wooden: ctx.shared.waterguardAutoBuild === true }) : false
    if (!want) return null
    ctx.shared.dragonSwordItem = want === 'make_wooden' ? 'wooden_sword' : 'stone_sword'
    const way = wayTo(want === 'make_wooden' ? 'make' : want, SWORD, SWORD_WOOD)
    if (way || want === 'wood') return way
    // Unarmed with the parts carried, a spent way is tried again every five minutes: being unarmed is what kills
    // (live 2026-11-26 05:17-05:33 JST: the way spent after three tries, then sixteen minutes unarmed in the mine
    // among spiders, zombies and skeletons at 12 health).
    if (!require('./player-flee').unarmed(getInventory())) return null
    const at = (ctx.now ?? Date.now)()
    if (at < (ctx.shared.dragonSwordRetryAt ?? 0)) return null
    ctx.shared.dragonSwordRetryAt = at + 5 * 60000
    return SWORD
  }
  // One try at such a tool. A look that brought it no nearer (no log, no stick made, no table put down) is a failed
  // try; after three the way is left. True once the tool is in the bag.
  async function own (item, way, wood, says) {
    const parts = () => [held(item), held('stick'), held('planks'), held('log'), held('crafting_table'), !!bench.tableNear()].join()
    const before = held(item), was = parts()
    if (way === wood && !ctx.shared[says.flag]) { ctx.shared[says.flag] = true; ctx.log?.('プレイヤーモード: ' + says.wood) }
    // With the planks for it carried and no table carried or near, the table is made in the bag first, so the tool is
    // made here and the search for a table does not walk off to one far away (live 2026-11-26 05:14-05:17 JST: three
    // tries at the stone sword, each a trip, then the way was spent and the Bot went back into the mine unarmed).
    if (way !== wood && !held('crafting_table') && !bench.tableNear() && !cancelled()) {
      if (held('planks') < 4 && held('log') > 0) await acquire('planks', 4)
      if (held('planks') >= 4 && !cancelled()) await bench.craftSmall(full('crafting_table'), 1)
    }
    await acquire(item, before + 1)
    if (held(item) > before) { delete ctx.shared[says.flag]; ctx.log?.('プレイヤーモード: ' + says.made); return true }
    if (!cancelled() && parts() === was && ctx.goal?.fail?.(way, { paceMs: way === wood ? 20000 : 15000 })?.exhausted && way === wood) { delete ctx.shared[says.flag]; ctx.log?.('プレイヤーモード: ' + says.none) }
    return false
  }
  // The step of the runtime before other work (dragon-runtime.js): null with a weapon carried or no way to one.
  async function arm (way = weapon()) {
    if (!way) return null
    const item = ctx.shared.dragonSwordItem ?? 'stone_sword'
    const spare = item === 'stone_sword' && rows().some(i => i?.count > 0 && /_(?:sword|axe)$/.test(i.name))
    const words = spare ? { ...SWORD_SAYS, made: '予備の石の剣を作りました' }
      : item === 'wooden_sword' ? { ...SWORD_SAYS, made: '武器がないため、木の剣を作りました' } : SWORD_SAYS
    // The parts are made one step a look (planks, then sticks, then a table, then the sword): with the next look five
    // minutes off, the Bot stayed unarmed beside a zombie for twenty (live 2026-11-29 22:00-22:22 JST). The steps go on
    // in this look while each changes what is carried.
    for (let step = 0; step < 4 && !cancelled(); step++) {
      const before = [held(item), held('stick'), held('planks'), held('log'), held('crafting_table')].join()
      if (await own(item, way, SWORD_WOOD, words)) break
      if ([held(item), held('stick'), held('planks'), held('log'), held('crafting_table')].join() === before) break
    }
    return { phase: 'working', reason: spare ? '予備の石の剣を用意しています。' : item === 'wooden_sword' ? '武器がないため、木の剣を用意しています。' : '武器がないため、石の剣を用意しています。' }
  }
  async function fill (name) {
    const vessel = name === 'water_bucket' ? 'bucket' : 'glass_bottle'
    if (!held(vessel)) { await acquire(vessel, 1); return }
    const isSource = b => b?.known === true && /^minecraft:(?:flowing_)?water$/.test(b.name ?? '') && (b.properties?.liquid_depth?.value ?? b.properties?.liquid_depth) === 0 && !b.extra?.length
    const isOpenAbove = p => {
      const above = getBlock(p.x, p.y + 1, p.z)
      return above?.known === true && /^minecraft:(?:air|cave_air|void_air)$/.test(above.name ?? '') && !above.extra?.length
    }
    const now = (ctx.now ?? Date.now)(), pause = ctx.sleep ?? sleep
    const last = vessel === 'bucket' ? ctx.shared?.lastWaterBucketScoop : null
    if (last && now - last.at < 4000) {
      for (let waited = 0; waited < 4000 && !cancelled(); waited += 100) {
        const b = getBlock(last.x, last.y, last.z)
        if (b?.known !== true || isSource(b)) break
        await pause(100)
      }
      const b = getBlock(last.x, last.y, last.z)
      if (cancelled() || b?.known === true && !isSource(b)) return
    }
    const wg = ctx.memory?.early?.waterguard
    const brokenPool = wg?.starter?.upgrade?.pool && !wg.starter.upgrade.pool.done ? new Set((wg.starter.upgrade.pool.cells ?? []).map(c => `${c.x},${c.y},${c.z}`)) : null
    const rested = require('./supply-cell-rest').cellRest(ctx.shared ?? {}, `${runtime.raw?.().dimension ?? 'overworld'}:water-fill`, { now: ctx.now, getBlock: ctx.getBlock })
    const usableSource = (b, p) => isSource(b) && isOpenAbove(p) && !rested.resting(p) && (!brokenPool || !brokenPool.has(`${p.x},${p.y},${p.z}`))
    const renewable = p => [[1, 0], [-1, 0], [0, 1], [0, -1]].filter(([dx, dz]) => isSource(getBlock(p.x + dx, p.y, p.z + dz))).length >= 2
    const nearSources = () => findCells(ctx, usableSource, 16, 8)
    const sources = nearSources()
    const source = sources.find(renewable) ?? sources[0]
    if (source) {
      const before = held(name)
      const wasRenewable = vessel === 'bucket' && renewable(source)
      const ok = await useWater(vessel, source)
      if (ok && held(name) > before) {
        if (wasRenewable && ctx.shared) ctx.shared.lastWaterBucketScoop = { x: source.x, y: source.y, z: source.z, at: (ctx.now ?? Date.now)() }
      } else if (!cancelled()) {
        rested.miss(source, 0, 0)
        // A pond four cells off behind the wall of a dug side tunnel: every source of it was 「No safe route found」 and
        // the next was tried at once, 314 lines in four minutes and no scoop (live 2026-12-05 17:31-17:37 JST, feet
        // (15367,63,11632), water (15371,62,11632)). The third miss in a row digs and stacks its way to the source
        // instead, and the misses are said once a minute with their count.
        const now2 = (ctx.now ?? Date.now)(), misses = ctx.shared ? (ctx.shared.waterFillMisses ??= { count: 0, said: -Infinity, at: 0 }) : { count: 0, said: -Infinity, at: 0 }
        if (now2 - misses.at > 60000) misses.count = 0
        misses.count++; misses.at = now2
        if (now2 - misses.said >= 60000) {
          misses.said = now2
          ctx.log?.(`プレイヤーモード: 水源 (${source.x}, ${source.y}, ${source.z}) で${vessel === 'bucket' ? 'バケツ' : '瓶'}に水を汲めませんでした（${String(ctx.hands?.why?.() ?? '理由不明').slice(0, 60)}・続けて ${misses.count} か所）`)
        }
        if (misses.count >= 3 && typeof ctx.hands?.block === 'function') {
          misses.count = 0
          ctx.log?.(`プレイヤーモード: 歩いて水源へ近づけないため、掘る・積む道で水源 (${source.x}, ${source.y}, ${source.z}) の横へ向かいます`)
          try {
            const walk = require('./player-build-walk').createBuildWalk({ hands: ctx.hands, getHouse: () => ctx.shared?.playerHouse, log: ctx.log })
            const out = await walk(source, { done: at => Math.hypot(at.x - source.x, at.z - source.z) <= 2.5 && at.y - source.y >= 1 && at.y - source.y <= 2, aborted: cancelled, limits: { rise: 4 } })
            if (out?.ok === true && !cancelled()) {
              rested.reconsider(source)
              const got = held(name)
              if (await useWater(vessel, source) && held(name) > got && renewable(source) && ctx.shared) ctx.shared.lastWaterBucketScoop = { x: source.x, y: source.y, z: source.z, at: (ctx.now ?? Date.now)() }
            }
          } catch {}
        }
      }
      return
    }
    // Look farther in already-received terrain before roaming blindly: the base's water is often 30-60 m away and
    // 10-20 blocks below the plot (live 2026-12-03 19:12-21:14 JST: explore('water') walked 48 m squares for 2 hours).
    const feet = ctx.getFeet?.()
    if (feet && typeof ctx.travelTo === 'function' && runtime.raw?.().dimension === 'overworld') {
      const x0 = Math.floor(feet.x), y0 = Math.floor(feet.y), z0 = Math.floor(feet.z)
      let best = null, bestRenewable = false
      for (let dx = -48; dx <= 48 && !cancelled(); dx++) {
        for (let dz = -48; dz <= 48; dz++) {
          const d2 = dx * dx + dz * dz
          if (best && bestRenewable && d2 >= best.d2) continue
          for (let dy = 8; dy >= -24; dy--) {
            const p = { x: x0 + dx, y: y0 + dy, z: z0 + dz }, b = getBlock(p.x, p.y, p.z)
            if (!usableSource(b, p)) continue
            const ren = renewable(p)
            if (best && bestRenewable && !ren) continue
            if (!best || (ren && !bestRenewable) || d2 < best.d2) { best = { ...p, d2 }; bestRenewable = ren }
            break
          }
        }
        await new Promise(resolve => setImmediate(resolve))
      }
      if (cancelled()) return
      if (best) {
        const horiz = Math.hypot(best.x + 0.5 - feet.x, best.z + 0.5 - feet.z)
        ctx.log?.(`プレイヤーモード: 受信済みの水源 (${best.x}, ${best.y}, ${best.z}) へ向かいます（距離 ${Math.round(horiz)}m）`)
        if (horiz <= 22) {
          let reached = false
          try { reached = await ctx.hands.approach?.(best, 3) === true } catch {}
          if (!reached && !cancelled() && typeof ctx.hands?.block === 'function') {
            try {
              const walk = require('./player-build-walk').createBuildWalk({ hands: ctx.hands, getHouse: () => ctx.shared?.playerHouse, log: ctx.log })
              // Water on the floor of a ravine, 23 below its edge: the even search spent its 24000 cells round the rim,
              // the guided one finds the way down in 200-2300 (live 2026-12-31 23:49 JST, water (-60,103,-1)).
              const out = await walk(best, { done: at => Math.hypot(at.x - best.x, at.z - best.z) <= 4 && Math.abs(at.y - best.y) <= 3, aborted: cancelled, limits: { rise: 8, greed: 12 } })
              reached = out?.ok === true
            } catch {}
          }
          // Beside the source now: it is scooped in this look. The walk ended at the source and the next look found it
          // out of the near look's height, so nothing was scooped and the obsidian trip went on with an empty bucket
          // (live 2026-12-06 02:43:54 JST, water (15329,62,11577)).
          if (!cancelled() && nearSources().length) { await fill(name); return }
          if (!cancelled()) rested.miss(best, 0, 0)
          return
        }
        if (mining.enabled(ctx) && insideMine(ctx, ctx.memory?.early?.mine?.branch)) {
          const exiting = await mining.beforeSurfaceSupply(ctx)
          if (exiting || cancelled()) return
        }
        try {
          await ctx.travelTo({ destination: { x: best.x, z: best.z } }, { aborted: cancelled, until: () => nearSources().length > 0 })
        } catch { /* fall through to ring search on next tick */ }
        if (!cancelled() && !nearSources().length) rested.miss(best, 0, 0)
        return
      }
      if (mining.enabled(ctx) && insideMine(ctx, ctx.memory?.early?.mine?.branch)) {
        const exiting = await mining.beforeSurfaceSupply(ctx)
        if (exiting || cancelled()) return
      }
      // No received water within 48 m: search outward in widening rings instead of explore('water')'s closed 48 m square.
      const { nextDestination, RING_M } = require('./house/waterguard-water-search')
      const searchState = (ctx.memory?.early ?? ctx.shared ?? {}).supplySearch ??= {}
      const turn = Number(searchState['water:ring'] ?? 0)
      searchState['water:ring'] = turn + 1
      const origin = wg?.origin ?? { x: x0 - 8, y: y0, z: z0 - 8 }
      const destination = nextDestination(origin, turn)
      ctx.log?.(`プレイヤーモード: 水場を探して ${destination.ring * RING_M}m 先の (${destination.x}, ${destination.z}) へ向かいます（${turn + 1} 回目）`)
      try {
        await ctx.travelTo({ destination: { x: destination.x, z: destination.z } }, { aborted: cancelled, until: () => nearSources().length > 0 })
        return
      } catch { /* fall through to explore */ }
    }
    await require('./dragon-supply-gather').explore(ctx, 'water')
  }

  // Each thing asked for is said to the decision journal with what is held of it (decision-journal.js `need`):
  // things asked for inside one another are one line there.
  const activeAcquire = new Map()
  const firstArmor = () => ctx.shared.expeditionStarterOnly === true && ctx.memory?.stage === 'early' &&
    ctx.memory.goal?.key === 'early.diamond_kit' && ['shield', 'iron_helmet', 'iron_chestplate', 'iron_leggings', 'iron_boots'].some(name => activeAcquire.has(name))
  async function acquire (requested, target = 1, options = {}) {
    const key = bare(requested)
    const topLevel = activeAcquire.size === 0
    const leave = ctx.judge?.need?.(key, getInventory() ? held(key) : '?', target)
    activeAcquire.set(key, (activeAcquire.get(key) ?? 0) + 1)
    try {
      const result = await gain(requested, target, options)
      if (topLevel && ctx.shared) {
        if (result?.done === true) delete ctx.shared.activeSupply
        else if (!cancelled() && result?.noSource !== true) ctx.shared.activeSupply = { name: key, target, at: (ctx.now ?? Date.now)() }
      }
      return result
    } finally {
      const left = (activeAcquire.get(key) ?? 1) - 1
      if (left > 0) activeAcquire.set(key, left)
      else activeAcquire.delete(key)
      leave?.()
    }
  }
  async function gain (requested, target = 1, { atHome = false, fieldCook = false, forageHere = false, spareBucket = false } = {}) {
    const name = bare(requested)
    if (cancelled() || !getInventory() || !Number.isSafeInteger(target) || target < 1) return pending('資材を準備するため、現在の所持品を再確認します。')
    // Unarmed, the begun mine section waits: going back down to finish it is how the sword was never made (live
    // 2026-11-26 05:14-05:52 JST: each 「石の剣を作ります」 asked for planks, this walked the Bot 140 m back to the
    // mine entrance for its section, and the sword step ended there; 4 logs, sticks and 74 cobblestone carried).
    // Keep either sword's entire dependency chain (including cobblestone/wooden_pickaxe when bare after respawn)
    // out of finishMineWork so MINE_UNARMED can never recurse infinitely (live 2026-11-27 21:41 JST).
    const makingSword = ['wooden_sword', 'stone_sword'].some(item => (activeAcquire.get(item) ?? 0) > 0)
    const makingDigger = (activeAcquire.get('stone_pickaxe') ?? 0) > 0
    // Before returning underground to finish an open segment with only an iron pickaxe (e.g. after crafting a
    // replacement iron_pickaxe under early.diamond_kit), craft a stone_pickaxe while on the surface with its parts
    // in hand so deepslate does not wear out the iron pickaxe in minutes and bounce back to early.diamond_kit
    // (live 2026-12-04 21:20-21:26 JST).
    const activeBranch = ctx.memory?.early?.mine?.branch
    // After a forced exit the next trip into the mine still owns the
    // unfinished cut. A plank for a loaded home furnace or a reserve
    // recipe must not start a new descent just to finish that cut.
    const homeReserve = ctx.shared?.expeditionStarterOnly && ctx.memory?.goal?.key === 'early.home_reserve' &&
      activeBranch?.segmentTask && !ctx.mineSupplyWork &&
      !activeBranch.vein && !activeBranch.pendingAction && !insideMine(ctx, activeBranch)
    if (!homeReserve && name !== 'food' && !mining.MINERALS.has(name) && !makingSword && !makingDigger && !ctx.mineSupplyWork &&
        activeBranch?.segmentTask && !activeBranch.vein && !insideMine(ctx, activeBranch) && digger() === DIGGER) {
      if (await own('stone_pickaxe', DIGGER, WOOD, DIGGER_SAYS)) {
        for (let made = 1; made < 3 && !cancelled() && held('cobblestone') >= 3 && held('stick') >= 2; made++) {
          const before = held('stone_pickaxe')
          await acquire('stone_pickaxe', before + 1)
          if (held('stone_pickaxe') <= before) break
        }
      }
    }
    if(!homeReserve && name!=='food' && !mining.MINERALS.has(name) && !makingDigger && (ctx.memory?.early?.mine?.branch?.vein || (!makingSword && !/^(?:wooden_sword|stone_sword|cobblestone|wooden_pickaxe|stone_pickaxe|crafting_table|planks|stick|log)$/.test(name)) || !require('./player-flee').unarmed(getInventory()))){
      const finishing=await mining.finishMineWork(ctx)
      if(finishing?.result?.code==='MINE_UNARMED' && !cancelled() && !makingSword)return acquire('stone_sword',1)
      if(finishing)return finishing
    }
    const branch = ctx.memory?.early?.mine?.branch
    // A diamond-only mine does not commission an unused upper storage room
    // just for building stone. Its existing stock and surface stones remain
    // available; an already selected/begun upper mine can supply byproducts.
    const stoneMine = !branch?.plan || (branch.plan.layers ?? []).some(layer => supportsResource(layer, 'cobblestone') &&
      (branch.request?.layer === layer.id || branch.lobbyReady?.[layer.id] || (branch.progress?.[layer.id]?.cursor ?? 0) > 0))
    // An already-open cobblestone mine order (e.g. resumed by dragon-early.js under base_finish while still inside the
    // mine) must route back through requestMine so the mine closes its segment, exits the shaft and marks delivered
    // (live 2026-12-04 05:33-05:43 JST: 10-minute standstill on 「cobblestone を持ち物で確認しました。」 at 68/65).
    const openCobbleOrder = name === 'cobblestone' && branch?.request?.resource === 'cobblestone' && branch.request.delivered !== true
    const plannedMining = mining.enabled(ctx) && runtime.raw().dimension === 'overworld' && mining.MINERALS.has(name) &&
      (name !== 'cobblestone' || (ctx.waterguardGather === true || openCobbleOrder) && stoneMine && !ctx.mineSupplyWork && !makingSword)
    if (held(name) >= target) {
      if (plannedMining && ctx.memory?.early?.mine?.branch?.request?.resource === name) return mining.requestMine(ctx, { resource: name, targetHeld: target })
      return done(name + ' を持ち物で確認しました。')
    }
    if ((name === 'arrow' || name === 'feather') && runtime.raw()?.dimension === 'overworld') {
      const gained = await require('./supply-drops').pickUpSupply(ctx, name)
      if (cancelled() || !getInventory() || runtime.combatOwns?.()) return pending('矢の材料と持ち物を再確認します。')
      if (gained) return held(name) >= target ? done(name + ' を持ち物で確認しました。') : pending(name + ' を拾いました（' + held(name) + '/' + target + '）。')
      // The next missing part may already be flint when the last bird's
      // feathers arrive. Pick them up before departing for the gravel.
      if (name === 'arrow' && ctx.memory?.stage === 'stronghold' && ctx.shared.expeditionStarterOnly &&
          !ctx.memory.stronghold?.departed && !ctx.shared.mineFetch && !ctx.memory.recovery && !ctx.memory.lootRecovery &&
          held('feather') < Math.ceil((target - held(name)) / 4) && !insideMine(ctx, branch)) {
        const feathers = await require('./supply-drops').pickUpSupply(ctx, 'feather')
        if (cancelled() || !getInventory() || runtime.combatOwns?.()) return pending('矢の材料と持ち物を再確認します。')
        if (feathers) return pending('矢の材料の羽根を拾いました（所持' + held('feather') + '枚）。')
      }
    }
    // What a recorded chest holds is taken before it is made (owner 2026-12-02, dragon-stored-items.js).
    const inMineNow = mining.enabled(ctx) && insideMine(ctx, branch)
    if (name === 'stone_pickaxe' && activeAcquire.has('obsidian') && branch?.plan && ctx.minePorts &&
        runtime.raw()?.dimension === 'overworld' && ctx.getFeet()?.y < (ctx.shared.playerHouse?.origin?.y ?? 32) - 24 &&
        held('crafting_table') && held('stick') >= 2 && held('cobblestone') >= 3) {
      const table = require('./mining/mine-table').createMineTable(ctx, ctx.minePorts, { localOnly: true })
      const work = await table.set(branch)
      if (work?.cell && !cancelled()) {
        await house.craft(full(name), 1, work.cell)
        if (work.placed && !cancelled()) await table.back()
      }
      return getInventory() && held(name) >= target ? done('坑内で石のツルハシを作りました。') : pending('坑内で持参した作業台とツルハシの材料を確認します。')
    }
    const takeStored = require('./dragon-stored-items').takeStored
    // A field kitchen's choice covers its workbench too, not just the final furnace.
    if (fieldCook && (cancelled() || !getInventory())) return pending('食料の所持数を確認します。')
    const tables = fieldCook && name === 'furnace' ? stations('crafting_table') : []
    const first = tables.find(available)
    const kit = table => require('./field-kitchen').localFurnace(ctx, { items: rows(), held, table, reserved, stand })
    let localKit = fieldCook && kit(first), alreadyHere = null
    // A closer bench behind a wall can hide one open from here. Only reuse
    // an existing one from the same survey; never walk or build on its behalf.
    if (!localKit && first && tables.length > 1 && !atHome && !ctx.shared.mineFetch) {
      const { scopeOf } = require('./mining/mine-observed')
      const owner = scopeOf(ctx)
      const ready = cell => {
        if (!owner || cancelled() || owner !== scopeOf(ctx) || !getInventory() || held('furnace') || !available(cell) || reserved(cell)) return false
        const b = getBlock(cell.x, cell.y, cell.z)
        return b?.known === true && b.name === 'minecraft:crafting_table' && !b.protected && !b.protectionSource && !b.extra?.length && kit(cell)
      }
      const next = tables.slice(0, 4).find(cell => cell !== first && ready(cell))
      if (next) { localKit = true; alreadyHere = () => ready(next) ? next : null }
    }
    if (forageHere && name === 'food' && !inMineNow) return provisionFood(ctx, target)
    if (spareBucket && name === 'bucket') {
      const at = ctx.memory.early.reserveAt
      if (!await require('./dragon-early-home').approachHome(ctx, at, { open: true }) || cancelled()) return pending('黒曜石を作るためのバケツを拠点へ取りに戻ります。')
      await box.withdraw(at, slots => slots.length === 54 && count(name, slots) > 1 ? select(slots, name, 1, true) : [], { aborted: cancelled })
      return pending('予備を1個残し、持ち出すバケツの受信を確認します。')
    }
    const roadMeal = name === 'food' && require('./stronghold/road-meal').onRoad(ctx, target)
    const nearOnly = fieldCook ? localKit : roadMeal || require('./craft-at-hand').madeFromBag(name, target - held(name), held, { away: runtime.raw()?.dimension === 'overworld' && require('./field-kitchen').away(ctx.getFeet?.(), ctx.shared.playerHouse?.origin) })
    // Wool is kept by colour: the colour one chest can give is asked for (wool-stock.js).
    const stockName = name === 'wool' ? require('./wool-stock').woolColour(ctx.shared, ctx.getFeet?.(), target, rows()) ?? name : name
    const stocked = await takeStored(ctx, stockName, target, { held, bank, takeAny, pending, inMine: inMineNow, nearOnly })
    if (stocked) return stocked
    // Gold ingots from nuggets, carried or banked, before any gold is mined (gold-nuggets.js).
    if (name === 'gold_ingot') {
      const fromNuggets = await require('./gold-nuggets').ingotsFromNuggets(ctx, target, { held, station, bench, pending, cancelled,
        banked: item => runtime.raw()?.dimension === 'overworld' ? require('./nether/tunnel-pick-budget').banked(ctx.shared, item) : 0,
        takeStored: (item, count) => takeStored(ctx, item, count, { held, bank, takeAny, pending, inMine: inMineNow, allowFarHome: true, allowSingle: true }) })
      if (fromNuggets) return fromNuggets
    }
    // Any item banked in a mine's storage room (active or retired) or a farther/single home chest is taken before
    // crafting or gathering (owner 2026-12-02 / 2026-12-05). Common surface materials (wood, stone, sand) only fall
    // back to deep mine rooms or far home chests when none are in view nearby.
    const canMineFetch = mining.enabled(ctx) && !ctx.mineSupplyWork && !makingSword && !makingDigger && !plannedMining &&
      name !== 'food' && name !== 'water_bucket'
    // An ore planned for mining is still taken from the mines' chests first when they hold what is missing.
    // Half of what is missing is enough to go for it: raw_iron 9 in the mine's rooms was passed by for 10 to mine, five
    // times in ten minutes (live 2026-12-09 02:19-02:29 JST, 「…取りに行かずに掘ります（持ち物 0・必要 10・site:upper:5,
    // site:lower:4・no-flags）」). The rest is mined after the trip (the stock is then empty).
    const banked = () => require('./mining/mine-fetch').bankedEnough(mining.storedInMines?.(ctx, name) ?? 0, target - held(name))
    let stockFirst = false
    if (plannedMining && !canMineFetch && name !== 'cobblestone' && !ctx.mineSupplyWork && !makingSword && !makingDigger &&
        (ctx.shared?.mineFetch?.name === name || banked())) stockFirst = true
    // The mine's own tool supply (a broken iron pickaxe) takes the ore banked in the mine's rooms too: mining more ore
    // waited on the same unfinished section that waited on the pickaxe (live 2026-12-07 22:06-22:17 JST,
    // 「iron_pickaxe ← iron_ingot 0/3 ← raw_iron」 with raw_iron 4 in the lower room's chest, MINE_EXTENSION_PENDING_WORK).
    if (ctx.mineSupplyWork && BANKED_ORE.test(name) && !makingSword && !makingDigger &&
        (ctx.shared?.mineFetch?.name === name || banked())) stockFirst = true
    if (!COMMON_SURFACE.has(name)) {
      if (stockFirst) {
        const fetched = await mining.fetchMine(ctx, { name, target, stockFirst: true })
        if (fetched) return fetched
      }
      if (plannedMining) require('./mining/mine-fetch-why').sayWhy(ctx, name, target, { held: held(name), stockFirst, canMineFetch, makingDigger, makingSword })
      if (canMineFetch && (!localKit || ctx.shared.mineFetch?.name === name)) {
        const fetched = await mining.fetchMine(ctx, { name, target })
        if (fetched) return fetched
      }
      const farStocked = await takeStored(ctx, name, target, { held, bank, takeAny, pending, inMine: inMineNow, allowFarHome: true, allowSingle: true, nearOnly })
      if (farStocked) return farStocked
    }
    // Flint is not banked, the gravel it is sifted from is: taken back from a recorded chest before the surface is
    // searched (flint-sift.js). The gravel carried went to the chests with the mine's cargo, and the Bot walked six
    // surface cells out of reach for flint with 18 gravel in a chest (live 2026-12-05 12:10-12:40 JST, 「arrow 30/32 ← flint 0/1」).
    // The gravel carried stays out of the mine's deposits while flint is wanted (mine-carry.js `constructionKeep`).
    if (name === 'flint') ctx.shared.flintWantedAt = Date.now()
    if (name === 'flint' && held('gravel') < 1) {
      const gravel = await takeStored(ctx, 'gravel', SIFT_GRAVEL, { held, bank, takeAny, pending, inMine: inMineNow, allowFarHome: true, allowSingle: true })
      if (gravel) return gravel
      // A layer's room down the shaft is out of the chests read above: the mine fetches from it (mine-fetch.js).
      const fetched = mining.enabled(ctx) ? await mining.fetchMine(ctx, { name: 'gravel', target: SIFT_GRAVEL }) : null
      if (fetched) return fetched
    }
    if (name === 'food') {
      // Cooked food, then raw meat for the furnace, from a recorded chest before the hunt (food-stock.js).
      const fromStock = await require('./food-stock').takeFoodStock(ctx, target, { held, bank, takeAny, pending, inMine: inMineNow, nearOnly: roadMeal, leaveMine: () => mining.beforeSurfaceSupply(ctx) })
      if (fromStock) return fromStock
      // Cooking raw meat with coal mines coal inside the planned branch mine.
      // Do not force leaving the mine via beforeSurfaceSupply while coal is
      // needed for cooking (live 2026-11-28 18:55-19:00 JST: shaft bounce loop).
      const items = rows()
      const rawMeat = items.find(i => /^minecraft:(?:beef|porkchop|chicken|rabbit|mutton|salmon|cod)$/.test(i.name ?? '') && i.count > 0)
      const wheatCount = items.filter(i => i.name === 'minecraft:wheat').reduce((n, i) => n + i.count, 0)
      const inMine = mining.enabled(ctx) && insideMine(ctx, ctx.memory?.early?.mine?.branch)
      // Bounded: ten minutes of the mine's coal search for the cook, then the way out to the trees and the house's
      // furnace. The search held the Bot at hunger 8-11 on raw meat for half an hour with the corridor stuck (live
      // 2026-11-29 18:44-19:13 JST, 「food 0/6 ← coal 0/1」).
      const now = (ctx.now ?? Date.now)()
      const coalFood = inMine && rawMeat && wheatCount < 3 &&
          require('./cook-fuel').fuelWanted(items, Math.min(3, rawMeat.count, Math.max(1, target - held('food'))), ctx)?.name === 'coal'
      if (!coalFood) delete ctx.shared.dragonCookCoalSince
      else {
        ctx.shared.dragonCookCoalSince ??= now
        if (now - ctx.shared.dragonCookCoalSince < 10 * 60000) return acquire('coal', 1)
      }
      return await mining.beforeSurfaceSupply(ctx) ?? provisionFood(ctx, target)
    }
    const deepPick = name === 'stone_pickaxe' && (ctx.mineSupplyWork || ctx.mineCraftHere) &&
      require('./mining/mine-tools').pickRock(ctx, rows()).material === 'cobbled_deepslate'
    // A furnace takes cobbled deepslate too (its own server recipe): six cobblestone were fetched 100 m from the house with
    // 368 cobbled deepslate carried (live 2026-12-31 13:51-13:53 JST). 32 stay for the mine's fills.
    const deepFurnace = name === 'furnace' && held('cobblestone') < 8 && held('cobbled_deepslate') >= 40 && runtime.deepFurnaceRecipe?.() === true
    const recipe = deepPick ? { cobbled_deepslate: 3, stick: 2 } : deepFurnace ? { cobbled_deepslate: 8 } : ingredient[name], material = smelted[name]
    if (name === 'water_bucket') await fill(name)
    else if (name === 'planks') {
      const log = rows().find(i => matches('log', i))
      if (!log) await acquire('log', 1)
      else await bench.craftPlanks(log.name, 1, occupied(getInventory()) === 36 ? Math.min(log.count, 16) : 1)
    } else if (material) {
      // Iron in a chest by the house is taken before more is mined (dragon-stored-iron.js).
      const stored = name === 'iron_ingot' && runtime.raw()?.dimension === 'overworld' && held(name) < target
        ? require('./dragon-stored-iron').nextStoredIron(ctx.shared, ctx.shared.playerHouse?.origin, item => held(bare(item)), (ctx.now ?? Date.now)()) : null
      if (stored) {
        // From the mine the house is 150 m away: the short approach of `bank` did not get there and the look ended
        // silently every time (live 2026-11-28 23:25-23:32 JST). The way home is the recovery's own.
        const feet = ctx.getFeet?.()
        if (feet && Math.hypot(feet.x - stored.pos.x - 0.5, feet.y - stored.pos.y, feet.z - stored.pos.z - 0.5) > 5) {
          await require('./dragon-early-home').approachHome(ctx, stored.pos)
          return pending('家のチェストにある鉄を取りに戻っています。')
        }
        require('./dragon-stored-iron').markStoredIron(ctx.shared, stored, item => held(bare(item)), (ctx.now ?? Date.now)())
        const item = bare(stored.name), wanted = item === 'iron_ingot' ? Math.min(stored.count, target - held(name)) : stored.count
        const taken = await bank(stored.pos, item, held(item) + wanted, true)
        return taken.done ? pending(item + ' をチェストから取り出しました。') : taken
      }
      const kit = name === 'iron_ingot' && mining.enabled(ctx) &&
        (firstArmor() || require('./dragon-nether-armor').checkOvens(ctx))
      if (kit) {
        const cooking = await homeIron.prepareTripIron(ctx, target, { held, house, acquire })
        if (cooking) return cooking
        const reserved = require('./house/house-furnace-work').reservedOutput(ctx, 'minecraft:iron_ingot')
        if (reserved > 0 && ctx.shared.playerHouse?.origin) {
          const left = Math.max(0, target - held(name) - reserved)
          if (held(material) < left) {
            const more = await acquire(material, left)
            return more.done ? pending('かまどの分と合わせて、鉄の原石の所持数を確認します。') : more
          }
          const trip = await mining.beforeSurfaceSupply(ctx)
          if (trip || cancelled()) return trip ?? pending('鉄の精錬を中断しました。')
          const oven = await homeIron.homeStation(ctx, 'furnace')
          return oven.at ? pending('拠点のかまどに残した鉄を確認します。') : oven
        }
      }
      const plannedBatch = mining.enabled(ctx) ? Math.max(1, Math.min(kit ? 25 : name === 'iron_ingot' ? 24 : 8, target - held(name))) : 1
      const plank = rows().find(i => matches('planks', i))
      // Coal or charcoal: planks burn only a log into charcoal (the owner's rule, 2026-11-26 17:07 JST; the iron, gold and
      // glass took planks as their fuel here until 2026-12-11).
      const fuel = held('coal') ? 'minecraft:coal' : held('charcoal') ? 'minecraft:charcoal' : name === 'charcoal' ? plank?.name : null
      const input = material === 'log' ? rows().find(i => matches('log', i))?.name ?? null : full(material)
      if (name === 'gold_ingot' && !fuel && held(material) >= target - held(name)) {
        const charged = await require('./house/idle-oven').finishLoad(ctx, { input, output: full(name), amount: target - held(name), held })
        if (charged) return charged
      }
      if (fuel) delete ctx.shared.dragonSmeltCoalSince
      // Read a nearby furnace before gathering: it may already hold the result,
      // the raw item or burning fuel from the interrupted previous look.
      // Once its shortage was received, let that gathering continue for up to a
      // minute without walking back to the same empty furnace every two seconds.
      // This is a next-step hint only; using the furnace always reads it anew.
      const gather = ctx.shared.dragonSmeltGather, at = (ctx.now ?? Date.now)(), dimension = runtime.raw()?.dimension
      const inMine = mining.enabled(ctx) && insideMine(ctx, ctx.memory?.early?.mine?.branch)
      // A refit can reach the surface with enough ore for several pieces
      // but a shortfall against the full kit. Smelt that load first. The
      // target stays unchanged; only received ingots cover the next craft.
      const fieldIron = name === 'iron_ingot' && dimension === 'overworld' && !inMine && !ctx.mineSupplyWork &&
        refitIron.refitting(ctx.memory) && !branch?.vein && !branch?.segmentTask
      const refitting = ctx.memory?.stronghold
      if (fieldIron && !refitting.ironOven && !held(material)) {
        const at = await refitIron.worksiteOven(ctx, branch)
        if (at) refitting.ironOven = at
      }
      if (fieldIron && refitting.ironOven) {
        const delivery = await refitIron.bringFuel(ctx, { fuel, acquire, stand })
        if (delivery) return delivery
      }
      const resumeIron = fieldIron && !!refitting.ironOven
      const refitBatch = fieldIron && held(material) >= 8 && held(material) < plannedBatch
      const batch = refitBatch ? held(material) : plannedBatch
      // A previous furnace visit can reduce the input order, never raise
      // it above the batch still requested by the current recipe.
      // A bucket order may grow into the whole iron kit during the same
      // descent. Keep any credit measured in the oven and add only the
      // increase. Older hints have no measured batch size to reconcile.
      const extra = name === 'iron_ingot' && gather?.name === name && Number.isInteger(gather.batch)
        ? Math.max(0, batch - gather.batch) : 0
      const savedGoal = Math.min(batch, (gather?.inputGoal ?? 1) + extra)
      const sameGather = !resumeIron && !refitBatch && gather?.name === name && gather.dimension === dimension && at >= gather.at && (gather.need.input > 0 && held(material) < savedGoal || gather.need.fuel && !fuel)
      const fetching = sameGather && (inMine || at - gather.at < 60000)
      // Charcoal with no planks to burn its log: the planks are a craft in hand, before any furnace is read (the read
      // belongs to the smelt that asked for the charcoal).
      const furnace = fetching || name === 'charcoal' && !fuel ? null : await station('furnace', { existingOnly: !held(material) || !fuel, resumeIron })
      if (resumeIron && !furnace) return pending(trouble ?? '原鉄を入れたかまどの位置と射線を確認します。')
      let need = fetching ? gather.need : null
      if (furnace && !cancelled()) {
        // station() can walk in from outside on this very step. The
        // home check above then ran at the door, before any oven was
        // in reach. Give the home ovens the large load before a single
        // station can take all of it.
        if (kit && !fieldIron && batch > 8 && held(material) > 8) {
          const cooking = await homeIron.prepareTripIron(ctx, target, { held, house, acquire })
          if (cooking) return cooking
        }
        house.reset()
        const options = fieldIron ? { recoverColdIron: true, waitBatch: fuel ? 8 : 1 } : {}
        if (name === 'iron_ingot' || name === 'gold_ingot') {
          ctx.activity?.(`かまどで${name === 'iron_ingot' ? '鉄' : '金'}を精錬しています（手持ち${held(name)}/${target}個）。`)
        }
        const made = await house.smelt(furnace, input ?? full(material), batch, fuel, /coal$/.test(fuel ?? '') ? Math.ceil(batch / 8) : batch, full(name), options)
        if (fieldIron && !cancelled() && house.smeltNeed()?.reservedIron > 0) {
          refitting.ironOven = { x: furnace.x, y: furnace.y, z: furnace.z, count: house.smeltNeed().reservedIron }
          return pending(`かまど内の原鉄 ${refitting.ironOven.count} 個を残して木炭を用意します。`)
        }
        if (fieldIron && !cancelled() && house.smeltNeed()?.cookingIron > 0) {
          refitting.ironOven = { x: furnace.x, y: furnace.y, z: furnace.z, count: house.smeltNeed().cookingIron, inspect: true }
        } else if (resumeIron && !cancelled() && (made > 0 || house.smeltNeed())) delete refitting.ironOven
        if (house.smeltNeed()?.recovered) ctx.log?.(`要塞遠征: 燃料が切れたかまどから原鉄を ${house.smeltNeed().recovered} 個回収しました。燃料を補充します。`)
        if (made > 0 || cancelled() || !getInventory()) { delete ctx.shared.dragonSmeltGather; return held(name) >= target ? done(name + ' の所持数を確認しました。') : pending(name + ' の精錬後の所持数を確認します。') }
        need = house.smeltNeed()
        if (house.why()) trouble = 'かまど: ' + house.why()
        if (!need) return pending(trouble ?? 'かまどの受信を確認します。')
        ctx.shared.dragonSmeltGather = { name, dimension, at: (ctx.now ?? Date.now)(), need, batch, inputGoal: Math.min(batch, held(material) + need.input) }
      } else if (!fetching && sameGather) {
        // Away from any furnace when the 60s re-check expires: keep the furnace-measured
        // inputGoal instead of resetting to `batch` (which invalidated mine stockKey and
        // bounced between wood search and the shaft every 60s: live 2026-11-28 19:21-19:25 JST).
        need = gather.need
      }
      const inputGoal = (fetching || (!furnace && sameGather)) ? savedGoal : need ? Math.min(batch, held(material) + need.input) : batch
      if ((!need || need.input > 0) && held(material) < inputGoal) {
        // With no reusable furnace nearby, the batch is still a demand for
        // raw material. Keep that demand while the mine is underground;
        // seeing its first ore must not cause a new trip to look for a furnace.
        if(mining.enabled(ctx) && (!fetching || extra > 0))ctx.shared.dragonSmeltGather={name,dimension,at: (ctx.now ?? Date.now)(),need:need??{input:inputGoal-held(material),fuel:!fuel},batch,inputGoal}
        const input = await acquire(material, inputGoal)
        if (!input.done && input.result) return input
      }
      else if ((!need || need.fuel) && !fuel) {
        // Fuel: while already inside the planned branch mine, keep mining coal
        // underground instead of climbing out to gather planks (which bounced
        // back to coal as soon as surface coal ore entered view: live 2026-11-28 13:49-13:55 JST).
        // Being in the mine is not having coal near: ten minutes of looking for it there, then planks (to charcoal) as
        // on the surface. One coal for the furnace was looked for through the branches for half an hour (live
        // 2026-11-30 10:00-10:33 JST, 「coal 0/1」).
        // Coal in view counts in the same ten minutes: an ore seen and never reached kept the look on coal for good
        // while 18 raw iron waited for one fuel (live 2026-12-06 08:16-08:37 JST, 「coal 0/1」 sixteen times).
        const seen = inView(ctx, 'coal').length > 0, at = (ctx.now ?? Date.now)()
        if (!inMine && !seen) delete ctx.shared.dragonSmeltCoalSince
        else ctx.shared.dragonSmeltCoalSince ??= at
        // A log carried is charcoal at hand (planks of it burn it in the furnace near): coal is not fetched past it. Live
        // 2026-12-11 21:52 JST, with six acacia logs carried, 「coal 0/1」 sent the Bot down the old mine 35 m off for its
        // chest's coal, past the dug ground where it had just died.
        // Charcoal's own fuel is planks; every other smelt burns charcoal, made first (the owner's rule above).
        const logCarried = rows().some(i => matches('log', i))
        const coalNear = name !== 'charcoal' && !logCarried && (seen || inMine) && at - ctx.shared.dragonSmeltCoalSince < 10 * 60000
        const [fuelName, fuelCount] = coalNear ? ['coal', 1] : name === 'charcoal' ? ['planks', 2] : ['charcoal', Math.max(1, Math.ceil(batch / 8))]
        const fuelResult = await acquire(fuelName, fuelCount)
        if (!fuelResult.done && fuelResult.result) return fuelResult
      }
    } else if (recipe) {
      if (alreadyHere && !alreadyHere()) return pending('作業台と持ち物を再確認します。')
      const sticks = name === 'arrow' && !atHome ? stickBatch(ctx, getInventory(), target) : 0
      if (sticks && await bench.craftSmall(full('stick'), sticks)) return pending('矢に使う棒をまとめて作りました。')
      if (sticks && (cancelled() || !getInventory())) return pending('矢の材料を再確認します。')
      const times = atHome ? target - held(name) : 1
      const missing = Object.entries(recipe).find(([part, need]) => held(part) < need * times)
      if (missing) {
        if (atHome && missing[0] === 'iron_ingot') return { ...pending('必要な鉄をまとめて見積もり直します。'), replanIron: true }
        if (name === 'magma_cream' && missing[0] === 'slime_ball' && runtime.raw().dimension === 'nether') await collect(ctx, name)
        else {
          // Iron for the whole carried iron kit is asked for at once, not three or four ingots per piece: each piece
          // was its own trip down, a smelt and a craft (live 2026-11-28, the diamond stage asked iron_pickaxe ← 3,
          // then iron_leggings ← 4, iron_helmet ← 5, iron_boots ← 2, shield ← 1, and never reached the lower layer).
          let kitIron = 0
          if (missing[0] === 'iron_ingot' && mining.enabled(ctx) && name !== 'iron_pickaxe' && home.some(([item]) => item === name)) {
            kitIron = refitIron.refitting(ctx.memory)
              ? require('./dragon-supply-kit').refitIronCost(rows(), worn())
              : home.reduce((sum, [item, amount]) => sum + (ingredient[item]?.iron_ingot ?? 0) * homeCarryNeed(item, amount, rows(), worn()), 0)
          }
          // Arrow parts for every arrow still wanted, four arrows a craft: one feather a trip sent the Bot down a mine
          // for each four arrows (live 2026-12-07 15:54-16:04 JST, 36 feathers banked, arrow 4 → 8 of 32).
          const arrowParts = name === 'arrow' ? Math.ceil(Math.max(1, target - held(name)) / 4) * missing[1] : 0
          const outfit = missing[0] === 'iron_ingot' && firstArmor() && mining.enabled(ctx)
          const trip = require('./dragon-nether-armor')
          if (kitIron && trip.resupplying(ctx)) kitIron = trip.tripIronCost(worn(), rows())
          else if (kitIron && ctx.memory?.recovery?.gather && trip.checkOvens(ctx)) {
            const gear = returnKit(ctx, home, [], rows(), worn())
            kitIron = require('./dragon-supply-kit').refitIronCost(rows(), worn(), gear)
          }
          const iron = outfit ? require('./house/kit-iron').kitNeed(getInventory(), { worn: runtime.armor?.(), diamondFirst: true }) : Math.min(24, kitIron)
          const arrowWork = name === 'arrow' && ctx.memory?.stage === 'stronghold' &&
            require('./stronghold/arrow-feathers').arrowActivity
          if (arrowWork) ctx.activity?.(arrowWork(held))
          const input = await acquire(missing[0], Math.max(missing[1] * times, arrowParts, iron))
          if (!input.done && input.result) return input
          if (arrowWork && !cancelled() && getInventory()) return pending(arrowWork(held))
        }
      } else if (small.has(name)) await bench.craftSmall(full(name), 1)
      else {
        const homeTable = atHome ? await homeIron.homeStation(ctx, 'table') : null
        if (homeTable && !homeTable.at) return homeTable
        let table = homeTable?.at ?? await station('crafting_table', { fieldCook: localKit, alreadyHere })
        if (alreadyHere && !table) return pending('作業台と持ち物を再確認します。')
        // No table could be put down here: within the house's yard the house's table is used (station-yard.js homeTable).
        if (!table && !atHome && !cancelled() && !ctx.mineCraftHere) {
          const yard = await require('./station-yard').homeTable(ctx)
          if (yard && !yard.at) return { done: false, ...yard }
          table = yard?.at ?? null
        }
        if (table && !cancelled()) {
          const batch = name === 'arrow' && !atHome ? arrowBatch(held, target) : 1
          if (!batch) return pending('矢の材料と持ち物を再確認します。')
          const check = fieldCook && name === 'furnace'
            ? () => !cancelled() && !!getInventory() && Object.entries(recipe).every(([part, need]) => held(part) >= need) && (!alreadyHere || !!alreadyHere())
            : null
          // Equipment is unstackable, so each copy needs its own received slot.
          for (let index = 0; index < times && !cancelled(); index++) {
            // Why the table craft gave nothing goes into the step's text (it stood silent at the house's table for minutes:
            // live 2026-11-29 05:19-05:22 JST, 「iron_pickaxe を準備しています（0/1）」 with 3 ingots and 8 sticks).
            if (!await bench.craftAtTable(table, full(name), batch, check)) { trouble = '作業台: ' + (bench.refusal?.() ?? '作成できません'); { const said = `${name}:${table.x},${table.y},${table.z}:${bench.refusal?.() ?? ''}`; if (ctx.shared.dragonTableSaid !== said) { ctx.shared.dragonTableSaid = said; ctx.log?.(`プレイヤーモード: ${name} を作業台 (${table.x}, ${table.y}, ${table.z}) で作れません（${bench.refusal?.() ?? '?'}）`) } }; await require('./craft-slot-relief').relieveFullBag(ctx, bench.refusal?.()); break }
          }
        }
      }
    } else if (pickFor[name] && !hasWorkingPick(rows(), pickFor[name])) {
      // Stone pickaxes are made three at a time while the parts are carried: one lasts about five minutes of corridor
      // and each was a climb to a table on the surface (live 2026-11-28 21:24-21:37 JST, a trip every five minutes).
      const pick = pickFor[name] + '_pickaxe', extra = pickFor[name] === 'stone' ? 3 : 1
      for (let made = 0; made < extra && !cancelled(); made++) {
        if (made > 0 && (held('cobblestone') < 3 || held('stick') < 2 && held('planks') < 2 || inMineNow && !held('crafting_table'))) break
        const before = held(pick)
        const got = await acquire(pick, before + 1)
        // The first pickaxe not made yet: what holds it (the mine's answer for its diamonds) is the step's answer. Dropped
        // here, the step said only 「obsidian を準備しています（0/10）」 with no result while the mine stood for 12 minutes
        // (live 2026-12-05 23:55-00:07 JST).
        if (held(pick) <= before) { if (made === 0 && got && !got.done && got.result) return got; break }
      }
    } else if (pickFor[name] && digger()) {
      // Rock on the way to ore is dug with a stone pickaxe (dig-tool.js); the better one is kept for what needs it.
      // A look that brought it no nearer (no log, no stick made, no table put down) is a failed try; after three
      // it is left, and the digging goes on.
      // As above, up to three while the cobblestone and the sticks are carried: with the iron pickaxe kept for ore, each stone one worn out was
      // a walk back to the mine's entrance and its table (live 2026-12-01 11:50, 12:01, 12:10 JST, one every ten minutes).
      if (await own('stone_pickaxe', digger(), WOOD, DIGGER_SAYS)) {
        for (let made = 1; made < 3 && !cancelled() && held('cobblestone') >= 3 && held('stick') >= 2; made++) {
          // The first pick is usable even if the workstation pickup takes
          // another packet. Do not start a surface trip for a spare.
          if (inMineNow && !held('crafting_table')) break
          const before = held('stone_pickaxe')
          await acquire('stone_pickaxe', before + 1)
          if (held('stone_pickaxe') <= before) break
        }
      }
    } else if (plannedMining) {
      if (name === 'diamond' && !insideMine(ctx, branch) && hasWorkingPick(rows(), 'iron') && await collectSafeNearbyDiamond(ctx)) {
        const current = held(name)
        return current >= target ? done(name + ' の所持数を確認しました。') : pending(name + ' を準備しています（' + current + '/' + target + '）。')
      }
      const out = await mining.requestMine(ctx, { resource: name, targetHeld: target })
      // If local carry-weapon gave up (no nearby tree) while armed-entry refuses
      // the mine, acquire a stone_sword through normal supply roaming so the Bot
      // does not deadlock on MINE_UNARMED (live 2026-11-27 20:06-20:30 JST).
      if (out?.result?.code === 'MINE_UNARMED' && !cancelled() && !makingSword) return acquire('stone_sword', 1)
      return out
    }
    else if (SOURCES[name] || MOBS[name]) {
      // If a common surface material (log, stone, sand) is not in view nearby, still check mine rooms and far/single
      // home chests before roaming.
      // At a place left as spent for it (gather-spent-place.js) what is in view is no source either: the trees round
      // the house showed logs that no dig reached, so the five logs in the mine's room and the sticks in the old
      // mine's chest were never asked for, and the tunnel's pickaxes stood on 「stick 0/2 ← planks 0/2 ← log 0/1」
      // (live 2026-12-09 19:34-20:03 JST).
      // After an interrupted descent the exposed shaft wall is not a
      // surface supply. Finish the selected chest trip before considering
      // a climb to gather from a different source.
      const trip = ctx.shared.mineFetch
      // Archived chests use a working copy. Match its saved plan, not
      // the unrelated active mine, before preferring the ongoing trip.
      const site = trip?.isBranch ? branch : trip?.mine?.plan?.id &&
        ctx.memory?.early?.mine?.sites?.find(s => s.plan?.id === trip.mine.plan.id)
      const approach = site?.plan?.shaft?.approach, here = ctx.getFeet?.()
      const atEntrance = here && approach && Math.hypot(here.x - approach.x, here.y - approach.y, here.z - approach.z) <= 8
      const descending = canMineFetch && trip?.name === name && !trip.done && site &&
        trip.mine?.plan?.id === site.plan?.id && (atEntrance || insideMine(ctx, trip.mine))
      // For a departure stack prefer an accessible local store even
      // when a few exposed stones are in sight. A recorded count only
      // chooses the trip; the chest and inventory still have to agree.
      const stockTrip = canMineFetch && name === 'cobblestone' && target >= 64 &&
        ctx.shared.expeditionStarterOnly && ctx.memory?.stage === 'stronghold' && !ctx.memory.stronghold?.departed &&
        require('./mining/mine-fetch').nearbyBatch(ctx, name, target - held(name))
      if (COMMON_SURFACE.has(name) && (descending || stockTrip || inView(ctx, name).length === 0 || require('./gather-spent-place').knownSpent(ctx.shared, name, ctx.getFeet?.(), (ctx.now ?? Date.now)()))) {
        if (canMineFetch) {
          // Logs are brought up for the reserve in the one trip (wood-reserve.js `fetchTarget`).
          const wanted = name === 'log' ? require('./wood-reserve').fetchTarget(rows(), target, ctx.shared.playerHouse?.origin ?? null, ctx.shared.playerChestMemory?.seen) : target
          const fetched = await mining.fetchMine(ctx, { name, target: wanted })
          if (fetched) return fetched
        }
        const farStocked = await takeStored(ctx, name, target, { held, bank, takeAny, pending, inMine: inMineNow, allowFarHome: true, allowSingle: true, nearOnly })
        if (farStocked) return farStocked
      }
      // Obsidian is looked for from the mine's deepest layer (mine-descend.js): the Bot is not taken out of the mine for it.
      const returning = name === 'obsidian' && mining.enabled(ctx) && insideMine(ctx, branch) ? null : await mining.beforeSurfaceSupply(ctx)
      if (returning) return returning
      // Make the first arrows promptly. With arrows available, keep a
      // successful sifting spot for the rest of its bounded round.
      if (name === 'flint' && activeAcquire.has('arrow') && !inMineNow) {
        const bird = require('./stronghold/arrow-feathers').nearbyChicken(ctx, held, target)
        if (bird != null) {
          ctx.activity?.('砂利を探しに移る前に、近くのニワトリから矢の羽根を集めます。')
          await collect(ctx, 'feather', { localOnly: true, actorId: bird })
          return pending('矢の材料に使う羽根を確認します。')
        }
        const gravel = await require('./stronghold/arrow-feathers').gatherGravel(ctx, held, target)
        if (gravel) return pending(gravel)
      }
      const siftBatch = name === 'flint' && activeAcquire.has('arrow') && held('arrow') >= 4
        ? Math.min(target, 4, held('stick'), held('feather')) : 1
      const flint = name === 'flint' ? held(name) : null
      const owner = flint == null ? null : require('./mining/mine-observed').scopeOf(ctx)
      await collect(ctx, name, { siftBatch })
      if (owner && !cancelled() && getInventory() && owner === require('./mining/mine-observed').scopeOf(ctx)) {
        require('./gather-spent-place').gathered(ctx.shared, name, flint, held(name), ctx.getFeet(), (ctx.now ?? Date.now)())
      }
    }
    // Nothing here makes or finds this item: said so (`noSource`), so the one who asked can ask for something else.
    else return { ...pending(full(name) + ' の回収を待っています。'), missing: { name, count: target }, noSource: true }
    const current = held(name)
    return current >= target ? done(name + ' の所持数を確認しました。') : pending(name + ' を準備しています（' + current + '/' + target + '）。' + (trouble ? '（' + trouble + '）' : ''))
  }

  // Why the last chest gave no 54 slots, when the chest itself answered so (not a walk, a pause or a fight in between).
  let unread = null
  async function reachChest (pos) {
    if (!pos || cancelled() || !getInventory()) return false
    // In a narrow bed aisle an approach to the centre can fail even
    // though a short walk reaches a visible face of the same chest.
    const feet = ctx.getFeet?.()
    if (feet && ctx.hands?.walk && Math.hypot(feet.x - pos.x - 0.5, feet.y - pos.y, feet.z - pos.z - 0.5) <= 6) {
      const block = getBlock(pos.x, pos.y, pos.z)
      if (block?.known && block.name === 'minecraft:chest') {
        if (await stand.go(pos, cancelled)) return !cancelled() && !!getInventory()
        if (cancelled()) return false
      }
    }
    return await approach(ctx, pos) && !cancelled() && !!getInventory()
  }
  async function inspect (pos) {
    unread = null
    if (!await reachChest(pos)) return null
    const result = await box.inspect(pos, { aborted: cancelled })
    if (result.status === 'completed' && result.evidence.slotCount === 54) return box.contents(pos)
    if (!cancelled() && ['completed', 'failed', 'blocked'].includes(result.status)) unread = result.status === 'completed' ? `${result.evidence.slotCount ?? '?'}枠` : String(result.code ?? result.status)
    return null
  }
  function select (stacks, name, wanted, chest) {
    const result = []
    for (const row of stacks) {
      if (!matches(name, row) || wanted <= 0) continue
      const amount = Math.min(wanted, row.count)
      result.push({ [chest ? 'chestSlot' : 'slot']: row.slot, count: amount, name:row.name }); wanted -= amount
    }
    return result
  }
  async function moveStock (pos, name, amount, take, keep = 0) {
    if (cancelled()) return
    if (take && name === 'bow' && refitIron.refitting(ctx.memory) && held('bow') === 1) {
      return box.withdraw(pos, slots => select(require('./stronghold/bow-reserve').bestFirst(ctx, slots), name, amount, true), { aborted: cancelled })
    }
    if (take) return await box.withdraw(pos, slots => select(slots, name,
      keep ? Math.min(amount, Math.max(0, count(name, slots) - keep)) : amount, true), { aborted: cancelled })
    const stacks = name === 'bow' && ctx.memory?.stronghold?.outpostChest
      ? require('./stronghold/bow-reserve').reserveFirst(ctx, rows()) : rows()
    return await box.deposit(pos, select(stacks, name, amount, false), { aborted: cancelled })
  }
  async function makeRoom (pos, slots, name, amount, label) {
    const stacks = select(rows(), name, amount, false)
    if (!stacks.length) return null
    const { fits, evict } = reserveRoom(slots, stacks)
    if (fits) return null
    if (!evict) return pending(label + 'が満杯で、取り出せる石材もありません（' + name + ' を入れられません）。')
    const out = await box.withdraw(pos, seen => seen.filter(slot => slot.slot === evict.slot && slot.name === evict.name && slot.count === evict.count).map(slot => ({ chestSlot: slot.slot, name: slot.name, count: slot.count })), { aborted: cancelled })
    const taken = out.progress?.confirmedTransferred ?? 0
    return pending(label + 'が満杯のため、' + bare(evict.name) + ' を取り出して ' + name + ' の場所を空けます（' + taken + ' 個' + (taken ? '' : '・' + (out.detail ?? out.code ?? '取り出せませんでした')) + '）。')
  }
  async function bank (pos, item, amount, take) {
    const name = bare(item), slots = await inspect(pos)
    if (!slots) return pending('補給用のラージチェストを開き、54枠を確認します。')
    const observed = take ? held(name) : count(name, slots)
    if (observed >= amount) return done(name + ' の保管数・所持数を確認しました。')
    if (!take) {
      const clearing = await makeRoom(pos, slots, name, amount - observed, '本拠点のラージチェスト')
      if (clearing) return clearing
    }
    const keep = take && require('./dragon-reserve-seen').foodFloor(ctx, name, observed)?.(pos)
    await moveStock(pos, name, amount - observed, take, keep)
    return pending(name + ' の移動後の数量を確認します。')
  }
  async function reserve (pos, { mode, kit, keepReserve = false, partial = false } = {}) {
    const recovering = mode === 'recover', desired = kit === 'end' ? spare : home
    const slots = await inspect(pos)
    if (!slots) return unread ? { ...pending('予備のラージチェストの54枠を受信できません（' + unread + '）。'), unread } : pending('予備のラージチェスト54枠と持ち物を確認します。')
    // What the reserve chest holds, as received just now: part of what the goal has (dragon-goal-measure.js, read through dragon-reserve-seen.js).
    noteReserve(ctx.shared, pos, desired.map(([name]) => name), slots)
    if (!recovering && kit === 'home' && homeIron.enabled(ctx)) {
      const ironTarget = homeIron.homeIronTarget(slots, rows(), worn())
      if (held('iron_ingot') < ironTarget) return { ...pending('携行用と予備用の鉄をまとめて準備します。'), ironTarget }
    }
    const carry = recovering && kit === 'home' && !keepReserve && !partial ? returnKit(ctx, desired, slots, rows(), worn()) : desired
    const order = recovering && kit === 'home' && !keepReserve ? recoveryOrder(carry, slots, rows(), worn()) : desired
    for (const [name, goal] of order) {
      const inChest = count(name, slots), carried = held(name), equipped = count(name, worn())
      const split = kit === 'end' && !keepReserve && require('./stronghold/outpost-supplies').split(ctx, pos, name, carried + equipped + inChest, recovering)
      const amount = split ? split.amount : goal
      if (recovering && kit === 'home' && countOrBetter(name, [...rows(), ...worn()]) >= amount) continue
      if (recovering && carried + equipped >= amount) continue
      const wanted = recovering ? amount - carried - equipped : amount - inChest
      const activeKit = kit === 'end' ? end : nether
      const keep = kit === 'home' ? homeCarryNeed(name, amount, rows(), worn())
        : Math.max(0, (split ? split.keep : activeKit.find(([id]) => id === name)?.[1] ?? 0) - equipped)
      if (!recovering && inChest >= amount) {
        if (kit === 'home' && carried < keep) return { ...pending(name + ' を手持ち用に補給します。'), missing: { name, count: keep } }
        continue
      }
      // The last weapon in the bag never goes into the reserve: the Bot banked its only sword and died to a creeper with
      // no weapon at all (live 2026-11-26 22:40 JST, 「武器がないため敵から離れます」, the iron sword in the reserve chest).
      const weapons = rows().filter(row => /_sword$|_axe$/.test(String(row.name)) && !/_pickaxe$/.test(String(row.name))).reduce((sum, row) => sum + row.count, 0)
      const lastWeapon = !recovering && /_sword$/.test(name) ? Math.max(0, 1 - (weapons - carried)) : 0
      const available = Math.max(0, recovering ? inChest - (keepReserve ? amount : 0) : carried - Math.max(keep, lastWeapon))
      if (available < 1 && recovering && (partial || kit === 'home' && mealsEnough(ctx, name, carried))) continue
      if (available < 1) {
        const target = recovering ? amount - equipped : wanted + keep
        return { ...pending(name + ' を予備用に補給します。'), missing:{name, count:target} }
      }
      if (!recovering) {
        // A full chest takes nothing: one stack of rubble comes out first (dragon-reserve-room.js).
        const clearing = await makeRoom(pos, slots, name, Math.min(wanted, available), '予備のラージチェスト')
        if (clearing) return clearing
      }
      // A move that moved nothing is said with its reason and counted: three in a row leave that thing for now (live
      // 2026-11-26 18:45-18:53 JST: 「food の予備装備の移動を確認します」 2,700 times in eight minutes, nothing moved, no reason).
      const trial = { stage: 'reserve-move', target: name, code: 'RESERVE_MOVE_NONE' }
      if (ctx.goal?.spent?.(trial)) continue
      const out = await moveStock(pos, name, Math.min(wanted, available), recovering)
      const movedNow = out?.progress?.confirmedTransferred ?? 0
      if (!movedNow && !cancelled()) {
        const noted = ctx.goal?.fail?.(trial, { paceMs: 10000 })
        if (noted?.exhausted) ctx.log?.('プレイヤーモード: ' + name + ' を予備チェストへ移せないため、ほかの装備を先に進めます（' + (out?.detail ?? out?.code ?? '理由不明') + '）')
        return pending(name + ' の予備装備を移せませんでした（' + (out?.detail ?? out?.code ?? '理由不明') + '）。')
      }
      return pending(name + ' の予備装備の移動を確認します。')
    }
    // Bank any slow-falling bottles available beyond the main kit. With no
    // phantom source in a permanently daylight Realm, the diamond pick and
    // the interior tower stair route remain usable after a death.
    if (kit === 'end') {
      const usable = row => row.name === 'minecraft:potion' && [40, 41].includes(row.metadata)
      const bottles = slots.filter(usable)
      if (recovering && !keepReserve && heldSlow() < 4 && bottles.length) {
        await box.withdraw(pos, observed => observed.filter(usable).slice(0, 4 - heldSlow()).map(row => ({
          chestSlot: row.slot, name:row.name, count:1
        })), {aborted:cancelled})
        return pending('復帰用の低速落下を取り出しています。')
      }
      if (!recovering && heldSlow() > 4 && bottles.length < 4) {
        const available = rows().filter(usable).slice(0, Math.min(heldSlow() - 4, 4 - bottles.length))
        await box.deposit(pos, available.map(row => ({slot:row.slot, name:row.name, count:1})), {aborted:cancelled})
        return pending('本番用の4本を残して低速落下の予備を預けます。')
      }
      function heldSlow () { return rows().filter(usable).length }
    }
    return done(recovering ? '復帰用装備の所持を確認しました。' : 'ラージチェストに予備を確認しました。')
  }

  const brewing = createDragonBrewing(ctx, { rows, acquire, station, fill, sleep })
  // Arrows for the nether are made only from feathers and flint (or gravel to sift) already in the bag or banked in a
  // mine. With feather 1 and no flint the Bot walked the surface for gravel among zombies, a skeleton and a creeper and
  // died (live 2026-12-07 15:34-15:46 JST, 「arrow を準備しています（0/32）」, death at 15315,73,11422); 32 arrows
  // also needed seven more feathers from chickens. The nether entry and the blaze search do not wait for that.
  const stored = name => { try { return held(name) + (mining.storedInMines?.(ctx, name) ?? 0) } catch { return held(name) } }
  // Gravel in the bag is sifted where the Bot stands; banked gravel counts from one sifting's worth (SIFT_GRAVEL).
  // Two gravel in an old mine's chest are not flint for arrows: sifting gives about one flint in ten, and the walk for
  // them took the Bot to a mine it cannot enter, every time the arrows' skip ran out (live 2026-12-09 15:39 and 16:19
  // JST, 「gravel は過去の採掘場 (15282, 11543)…に 2 個あるため、取りに下ります（持ち物 0、必要 16）」).
  const arrowStock = () => stored('feather') > 0 && (stored('flint') > 0 || held('gravel') > 0 || stored('gravel') >= SIFT_GRAVEL)
  const TOPUP_STALL_MS = 10 * 60 * 1000
  const FOOD_FIRST = 4, FOOD_FIRST_HOME_M = 48, FOOD_FIRST_HOUSE_M = 12 // food carried before any walk for a kit (prepare)
  const { KIT_KEEP } = require('./stronghold/outpost-supplies')
  // A count that has not risen for TOPUP_STALL_MS is skipped for TOPUP_SKIP_MS, then tried again from a fresh start.
  const TOPUP_SKIP_MS = 30 * 60 * 1000
  // Counted as the kit's own time on the line, a look at a time (supply-stall-watch.js).
  const toppingStalled = (name, have, options) => require('./supply-stall-watch').stalled(ctx.shared.netherTopUp ??= {}, name, have, typeof ctx.now === 'function' ? ctx.now() : Date.now(), options)
  const saidOnce = line => {
    const notes = ctx.shared.netherSupplyNotes ??= new Map()
    const at = (ctx.now ?? Date.now)(), ago = at - notes.get(line)
    if (ago >= 0 && ago < 60000) return
    notes.delete(line)
    notes.set(line, at)
    if (notes.size > 32) notes.delete(notes.keys().next().value)
    ctx.log?.('プレイヤーモード: ' + line)
  }
  async function prepare (kind) {
    if (!getInventory() || cancelled()) return pending('遠征用の持ち物の受信を待ちます。')
    const kit = kind === 'nether' ? nether
      : kind === 'reserve-end' ? combined(end, spare)
        : kind === 'reserve-end-compact' ? compactReserveKit(rows(), worn())
          : require('./keep-inventory').keepInventoryRule(ctx) ? endLight : end
    const tiered = kit === endLight
    // Something to eat before any walk for the kit: live 2026-12-11 19:05 JST the End kit went out for raw iron with
    // food 0 and the diamond chestplate alone, and two skeletons and a creeper took the Bot to 8.65 35 m from home;
    // 「food 0/1」 was asked only after the hits. Not waited on past TOPUP_STALL_MS of its own.
    // Apples, carrots and the like carried count here (food-stock.js SNACKS): live 2026-12-11 19:29:36 JST, with the
    // home's apples taken, the rule went out for logs to cook with.
    const roadFish = kind === 'end' && require('./stronghold/road-meal').onRoad(ctx, FOOD_FIRST) ? held('cod') + held('salmon') : 0
    const eats = roadFish + held('food') + require('./food-stock').SNACKS.reduce((sum, name) => sum + held(name), 0)
    // At home only, or with nothing at all to eat: one fish eaten on the way is not a turn back. Live 2026-12-11
    // 20:34 JST, 38 m short of the mine with three cooked fish and hunger 20, the rule turned the Bot 100 m back to the
    // waterside through five skeletons.
    const origin = ctx.shared.playerHouse?.origin, feet = ctx.getFeet?.()
    // A shaft can run right under the bed. Passing its X/Z coordinates
    // underground cannot make a field trip a new departure from home.
    const homeLevel = !!origin && !!feet && Math.abs(feet.y - origin.y) <= require('./station-yard').RISE_M &&
      !insideMine(ctx, ctx.memory?.early?.mine?.branch)
    const atHome = homeLevel && Math.hypot(feet.x - origin.x - 3, feet.z - origin.z - 3) <= FOOD_FIRST_HOME_M
    // A walk that set out with the four asks again only at nothing, or back inside the house: live 20:54:55 JST, 49 m
    // out with one fish eaten on the way (4 → 3), the rule turned the Bot back to fish once more.
    const inHouse = homeLevel && Math.hypot(feet.x - origin.x - 8, feet.z - origin.z - 8) <= FOOD_FIRST_HOUSE_M
    if (eats >= FOOD_FIRST) ctx.shared.dragonFoodFirstMet = true
    else if (eats === 0 || inHouse) delete ctx.shared.dragonFoodFirstMet
    const deliveringFuel = kind === 'end' && refitIron.refitting(ctx.memory) && ctx.memory.stronghold.ironOven &&
      (refitIron.nearDelivery(ctx) || ctx.operations.food?.snapshot?.()?.hunger >= 18 && runtime.raw()?.health >= 18)
    if (!deliveringFuel && runtime.raw()?.dimension === 'overworld' && eats < FOOD_FIRST && (atHome && !ctx.shared.dragonFoodFirstMet || eats === 0) && !toppingStalled('food_first', eats, { budget: true })) {
      saidOnce(`食べ物が ${eats} 個のため、装備を集めに出る前に ${FOOD_FIRST} 個まで用意します。`)
      return { ...await acquire('food', FOOD_FIRST), done: false }
    }
    // Consumables of a kit that was once complete are topped up only below three quarters: arrows spent on a zombie
    // or two between the rounds sent the Bot back for one more feather instead of into the nether (live 2026-12-07
    // 03:21-03:48 JST, arrows 27-31 of 32, nether entry never reached).
    const filled = ctx.shared.dragonKitFilled ??= {}
    // An iron piece that broke is made again, but under keepInventory not waited on past TOPUP_STALL_MS without one
    // more ingot or raw iron in the bag: the kit goes on with the armour it has and asks again after TOPUP_SKIP_MS.
    // Skeletons by the house door wore the pieces out one after another while the kit was made (leggings 15:08,
    // helmet 16:32 JST on 2026-12-09), each one seven or six ingots from a mine whose sites were spent, with food 15
    // of the 16 the gate asks for (「iron_helmet 0/1 ← iron_ingot 0/6」). A death in the nether loses nothing then.
    // The ten minutes are a share of each forty, not started again by each ingot (supply-stall-watch.js `budget`).
    // One count for the iron pieces together (ingots, raw iron and the ingots in the pieces carried or worn): a count a
    // piece, one after the other, asked ten minutes for the leggings, then ten for the chestplate that wore out next
    // (17:07 and 17:37 JST), and thirty minutes later each again.
    // Armour the home's chests give at once goes on first, also for a kit committed for a way back in and after
    // the iron's ten minutes are spent (nether/armor-at-hand.js): a walk and a craft, no mining. A piece not in the
    // bag after TOPUP_STALL_MS of the kit's own time is passed for TOPUP_SKIP_MS (every wait has an end).
    // Worn-out equipment after repeated stronghold deaths: put on the
    // armour already available in the house before walking to the iron mine.
    // This never invites a trip back from the field or relaxes the End kit.
    const refitHere = kind === 'end' && atHome && refitIron.refitting(ctx.memory)
    if (inHouse && (kind === 'reserve-end-compact' || kit === end) && runtime.armor?.()?.known === true) {
      const taken = await require('./dragon-supply-kit').reusableAtHome(ctx, rows(), worn(), { held, bank, pending })
      if (taken) return taken
      if (cancelled() || !getInventory()) return pending('予備装備と持ち物を確認します。')
    }
    if (refitHere && inHouse && require('./stronghold/bow-reserve').needsSpare(ctx, rows()) && !toppingStalled('refit:bow', 1)) {
      const spareBow = await require('./dragon-stored-items').takeStored(ctx, 'bow', 2, { held, bank, pending, nearOnly: true })
      if (spareBow) return { ...spareBow, done: false }
    }
    if ((kind === 'nether' || refitHere) && runtime.raw()?.dimension === 'overworld' && runtime.armor?.()?.known === true) {
      const atHand = require('./nether/armor-at-hand')
      const piece = atHand.next(ctx.shared, ctx.getFeet?.(), worn(), rows(), refitHere ? {} : { mined: m => mining.storedInMines?.(ctx, m) ?? 0 })
      const state = ctx.shared.netherArmorAtHand ??= {}
      if (piece && toppingStalled('armor:athand', atHand.covered(worn(), rows()).size)) {
        if (state.passed !== piece.slot) { state.passed = piece.slot; ctx.log?.(`プレイヤーモード: 家のチェストの防具（${piece.make ?? piece.take}）を ${Math.round(TOPUP_STALL_MS / 60000)} 分用意できなかったため、今ある防具で進みます（${Math.round(TOPUP_SKIP_MS / 60000)} 分後にもう一度確かめます）`) }
      } else if (piece) {
        if (state.said !== piece.slot) {
          state.said = piece.slot; delete state.passed
          ctx.log?.(piece.make
            ? `プレイヤーモード: ${piece.slot} の防具がないため、${piece.fromMine ? '家と採掘場' : '家'}のチェストの ${piece.take} ${piece.count} 個で ${piece.make} を作って着けます`
            : `プレイヤーモード: ${piece.slot} の防具がないため、家のチェストにある ${piece.take} を取りに戻って着けます`)
        }
        if (held(piece.take) < piece.count) {
          const taken = await require('./dragon-stored-items').takeStored(ctx, piece.take, piece.count, { held, bank, takeAny, pending, allowFarHome: true, allowSingle: true })
          if (taken) return { ...taken, done: false }
          // The rest from a mine's room (mine-fetch.js, by the supplies' own way to it).
          if (piece.fromMine) return { ...await acquire(piece.take, piece.count), done: false }
        } else if (piece.make) return { ...await acquire(piece.make, held(piece.make) + 1), done: false }
      } else if (state.said) delete state.said
      if (refitHere && !held('shield') && !count('shield', worn()) && !toppingStalled('refit:shield', 0)) {
        const stored = await require('./dragon-stored-items').takeStored(ctx, 'shield', 1, { held, bank, takeAny, pending, allowSingle: true })
        if (stored) return { ...stored, done: false }
      }
    }
    const ironKit = require('./dragon-nether-armor')
    const passedArmor = new Set()
    let armor = kind === 'nether' ? ironKit.armorWanted(worn(), rows()) : null
    // With every item kept through a death, an iron piece is made from iron the bag and the home's chests hold; the
    // trip to a mine for it is not the kit's (dragon-nether-armor.js `ironShort`).
    const ironHome = () => { const b = require('./nether/tunnel-pick-budget'); return b.banked(ctx.shared, 'iron_ingot', { home: true }) + b.banked(ctx.shared, 'raw_iron', { home: true }) }
    const short = armor && armor[0] !== 'golden_boots' && require('./keep-inventory').keepInventoryRule(ctx) ? ironKit.ironShort(armor[0], rows(), ironHome()) : null
    if (short) {
      const said = ctx.shared.netherIronShort ??= {}
      if (said.line !== `${armor[0]}:${short.have}`) { said.line = `${armor[0]}:${short.have}`; ctx.log?.(`プレイヤーモード: ネザー用の鉄の防具（${armor[0]}）は、鉄が手元と家のチェストに合わせて ${short.have} 個しかないため（必要 ${short.need}）、採掘場へは取りに行かず今ある防具で進みます`) }
      for (const piece of ironKit.IRON_PIECES) passedArmor.add(piece)
      armor = ironKit.armorWanted(worn(), rows(), passedArmor)
    }
    if (armor && armor[0] !== 'golden_boots' && require('./keep-inventory').keepInventoryRule(ctx) &&
        toppingStalled('armor:iron', ironKit.ironAtHand([...worn(), ...rows()]), { budget: true })) {
      const watch = ctx.shared.netherTopUp['armor:iron']
      if (watch && !watch.said) { watch.said = true; ctx.log?.(`プレイヤーモード: ネザー用の鉄の防具（${armor[0]}）を ${Math.round(TOPUP_STALL_MS / 60000)} 分用意できないため、今ある防具で進みます（キープインベントリ中。${Math.round(TOPUP_SKIP_MS / 60000)} 分後にもう一度用意します）`) }
      for (const piece of ironKit.IRON_PIECES) passedArmor.add(piece)
      armor = ironKit.armorWanted(worn(), rows(), passedArmor)
    }
    // Gold boots are not waited for when no gold is at hand and a death loses nothing (nether/boots-waiver.js).
    const noBoots = kind === 'nether' && (armor?.[0] === 'golden_boots' || count('golden_boots', worn()) + held('golden_boots') < 1) &&
      require('./nether/boots-waiver').bootsWaived(ctx, typeof ctx.now === 'function' ? ctx.now() : Date.now())
    // A nether kit accepted a moment ago is not judged line by line again on the way to the gate (nether/kit-commit.js).
    const nowMs = typeof ctx.now === 'function' ? ctx.now() : Date.now()
    // Gold boots that are owed (none worn or carried, and not waived) are not part of that: the step after the kit
    // would stand on putting them on.
    let leaving = kind === 'nether' && kitCommit.committed(ctx.shared, nowMs)
    // Back from the tunnel for pickaxes only: the kit carried is committed as after a death there (nether/pick-return.js).
    if (kind === 'nether' && !leaving && runtime.raw()?.dimension === 'overworld' &&
        require('./nether/pick-return').backForPicks({ nether: ctx.memory?.nether, accepted: filled[kind] === true, keepInventory: require('./keep-inventory').keepInventoryRule(ctx), items: [...rows(), ...worn()] }) &&
        kitCommit.reenter(ctx.shared, nowMs)) {
      leaving = true
      ctx.log?.(`プレイヤーモード: ツルハシを用意しに戻っただけのため、ネザー用の装備はそろえ直しません（岩に使えるツルハシ・剣・食料 ${NETHER_FOOD_MIN} 個だけ確かめて入り直します。1 時間に 3 回まで）`)
    }
    // A kit committed for a way back in (a death, the pickaxes) keeps its commitment while what it still asks is made:
    // released, the kit after the new pickaxe was judged in full again.
    const reentry = leaving && ctx.shared.netherKitCommit?.reentry === true
    if (leaving && armor?.[0] === 'golden_boots' && !noBoots) {
      if (reentry) return { ...await acquire(armor[0], armor[1]), done: false }
      kitCommit.release(ctx.shared); leaving = false
    }
    if (armor && !leaving && !(noBoots && armor[0] === 'golden_boots')) return { ...await acquire(armor[0], armor[1]), done: false }
    // The nether is reached through a tunnel (nether/fortress-tunnel.js): a working pickaxe goes in with the kit. The
    // kit had none, the iron pickaxe broke, and the Bot stood by the nether gate on 「ツルハシを持ち直してから地下通路を
    // 掘ります」 (live 2026-12-08 12:56-13:06 JST, (1934, 72, 1455)). One about to break (0/250 went in) does not count.
    // A worn one carried counts in the held total, so one more than is carried is asked for: asked for 1, the acquire
    // answered 「iron_sword を持ち物で確認しました。」 for the sword about to break, and the Bot stood 19 m from the gate
    // (live 2026-12-08 23:09-23:11 JST, (15455, 64, 11636)).
    // Working means one the hands take for rock (dig-tool.js): a diamond pickaxe down to the uses kept for obsidian
    // counted, and the kit went in with nothing that digs netherrack (live 2026-12-09 20:24 JST).
    const rockPicks = [...rows(), ...worn()].filter(row => !(row?.durabilityRemaining < 20))
    // A tool replaced leaves the accepted kit accepted (`filled`): its arrows and food were not what wore out.
    // The commitment stays as well, for any kit accepted and not only a way back in: released for a sword that wore
    // out on the walk, the kit at the gate was judged in full, the armour's half-hour skip had just run out, and the
    // Bot walked the 173 m home again for iron it could not have (live 2026-12-10 09:19:10 at the gate, 09:19:18
    // 「stone_sword 1/2 ← stick…」, 09:19:26 「iron_chestplate 0/1 ← iron_ingot 0/21」 and the walk home).
    if (kind === 'nether' && (!hasWorkingPick(rockPicks, 'stone') || require('./dig-tool').noPickFor(rockPicks))) { const pick = kitTool('pickaxe', held('iron_ingot')); return { ...await acquire(pick, held(pick) + 1), done: false } }
    // The same for the sword: the one carried went with the pickaxe, and the fights by the gate were taken by hand.
    // Iron when the ingots lie in the bag, else stone (nether/kit-tools.js): the kit does not wait on iron for them.
    if (kind === 'nether' && ![...rows(), ...worn()].some(row => row?.count > 0 && !(row.durabilityRemaining < 20) && /^minecraft:(?:stone|iron|diamond|netherite)_sword$/.test(row.name))) {
      // Not waited on where it cannot be made: with a sword still carried and the parts for another in the bag, the
      // kit goes on after two minutes of its own time and the hunt makes it in the nether (nether/hunt-sword.js).
      const huntSword = require('./nether/hunt-sword')
      const carrying = [...rows(), ...worn()]
      const waited = huntSword.swings(carrying) > 0 && huntSword.parts(rows()) && toppingStalled('sword', huntSword.swings(carrying), { stallMs: huntSword.SWORD_WAIT_MS })
      if (!waited) { const sword = kitTool('sword', held('iron_ingot')); return { ...await acquire(sword, held(sword) + 1), done: false } }
      saidOnce(`新しい剣を ${Math.round(huntSword.SWORD_WAIT_MS / 60000)} 分ここで作れないため、今の剣（残り ${huntSword.swings(carrying)} 回）で進み、材料を持ったままネザーの中で作ります。`)
    }
    // Pickaxe uses for the rest of the tunnel to the fortress go in with the kit (nether/tunnel-pick-budget.js); one
    // pickaxe a trip took a walk back through the gate every 120 m. Not waited on past TOPUP_STALL_MS.
    if (kind === 'nether') {
      const budget = require('./nether/tunnel-pick-budget')
      const carriedPicks = [...rows(), ...worn()]
      // A diamond pickaxe for it when three diamonds are in the bag or the home's chests. The ones in the rooms of
      // the mines (seven at Y-15) are a trip of their own and are not counted.
      const diamonds = held('diamond') + budget.banked(ctx.shared, 'diamond', { home: true })
      let want = budget.pickWanted(ctx.memory?.nether, carriedPicks, { diamonds })
      const uses = budget.carriedUses(carriedPicks)
      // Below the least a trip carries (`tripFloor`) the top-up is made where the Bot is and is not given up: what
      // has not come in ten minutes of the kit's time is then a stone pickaxe (cobblestone and a stick), not the
      // diamond one whose diamonds lie in a mine's room.
      const floor = budget.tripFloor(ctx.memory?.nether)
      const stalledNow = !!want && !leaving && toppingStalled('tunnel_pickaxe', uses)
      if (want && stalledNow && uses < floor) want = budget.pickWanted(ctx.memory?.nether, carriedPicks, { diamonds: 0 })
      // A stone pickaxe whose parts lie in the bag is made wherever the Bot stands, up to the tunnel's whole length:
      // with the five logs of a tree just felled by the gate the kit would have gone in with three pickaxes, the
      // rest being left for the house 185 m away (live 2026-12-09 20:46 JST).
      const fromBag = want?.[0] === 'stone_pickaxe' && held('cobblestone') >= 3 && (held('stick') >= 2 || held('planks') >= 2 || held('log') >= 1)
      // On a walk to the gate with the kit accepted (`leaving`) only that is done: it needs no step away.
      if (want && (fromBag || !leaving && budget.topUpHere({ feet: ctx.getFeet?.(), origin: ctx.shared.playerHouse?.origin, uses, floor }) && (uses < floor || !stalledNow))) {
        saidOnce(`地下通路の残り約 ${budget.cellsLeft(ctx.memory?.nether)} ブロック分のツルハシを用意します（${want[0]}）。`)
        return { ...await acquire(want[0], want[1]), done: false }
      }
    }
    if (leaving) {
      // The cobblestone of a stay (nether/trip-cobble.js, else the kept 24) goes in on a way back in too, not waited on
      // past TOPUP_STALL_MS: live 2026-12-11 16:19:21 JST the Bot went back in for pickaxes only with cobblestone 0,
      // where every climb of the hunt and every stone pickaxe of the tunnel needs it.
      const cobbleWant = require('./nether/trip-cobble').enough(ctx.memory?.nether) ?? require('./nether/tunnel-picks').COBBLE_KEEP
      // Half is enough to go, and the ten minutes are the whole time (`budget`): live 2026-12-11 16:33-16:47 JST it went
      // to the old mine and home for four, 14 of 29 after a quarter of an hour.
      if (kind === 'nether' && held('cobblestone') < Math.ceil(cobbleWant / 2) && !toppingStalled('leave_cobble', held('cobblestone'), { budget: true })) {
        saidOnce(`丸石が ${held('cobblestone')} 個のため、入り直す前に ${cobbleWant} 個まで用意します。`)
        return { ...await acquire('cobblestone', cobbleWant), done: false }
      }
      if (held('food') >= NETHER_FOOD_MIN) return done('出発を決めた装備のまま、ネザーゲートへ向かいます。')
      kitCommit.release(ctx.shared)
      ctx.log?.(`プレイヤーモード: ゲートへ向かう途中で食料が ${held('food')} 個（${NETHER_FOOD_MIN} 個未満）になったため、ネザー用の装備をそろえ直します`)
    }
    const probe = kind === 'nether' && require('./nether/probe-kit').probeKit(ctx)
    if (probe) {
      if (!probe.ready) return { ...await acquire('food', probe.meals, { forageHere: true }), done: false }
      const reason = '初回の偵察装備を確認しました。ネザー側の足場と退路を確保して一度戻ります。'
      saidOnce(reason)
      return done(reason)
    }
    const recheck = kit === end && runtime.armor?.()?.known === true
    for (const [name, need] of require('./dragon-supply-kit').orderForMine(ctx, kit, recheck && rows(), recheck && worn())) {
      const equipped = tiered ? countOrBetter(name, worn()) : count(name, worn()), carried = tiered ? countOrBetter(name, rows()) : held(name)
      if (kind === 'nether' && name === 'bow') {
        const extra = require('./nether/fortress-arrows').gravelForArrows(ctx, held)
        if (extra && !toppingStalled('fortress:flint', held('flint'), { stallMs: 90000, budget: true })) {
          const reason = `近くの砂利で要塞の矢に使う火打石を集めます（あと${extra}個）。`
          ctx.activity?.(reason)
          await collect(ctx, 'flint', { siftBatch: extra, localOnly: true })
          return pending(reason)
        }
      }
      if (equipped + carried >= need || noBoots && name === 'golden_boots') continue
      if (kind === 'nether' && name === 'bow') {
        const gate = require('./nether/gate-supply').gateSupply(ctx, held, stored)
        // A bow timeout must not turn an obsidian descent around halfway
        // or interrupt the recovery of water placed over a lava source.
        if (gate?.[0] === 'obsidian') return { ...await acquire(...gate), done: false }
        const meals = Math.ceil(nether.find(([key]) => key === 'food')[1] / 2)
        if (require('./nether/nether-food').foodOnBowSearch(ctx, held, meals)) {
          return { ...await acquire('food', meals, { forageHere: true }), done: false }
        }
        if (require('./nether/gate-supply').stopWidening(ctx, held, stored)) {
          saidOnce('昼間の探索で弓や糸の入手先が見つからないため、探索範囲を広げずに盾と剣でネザー要塞に向かいます。')
          continue
        }
        if (gate && !toppingStalled('optional:bow', equipped + carried)) {
          return { ...await acquire(gate[0], gate[1], { spareBucket: gate[0] === 'bucket' }), done: false }
        }
      }
      // Below the line the kit sends the Bot in at (a margin over the hunt's turn-back line), no rule below lets the food go
      // (nether/nether-food.js).
      if (kind === 'nether' && name === 'arrow') {
        const order = require('./nether/fortress-arrows').ammoOrder(ctx, held)
        if (order && !toppingStalled('fortress:arrows', carried, { stallMs: 3 * 60000, budget: true })) {
          return { ...await acquire(...order), done: false }
        }
        if (!order) {
          const gathering = await require('./nether/fortress-arrows').visitGravel(ctx, held)
          if (gathering) return gathering
        }
      }
      // A return to a confirmed spawner is already admitted at half the
      // full stock. Pass that same number to the hunter so it can cook
      // the last meal instead of pursuing another six animals.
      const route = ctx.memory?.nether
      const departure = TOPPED.has(name) && (kind === 'reserve-end-compact' || kind === 'end') &&
        !ctx.memory?.stronghold?.departed && require('./stronghold/outpost-supplies').tripStock(ctx, name)
      const minimum = kind === 'reserve-end-compact' ? departure?.required : null
      const refill = departure?.refill ?? (kind === 'nether' && name === 'food' ? require('./nether/nether-food').refillGoal(route, need) : need)
      if (kind === 'nether' && name === 'food' && equipped + carried < NETHER_FOOD_ENTER) { delete filled[kind]; return { ...await acquire(name, refill - equipped), done: false } }
      if (filled[kind] && TOPPED.has(name) && equipped + carried >= Math.ceil(need * 0.75)) continue
      // A trip back to a hunting place the dug tunnel leads to asks only the cobblestone its stay uses (nether/trip-cobble.js).
      const tripCobble = kind === 'nether' && name === 'cobblestone' ? require('./nether/trip-cobble').enough(ctx.memory?.nether) : null
      if (tripCobble != null && equipped + carried >= tripCobble) continue
      // Half the nether's arrows, food and cobblestone is enough to go in, filled before or not: the last four arrows
      // sent the Bot walking the surface for one flint (live 2026-12-07 17:27-17:32 JST, arrow 28/32 ← flint 0/1), and
      // the food went 14 → 18 of 32 in twenty minutes of missed hunts (17:44-18:03 JST) with the gate waiting. The
      // nether hunt turns back on its own when the food runs low (dragon-nether.js `hunt`).
      // The same half is enough for every kit since 2026-12-09: the End's 128 arrows are thirty-two flint and thirty-two
      // feathers, and the rule that let the nether go in stood only in the nether's kit.
      // Once at its half, a count stays passed down to three eighths: a meal and a fight between two items of the kit
      // took each one back under its line in turn (live 2026-12-11 23:19:43 JST, the End kit's food 16 → 15 by one meal
      // dropped the arrows at 59/64 for fishing again).
      const passKey = kind + ':' + name, passed = ctx.shared.dragonKitPassed ??= {}
      if (TOPPED.has(name) && equipped + carried >= Math.ceil(need * 0.5)) { passed[passKey] = true; continue }
      if (TOPPED.has(name) && equipped + carried >= (minimum ?? Math.ceil(need * KIT_KEEP)) &&
          (passed[passKey] || kind === 'end' && require('./stronghold/outpost-supplies').atStockedPortal(ctx))) continue
      if (tiered && kind === 'end' && name === 'food' && carried >= OTHER_KIT_FLOOR.food && require('./stronghold/trip-room').outpost(ctx)) {
        saidOnce(`要塞の復帰地点と起動したポータルを確認しました。移動後に残った食料${carried}個で本戦へ進みます。`)
        continue
      }
      delete passed[passKey]
      // A kit accepted once is not taken back for what the walk to its use spent: at a quarter it still goes in. The
      // nether kit was accepted with 17 arrows, zombies on the way to the gate took six, and at 9 m from the gate the
      // Bot turned back 191 m for feathers (live 2026-12-08 03:42 JST, arrow 11/32 ← feather 0/6); each walk spends
      // arrows again. A trip's own hunts turn back when food runs low.
      // No share holds either: a quarter was spent on the next walk too (16 arrows on creepers and phantoms in one night
      // walk, 5 left at the gate and the Bot turned back for feathers again, live 2026-12-08 08:30-08:41 JST). Once
      // accepted, only an empty count sends the Bot back.
      if (kind === 'nether' && filled[kind] && TOPPED.has(name) && equipped + carried > 0) continue
      if (kind === 'nether' && name === 'arrow' && !arrowStock()) { saidOnce('ネザー用の矢は材料（feather・flint）が手元と採掘場にないため、今ある ' + carried + ' 本で進みます。'); continue }
      // A consumable whose count has not risen for TOPUP_STALL_MS is not waited for: the nether goes ahead with what is
      // carried. Chickens out of reach and skeletons on the way spent the arrows faster than they were made (live
      // 2026-12-08 10:38-11:02 JST, arrow 8 → 1 of 32 ← feather 0/7, the goal 25 minutes without progress).
      if (kind === 'nether' && TOPPED.has(name) && toppingStalled(name, equipped + carried)) { saidOnce(`ネザー用の ${name} が ${Math.round(TOPUP_STALL_MS / 60000)} 分増えないため、今ある ${equipped + carried} 個で進みます。`); continue }
      // What the nether trip can do without (the sword answers a blaze, dragon-nether.js `hunt`) is not waited on for
      // ever either: a bow is three strings from spiders that a Realm kept at day seldom has, and a kit item that
      // cannot be made kept the gate waiting however long. Tried again after TOPUP_SKIP_MS.
      if (kind === 'nether' && NETHER_OPTIONAL.has(name) && toppingStalled('optional:' + name, equipped + carried)) { saidOnce(`ネザー用の ${name} を ${Math.round(TOPUP_STALL_MS / 60000)} 分用意できないため、持たずに進みます。`); continue }
      // The other kits are not waited on for ever either, above a floor the End's fight cannot do without (the bow
      // answers the crystals and the dragon in flight, dragon-end.js).
      if (kind !== 'nether' && TOPPED.has(name) && equipped + carried >= (minimum ?? OTHER_KIT_FLOOR[name] ?? 0) && toppingStalled(kind + ':' + name, equipped + carried)) { saidOnce(`遠征用の ${name} が ${Math.round(TOPUP_STALL_MS / 60000)} 分増えないため、今ある ${equipped + carried} 個で進みます。`); continue }
      delete filled[kind]
      // Short of the trip's own count, only that is asked: live 2026-12-11 14:21:07 JST, 21 carried of the 29 such a
      // trip uses, the kit asked 128 and sent the Bot 180 m to a mine's store.
      if (tripCobble != null) return { ...await acquire(name, Math.min(need, tripCobble) - equipped), done: false }
      return { ...await acquire(name, refill - equipped), done: false }
    }
    filled[kind] = true
    const wantedPotions = kind === 'reserve-end' || kind === 'reserve-end-compact' ? 8 : 4
    if (kind !== 'nether' && brewing.countPotion('slow_falling') < wantedPotions &&
        (held('phantom_membrane') > 0 || ctx.operations.perception.entities().some(e => e.entityType === 'minecraft:phantom' && e.alive !== false))) {
      return { ...await brewing.brew('slow_falling', { count:wantedPotions }), done:false }
    }
    if (kind === 'nether' && kitCommit.commit(ctx.shared, nowMs)) ctx.log?.(`プレイヤーモード: ネザー用の装備がそろったため出発します。ゲートをくぐるまでの ${Math.round(kitCommit.COMMIT_MS / 60000)} 分は、途中で減った食料（${NETHER_FOOD_MIN} 個以上）や矢・ツルハシの補充には戻りません`)
    return done('遠征用の装備・食料・矢・足場の所持を確認しました。')
  }
  async function waterAt (cell, options = {}) {
    if (!held('water_bucket')) return pending('水バケツが必要です。')
    await useWater('water_bucket', cell, options)
    const actual = getBlock(cell.x, cell.y + 1, cell.z)
    const depth = actual?.properties?.liquid_depth?.value ?? actual?.properties?.liquid_depth
    return actual?.known === true && /^minecraft:(?:flowing_)?water$/.test(actual.name ?? '') && depth === 0 && !actual.extra?.length ? done('水源を確認しました。') : pending('注いだ水源の受信を待ちます。')
  }
  // Any chest, single or large: `bank` reads only a 54-slot chest, and the house's single chests holding saplings
  // answered 「54枠を確認します」 every five minutes with nothing taken (live 2026-11-29 00:54-00:59 JST).
  async function takeAny (p, n, c) {
    if (!await reachChest(p)) return pending('チェストへ近づきます。')
    const out = await box.withdraw(p, slots => select(slots, n, c, true), { aborted: cancelled })
    return out?.progress?.confirmedTransferred > 0 ? done(n + ' を取り出しました。') : pending(n + ' を取り出せませんでした（' + String(out?.code ?? out?.status ?? '?') + '）。')
  }
  return { acquire, prepare, reserve, waterAt, fill, weapon, arm, station, stationReserved: reserved, prepareHomeIron: batch => homeIron.prepareHomeIron(ctx, batch, { held, house, acquire }),
    store:(p,n,c) => bank(p,n,c,false), withdraw:(p,n,c) => bank(p,n,c,true),
    takeAny, ...brewing }
}
module.exports = { createDragonSupplies }
