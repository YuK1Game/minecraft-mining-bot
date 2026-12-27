'use strict'

const { createHousePorts } = require('./house/house-ports')
const { spiralPoint } = require('./house/house-sand')
const { approachHome } = require('./dragon-early-home')
const { threatWait, WAIT_MS } = require('./dragon-threat-wait')
const { foodReach, NEAR_M } = require('./dragon-food-reach')
// Same cap as foraging.execute's MAX_BATCH (player modes do not require legacy survival directly).
const MAX_BATCH = 8
const { partial, failed, blocked } = require('./return/return-result')
const { homeTarget, homeUse, same } = require('./dragon-home-use')
const { homeCookBlocked } = require('./raw-meat-keep')
const { createOpenStand } = require('./open-stand')
const { withCollectableDrops, noteFailedDrops } = require('./player-drops')
const { tryFishing } = require('./fishing/fishing-step')

const PROVISIONS = /^minecraft:(?:bread|cooked_(?:beef|porkchop|chicken|rabbit|mutton|salmon|cod)|baked_potato)$/
const MEAT = /^minecraft:(beef|porkchop|chicken|rabbit|mutton|salmon|cod)$/
const SEED_GRASS = /^minecraft:(?:short_grass|tallgrass)$/
const AIR = /^minecraft:(?:air|cave_air)$/
const THREAT = new Set(['NEARBY_THREAT', 'THREAT_OBSERVATION_UNKNOWN'])
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)
const key = at => [at.x, at.y, at.z].join(',')
// result: what the step did, in the return's shape (return-result.js): status, code, confirmed progress and what is left.
const pending = (reason, result = null) => result ? { done: false, reason, result } : { done: false, reason }
const cell16 = at => at ? [at.x, at.y, at.z].map(v => Math.floor(v / 16)).join(',') : '?'
const known = (cell, names) => cell?.known === true && names.test(cell.name)
const dropId = drop => String(drop?.entityId ?? drop?.runtimeEntityId ?? drop?.runtimeId ?? drop?.id ?? '')
const worldRevision = ctx => { const rev = ctx.runtime?.host?.()?.world?.revision; return typeof rev === 'function' ? rev() : rev ?? null }

function farmSites (getBlock, center) {
  const result = new Map()
  // Two blocks from received surface water: irrigated soil, with a dry stand
  // beside it. Restrict plots to outside the starter house and porch.
  for (let dx = -12; dx <= 17; dx++) for (let dz = -12; dz <= 17; dz++) for (let dy = -2; dy <= 2; dy++) {
    const x = center.x + dx, y = center.y + dy, z = center.z + dz
    if (!known(getBlock(x, y, z), /^minecraft:(?:flowing_)?water$/)) continue
    for (const [ox, oz] of [[2, 0], [-2, 0], [0, 2], [0, -2]]) {
      const at = { x: x + ox, y, z: z + oz }
      if (at.x >= center.x - 1 && at.x <= center.x + 7 && at.z >= center.z - 1 && at.z <= center.z + 10) continue
      const dirt = getBlock(at.x, y, at.z)
      if (dirt?.protected || dirt?.protectionSource || !known(dirt, /^minecraft:(?:dirt|grass_block|grass)$/)) continue
      if (!known(getBlock(at.x, y + 1, at.z), AIR) || !known(getBlock(at.x, y + 2, at.z), AIR)) continue
      result.set(key(at), at)
    }
  }
  return [...result.values()].sort((a, b) => distance(a, center) - distance(b, center)).slice(0, 8)
}

const HOME_COOK_FAILS = 2, HOME_COOK_WINDOW_MS = 2 * 60000, HOME_COOK_BLOCK_MS = 5 * 60000
const SEARCH_STOP_M = 32, APPROACH_STOP_M = 3
// A plant the approach could not reach twice is left for a while: from the shut room the walk to the farm failed at
// once, and the food step asked it again for fourteen minutes with the Bot where it stood (live 2026-12-03 05:35-05:49
// JST, (15331.5, 79, 11509.5), 「収穫できる距離まで近づきます。」, 29 decisions again).
const HARVEST_MISSES = 2, HARVEST_REST_MS = 5 * 60000
const missedPlant = (state, at, now = Date.now()) => { const miss = state?.harvestMiss?.[key(at)]; return !!miss && miss.count >= HARVEST_MISSES && now - miss.at < HARVEST_REST_MS }
// Harvesting, tilling and sowing share the same bounded route memory. A farm
// job that cannot be reached must leave room for the other food sources.
function missPlant (ctx, state, at) {
  if (!state || ctx.cancelled()) return false
  const misses = state.harvestMiss ??= {}, last = misses[key(at)], now = (ctx.now ?? Date.now)()
  misses[key(at)] = { count: last && now - last.at < HARVEST_REST_MS ? last.count + 1 : 1, at: now }
  return missedPlant(state, at, now)
}
// A plant the Bot stood beside but could not see or dig (the preview refused it) counts the same: one in the stream
// below the Waterguard held the food step 28 minutes, 「収穫対象への射線と足元を確認します。」 at every look
// (live 2026-12-03 13:26-13:54 JST, (15314.5, 72, 11504.4)).
async function harvest (ctx, plant, block, state = null) {
  const miss = () => missPlant(ctx, state, plant)
  if (!await ctx.hands.approach(plant, 3) || ctx.cancelled()) { miss(); return pending('収穫できる距離まで近づきます。') }
  const target = { ...plant, accessPreparation: 'farm_harvest', expectedName: block.name, expectedRuntimeId: block.runtimeId }
  const mining = ctx.operations.mining
  if (!mining.preview([target]).ready) { miss(); return pending('収穫対象への射線と足元を確認します。') }
  if (state?.harvestMiss) delete state.harvestMiss[key(plant)]
  await mining.start([target])
  return pending('収穫入力後、作物と落下品を再確認します。')
}

async function tend (ctx, items, origin, state) {
  if (!Array.isArray(state.plots) || !state.plots.length) state.plots = farmSites(ctx.getBlock, origin)
  const now = (ctx.now ?? Date.now)()
  const seeds = items.find(item => item.name === 'minecraft:wheat_seeds' && item.count > 0)
  const plots = state.plots.map(at => ({ at, soil: ctx.getBlock(at.x, at.y, at.z), above: ctx.getBlock(at.x, at.y + 1, at.z) }))
  const ripe = plots.find(plot => known(plot.above, /^minecraft:wheat$/) && plot.above.properties?.growth === 7 && !missedPlant(state, { ...plot.at, y: plot.at.y + 1 }, now))
  if (ripe) return harvest(ctx, { ...ripe.at, y: ripe.at.y + 1 }, ripe.above, state)
  const empty = plots.filter(plot => known(plot.above, AIR) && !missedPlant(state, plot.at, now))
  if (!empty.length) return null
  if (!seeds) {
    const from = ctx.getFeet()
    let grass = null
    for (let dx = -8; dx <= 8; dx++) for (let dz = -8; dz <= 8; dz++) for (const dy of [0, 1, -1]) {
      const at = { x: Math.floor(from.x) + dx, y: Math.floor(from.y) + dy, z: Math.floor(from.z) + dz }
      const block = ctx.getBlock(at.x, at.y, at.z)
      if (known(block, SEED_GRASS) && !block.protected && !missedPlant(state, at, now) && (!grass || distance(from, at) < distance(from, grass.at))) grass = { at, block }
    }
    return grass ? harvest(ctx, grass.at, grass.block, state) : null
  }
  const ready = empty.find(plot => known(plot.soil, /^minecraft:farmland$/))
  const plot = ready ?? empty.find(plot => known(plot.soil, /^minecraft:(?:dirt|grass_block|grass)$/))
  if (!plot) return null
  const name = ready ? 'minecraft:wheat_seeds' : 'minecraft:stone_hoe'
  const tool = items.find(item => item.name === name && item.count > 0)
  if (!tool) return ctx.supplies.acquire('stone_hoe', 1)
  const approached = await ctx.hands.approach(plot.at, 3)
  if (ctx.cancelled()) return pending('畑の作業を中断しました。')
  if (!approached) return missPlant(ctx, state, plot.at) ? null : pending('本拠点の畑へ近づきます。', failed('FARM_UNREACHED'))
  const equip = await ctx.operations.inventory.equip(tool.slot)
  if (!equip || !['completed', 'unchanged', 'already_selected'].includes(equip.phase) || ctx.cancelled()) return pending('農具を持ち替えています。')
  const slot = ctx.runtime.inventory()?.items?.find(item => item.slot === equip.slot && item.name === name && item.count > 0)?.slot
  if (slot == null) return pending('農具の装備確認を待ちます。')
  // A plan the hand refuses (「対象の上面が見えていません」 from a stand below the plot) counts as a miss of that plot:
  // thrown out of the step it held the Bot 5 minutes by the farm with STEP_THREW (live 2026-12-09 13:29-13:34 JST,
  // feet (15325.5, 76, 11501.4)), and no other plot or food source was tried.
  try { await ctx.operations.interactions.useDragonItem({ item: name, position: plot.at, slot }) } catch (error) {
    ctx.log?.(`プレイヤーモード: 畑 (${plot.at.x}, ${plot.at.y}, ${plot.at.z}) に${ready ? '種をまけません' : '鍬を使えません'}（${String(error?.message ?? error).slice(0, 60)}）`)
    return missPlant(ctx, state, plot.at) ? null : pending('畑の作業の立ち位置を変えます。')
  }
  if (state.harvestMiss) delete state.harvestMiss[key(plot.at)]
  return pending(ready ? '種をまき、作物の出現を確認します。' : '耕した畑のブロック更新を待ちます。')
}

async function provisionFood (ctx, wanted = 32) {
  const getInventory = () => { const inventory = ctx.runtime.inventory(); return inventory?.known === true && !inventory.uncertain && !ctx.shared?.inventoryUncertain ? inventory : null }
  const inventory = getInventory()
  if (!inventory || ctx.cancelled()) return pending('食料の所持数を確認します。')
  const items = inventory.items ?? []
  const count = items.reduce((n, item) => n + (PROVISIONS.test(item.name) ? item.count : 0), 0)
  if (count >= wanted) return { done: true, reason: '遠征に持参する食料を確認しました。' }
  if (ctx.runtime.raw()?.dimension !== 'overworld') return pending('食料の補給には現世の拠点へ戻ります。')
  const state = ctx.memory.early ??= {}
  const feet = ctx.getFeet()
  // With no house yet (a fresh start) there is no kitchen: the hunt and the search around where the Bot began feed it,
  // and raw meat is eaten as it is (raw-meat-keep.js keeps it only for a house's furnace). Waiting for a house held a
  // Bot at health 4, hunger 16 and no food (live 2026-11-29 20:03-20:09 JST, 「食料を用意する本拠点を確認します」).
  const homeless = !ctx.shared.playerHouse?.origin
  // Stocking the home chest should not start a climb for a snack that
  // cannot fill it. Keep the emergency and first-meal choices intact,
  // and let the hunter keep its ordinary prey and fresh meat drops.
  const huntOptions = omitted => {
    const ids = new Set(omitted ?? [])
    if (ctx.shared.expeditionStarterOnly && !homeless && count > 0 && ctx.runtime.raw()?.health > 12) {
      for (const actor of ctx.operations.perception?.entities?.() ?? []) {
        if (actor.kind !== 'item') continue
        const name = actor.name ?? actor.item?.name
        const id = actor.runtimeId ?? actor.runtimeEntityId ?? actor.entityId ?? actor.id
        if (id != null && name && !PROVISIONS.test(name) && !MEAT.test(name)) ids.add(String(id))
      }
    }
    return ids.size ? { stockpile: true, excludeRuntimeIds: [...ids] } : { stockpile: true }
  }
  const origin = ctx.shared.playerHouse?.origin ?? (feet ? (state.foodAnchor ??= { x: Math.floor(feet.x), y: Math.floor(feet.y), z: Math.floor(feet.z) }) : null)
  if (!feet || !origin) return pending('食料を用意する本拠点を確認します。')
  const here = distance(feet, origin) < 25
  const road = require('./stronghold/road-meal').onRoad(ctx, wanted)
  const fishingOrigin = road ? null : origin
  const raw = items.find(item => MEAT.test(item.name) && item.count > 0)
  const wheat = items.filter(item => item.name === 'minecraft:wheat').reduce((n, item) => n + item.count, 0)
  const bread = wheat >= 3
  // One piece of raw meat is not a reason to walk home while another animal is in view (cook-trip.js).
  const rawCount = items.reduce((n, item) => n + (MEAT.test(item.name) ? item.count : 0), 0)
  // A hunt within the farm radius can still be outside the door. Finish a
  // small batch before going back in, unless the meal is needed now.
  const inHouse = !homeless && here && require('./house/house-exit').inside(origin, feet)
  const gatherMore = raw && !inHouse && rawCount < Math.min(require('./cook-trip').BATCH, wanted - count) &&
    !(Number(ctx.runtime.raw()?.health) <= 12 || (count === 0 && Number(ctx.operations.food?.snapshot?.()?.hunger) < 18))
  const seen = gatherMore ? ctx.operations.foraging?.preview?.(huntOptions()) : null
  const huntReady = seen?.ready === true && !foodReach(ctx.shared, { now: ctx.now }).given(seen.target?.runtimeId)
  // The steps of this goal and what is left of it, for the parent goal: gather, back to the kitchen, cook, receive.
  const left = step => ({ step, cooked: wanted - count, raw: rawCount })
  // The way home and the cook are each one way of the goal (goal/goal-ledger.js): three failures from the same
  // state and it is spent, and the step gathers on instead of standing at it. Another place, another count of raw
  // meat or another fuel is another state. One failure of the way home is a minute of not arriving from one
  // 16-block cell, one failure of the cook is a cook that gained nothing (20 s apart at least), at one furnace: the
  // house has two, and the other one is another way.
  const now = ctx.now ?? Date.now
  // A failed door approach should not strand a full batch on a different
  // route, nor prevent a bot already indoors from using its kitchen.
  const block = ctx.shared.dragonHomeCookBlocked
  const newApproach = block && !here && rawCount >= Math.min(wanted - count, require('./cook-trip').BATCH) &&
    now() - block.at > 30000 && block.from !== cell16(feet)
  const cookBlocked = !inHouse && !newApproach && homeCookBlocked(ctx.shared, now())
  if (block && !cookBlocked) { delete state.homeCookFails; delete ctx.shared.dragonHomeCookBlocked }
  const homeFailure = { stage: 'cook_return', code: 'HOME_NOT_REACHED', state: { from: cell16(feet) } }
  const cookFailure = (fuel, at) => ({ stage: 'cook', target: key(at), code: 'COOK_NOTHING', state: { raw: rawCount, fuel: fuel ?? null } })
  const spent = ctx.goal?.spent?.(homeFailure) === true
  const makeHouse = () => createHousePorts({ operations: ctx.operations, getBlock: ctx.getBlock, getInventory, disposed: ctx.cancelled, ...(ctx.sleep ? { sleep: ctx.sleep, now: ctx.now } : {}) })
  // Reconcile the kitchen when its furnace already opens from here. This does
  // not send a bot with no fuel on another walk home before its fuel gathering.
  const near = !homeless && !bread && here && ctx.operations.furnace?.snapshot ? homeTarget(ctx, 'furnace') : null
  const inspectHere = near?.state === 'standing' && createOpenStand({ getBlock: ctx.getBlock, getFeet: ctx.getFeet }).here(near.at)
  if (!raw && inspectHere && !spent && !cookBlocked) {
    const house = makeHouse(), fuel = require('./cook-fuel').cookFuel(items, 3)
    const recovered = await house.resumeSmelt(near.at, { outputOf: name => MEAT.test(name ?? '') ? name.replace('minecraft:', 'minecraft:cooked_') : null, accepts: name => PROVISIONS.test(name ?? ''), fuel: fuel?.name, fuelCount: fuel?.count })
    if (!getInventory() || ctx.cancelled()) return pending('食料の所持数を確認します。')
    if (recovered.produced > 0) return pending('かまどに残っていた食料の受け取りを確認しました。', partial('FOOD_COOKED', { progress: { cooked: recovered.produced }, remaining: left('receive') }))
    if (recovered.needed?.fuel && !fuel && !ctx.cancelled()) {
      const lack = require('./cook-fuel').fuelWanted(items, 3, ctx)
      const got = await ctx.supplies.acquire(lack.name, lack.count)
      return pending(got.reason, got.result)
    }
  }
  // No registered house, but the base being built has a furnace standing: the meat is cooked there (early-kitchen.js).
  const kitchens = require('./early-kitchen'), kitchen = homeless ? kitchens.earlyKitchen(ctx) : null
  // The registered house's furnace counts the same way: near it, a hurt Bot carries its meat home instead of eating it raw.
  const keptForKitchen = kitchens.noteKitchen(ctx, kitchen ?? (!homeless && !spent && !cookBlocked ? { origin } : null))
  const hurt = Number(ctx.runtime.raw()?.health) <= 12
  if (keptForKitchen && kitchen && raw) {
    const atKitchen = Math.hypot(feet.x - kitchen.origin.x - 8, feet.z - kitchen.origin.z - 8) < 25
    if (hurt || require('./cook-trip').cookNow({ raw: rawCount, here: atKitchen, huntReady })) {
      const amount = Math.min(8, rawCount, Math.max(1, wanted - count), raw.count)
      const lack = require('./cook-fuel').fuelWanted(items, amount, ctx)
      if (lack) { const got = await ctx.supplies.acquire(lack.name, lack.count); return pending(got.reason, got.result) }
      const fuel = require('./cook-fuel').cookFuel(items, amount)
      const out = await kitchens.cookAtKitchen(ctx, kitchen, { raw, amount, fuel })
      if (out.cooked > 0) return pending('建設中の拠点のかまどで肉を焼きました。', partial('FOOD_COOKED', { progress: { cooked: out.cooked }, remaining: left('receive') }))
      if (out.moving) return pending('建設中の拠点のかまどへ肉を焼きに戻っています。', partial('COOK_RETURN', { remaining: left('return') }))
      ctx.log?.(`プレイヤーモード: 建設中の拠点のかまどで調理できません（${out.reason}）`)
      return pending(`建設中の拠点のかまどで調理をやり直します。（${out.reason}）`, failed('COOK_NOTHING', { remaining: left('cook'), detail: out.reason }))
    }
  }
  // While the water by the house gives fish, the next cast comes before the furnace (fishing/fishing-batch.js).
  if (!homeless && !bread && require('./fishing/fishing-batch').fishOn({ state: ctx.shared.playerFishing, feet, raw: rawCount, wanted, cooked: count, at: now(), hurt, hungry: count === 0 && Number(ctx.operations.food?.snapshot?.()?.hunger) <= require('./fishing/fishing-batch').STARVING })) {
    const fished = await tryFishing(ctx, { origin: fishingOrigin, items, wanted, cookedCount: count })
    if (fished) return fished
  }
  // Far from the house the batch is cooked where the Bot stands, not carried home (field-kitchen.js).
  const field = require('./field-kitchen')
  if (!homeless && raw && !bread && field.away(feet, origin) && field.open(ctx.shared, now()) && (hurt || require('./cook-trip').cookNow({ raw: rawCount, here: false, huntReady }))) {
    const batch = field.planBatch(ctx, items, Math.min(8, raw.count, Math.max(1, wanted - count)))
    const out = await field.cookHere(ctx, { raw, amount: batch.amount, fuel: batch.fuel, house: makeHouse() })
    if (!getInventory() || ctx.cancelled()) return pending('食料の所持数を確認します。')
    if (!out) {
      const lack = field.fieldSupply(ctx, batch.lack)
      const got = await ctx.supplies.acquire(lack.name, lack.count)
      return pending(got.reason, got.result)
    }
    if (out.cooked > 0) return pending('調理後の食料数を確認します。', partial('FOOD_COOKED', { progress: { cooked: out.cooked }, remaining: left('receive') }))
    if (out.moving) return pending('今いる場所で焼くためのかまどを用意しています。', partial('COOK_STATION', { remaining: left('cook') }))
    return pending(`今いる場所のかまどで調理をやり直します。（かまど: ${out.reason}）`, failed('COOK_NOTHING', { remaining: left('cook'), detail: out.reason }))
  }
  if (!homeless && (bread || hurt && keptForKitchen && rawCount > 0 || require('./cook-trip').cookNow({ raw: rawCount, here: inHouse, huntReady })) && !spent && !cookBlocked) {
    // The thing the cook needs, from its received blocks now (dragon-home-use.js): never from the house's record.
    const thing = bread ? 'table' : 'furnace'
    const amount = bread ? 0 : Math.min(3, raw.count, wanted - count)
    // Wheat ready for bread chooses the table even when raw meat is carried.
    // Fuel for all the raw meat carried, not for the first stack only: one porkchop asked one log, the next stack the
    // next log, each a walk out and back (live 2026-11-29 04:03-04:23 JST: 「food 1/6 ← log 0/1」, 「food 2/6 ← log 0/2」).
    const lack = bread ? null : require('./cook-fuel').fuelWanted(items, Math.max(amount, Math.min(8, rawCount, wanted - count)), ctx)
    const fuel = bread ? null : require('./cook-fuel').cookFuel(items, amount)
    const queued = lack && !fuel && inHouse ? require('./house/idle-oven').queuedOven(ctx, { amount }) : null
    if (lack && !inspectHere && !queued) { const got = await ctx.supplies.acquire(lack.name, lack.count); return pending(got.reason, got.result) }
    const choice = { prefer: queued?.at, spent: at => !bread && ctx.goal?.spent?.(cookFailure(fuel?.name, at)) === true }
    const station = homeTarget(ctx, thing, choice).at
    if (queued) {
      queued.mark()
      if (!same(queued.at, station)) return pending('燃料を使えるかまどを確認します。')
    }
    if (!await approachHome(ctx, station, { open: true })) {
      if (ctx.cancelled()) return pending('集めた材料を本拠点で調理します。')
      const afterFeet = ctx.getFeet()
      const moved = afterFeet && (cell16(afterFeet) !== homeFailure.state.from || distance(afterFeet, station) < distance(feet, station) - 2)
      if (moved) delete state.homeCookFails
      else {
        const at = now(), last = state.homeCookFails
        const countFails = last && at - last.at < HOME_COOK_WINDOW_MS ? last.count + 1 : 1
        state.homeCookFails = { count: countFails, at }
        if (countFails >= HOME_COOK_FAILS) {
          ctx.shared.dragonHomeCookBlocked = { until: at + HOME_COOK_BLOCK_MS, count: countFails, at, from: homeFailure.state.from }
          delete ctx.shared.dragonFoodTrip; delete ctx.shared.dragonFoodTripSince
          ctx.log?.('プレイヤーモード: 本拠点の調理場所へ続けて入れないため、5分間は生肉を温存せず食事と拠点建築を優先します')
        }
      }
      const noted = moved ? null : ctx.goal?.fail?.(homeFailure, { paceMs: 60000 })
      if (noted?.exhausted) ctx.log?.(`プレイヤーモード: この場所から本拠点の調理場所へ ${noted.count} 回とも着けなかったため、場所が変わるまで調理に戻らず、食料集めを続けます`)
      return pending('集めた材料を本拠点で調理します。', moved ? partial('COOK_RETURN', { remaining: left('return') }) : failed('HOME_NOT_REACHED', { remaining: left('return') }))
    }
    delete state.homeCookFails
    if (ctx.shared?.dragonHomeCookBlocked) delete ctx.shared.dragonHomeCookBlocked
    const use = homeUse(ctx, thing, choice)
    if (!use.ok && use.state === 'spent') return pending('本拠点のかまどで焼けないため、材料か燃料が変わるまで調理を保留します。', blocked('COOK_SPENT', { kind: 'supplies_changed' }, { remaining: left('cook') }))
    if (!use.ok) return pending(use.reason, { ...use.result, remaining: left('cook') })
    // The other furnace stands and this one does not: the next look walks to it.
    if (!same(use.at, station)) return pending('本拠点の使える調理設備へ移ります。', partial('COOK_STATION', { remaining: left('cook') }))
    const house = makeHouse()
    if (bread) {
      ctx.activity?.('本拠点の作業台でパンを作っています。')
      await house.craft('minecraft:bread', Math.min(Math.floor(wheat / 3), wanted - count, 16), station)
      if (!getInventory() || ctx.cancelled()) return pending('食料の所持数を確認します。')
    } else {
      ctx.activity?.(`本拠点のかまどで食料を${amount}個焼いています。`)
      const cooked = await house.smelt(station, raw.name, amount, fuel?.name, fuel?.count, raw.name.replace('minecraft:', 'minecraft:cooked_'), { queuedOnly: !!queued })
      if (!getInventory() || ctx.cancelled()) return pending('食料の所持数を確認します。')
      if (!(cooked > 0) && lack && house.smeltNeed()?.fuel && !ctx.cancelled()) { const got = await ctx.supplies.acquire(lack.name, lack.count); return pending(got.reason, got.result) }
      // A cook that gained nothing says why (live 2026-11-18 23:15-23:19 JST: four minutes at the door with this step's
      // text and no log line).
      if (!(cooked > 0) && !ctx.cancelled()) {
        const why = house.why() ?? '焼いた肉が増えません'
        const at = (ctx.now ?? Date.now)()
        if (!(at - (state.cookSaidAt ?? -Infinity) < 20000)) { state.cookSaidAt = at; ctx.log?.(`プレイヤーモード: 本拠点のかまどで調理できません（${why}。足元 ${Math.floor(feet.x)}, ${Math.floor(feet.y)}, ${Math.floor(feet.z)}）`) }
        const noted = ctx.goal?.fail?.(cookFailure(fuel?.name, station), { paceMs: 20000 })
        if (noted?.exhausted) ctx.log?.(`プレイヤーモード: 同じ材料と燃料の調理が ${noted.count} 回とも焼けなかったため、材料か燃料が変わるまで調理をやめます`)
        return pending(`本拠点のかまどで調理をやり直します。（かまど: ${why}）`, failed('COOK_NOTHING', { remaining: left('cook'), detail: why }))
      }
      if (cooked > 0) return pending('調理後の食料数を確認します。', partial('FOOD_COOKED', { progress: { cooked }, remaining: left('receive') }))
    }
    return pending('調理後の食料数を確認します。', partial('FOOD_COOKING', { remaining: left('receive') }))
  }
  if (here && !homeless) {
    // Filter nearby farm drops through player-drops' reachability and skip memory, and skip any drop whose pickup
    // gained nothing instead of looping at the same spot (live 2026-12-03 19:28-19:32 JST, (15327.5, 79.0, 11501.6)).
    const now = ctx.now ?? Date.now
    const rawDrops = ctx.operations.perception.entities()
      .filter(actor => actor.kind === 'item' && actor.position && distance(actor.position, feet) < 8 && /(?:wheat|wheat_seeds)$/.test(actor.name ?? actor.item?.name ?? ''))
      .sort((a, b) => distance(a.position, feet) - distance(b.position, feet))
    const drops = rawDrops.length && typeof ctx.getBlock === 'function'
      ? withCollectableDrops({ mode: 'player', shared: ctx.shared, state: { position: { x: feet.x, y: feet.y + 1.62, z: feet.z } }, observations: { drops: rawDrops }, getBlock: ctx.getBlock, revision: () => worldRevision(ctx), log: ctx.log, now }).drops
      : rawDrops.filter(drop => {
        const id = dropId(drop), skips = ctx.shared?.playerDropSkips, skip = id && skips?.[id]
        if (!skip) return true
        if (skip.until <= now() || Math.hypot(drop.position.x - skip.x, drop.position.y - skip.y, drop.position.z - skip.z) > 1) { delete skips[id]; return true }
        return false
      })
    if (drops.length) {
      const target = drops[0]
      const picked = await ctx.operations.quarry.pickupNear({ center: target.position, radius: 2, maxMs: 3000 })
      if (ctx.cancelled()) return pending('小麦と種の受け取りを確認します。')
      if (picked?.gained > 0) return pending('小麦と種の受け取りを確認します。')
      const failedIds = [...new Set([...(Array.isArray(picked?.skippedIds) ? picked.skippedIds.map(String) : []), dropId(target)].filter(Boolean))]
      if (failedIds.length) {
        noteFailedDrops({ mode: 'player', shared: ctx.shared, progress: { excludedDropIds: failedIds }, drops: rawDrops, now })
        ctx.log?.(`プレイヤーモード: 小麦・種の回収で受け取りを確認できないため、対象を10分間スキップして次の作業へ進みます（(${Math.floor(target.position.x)}, ${Math.floor(target.position.y)}, ${Math.floor(target.position.z)})）`)
      }
    }
    const farm = await tend(ctx, items, origin, state)
    if (farm) return pending(farm.reason, farm.result)
  }
  // Prefer fishing over hunting whenever a rod or >= 2 string and >= 3 sticks
  // can be assembled (from inventory, chests, or held wood).
  const fished = await tryFishing(ctx, { origin: fishingOrigin, items, wanted, cookedCount: count })
  if (fished) return fished
  const forage = ctx.operations.foraging
  let plan = forage.preview(huntOptions())
  // Sources the hunt could not walk to are walked to once, then left alone (dragon-food-reach.js).
  const reach = foodReach(ctx.shared, { now: ctx.now })
  // When the nearest source is already given up with no trip left, look past it for another live source
  // instead of departing on a search trip that immediately cancels on that neighbour.
  let excludeRuntimeIds = null
  if (plan.ready && reach.given(plan.target?.runtimeId) && !reach.trip(plan.target, feet)) {
    const ids = reach.givenIds()
    const alt = ids.length ? forage.preview(huntOptions(ids)) : null
    if (alt?.ready && !reach.given(alt.target?.runtimeId)) { plan = alt; excludeRuntimeIds = ids }
  }
  const name = target => String(target?.name ?? '').replace(/^minecraft:/, '')
  // A source beyond the hunt's own walk (farther than it plans, or above or below the Bot) is walked up to first, and
  // when a cliff or a hole is still between them, by the road that digs and stacks (dragon-food-reach.js, hunt-approach.js).
  if (plan.ready && !reach.given(plan.target?.runtimeId) && reach.far(plan.target, feet) && typeof ctx.hands?.approach === 'function' && !ctx.cancelled()) {
    ctx.activity?.('食料を確保するため、見つけた食料源に近づいています。')
    const at = plan.target.position, before = ctx.getFeet?.() ?? feet
    const height = Number.isFinite(at?.y) && Number.isFinite(before?.y) ? `・高低${(at.y - before.y).toFixed(1)}` : ''
    ctx.log?.(`プレイヤーモード: 食料源 ${name(plan.target)}#${plan.target.runtimeId} へ歩いて近づきます（${Math.round(plan.distance ?? 0)}m${height}）`)
    // Out of the home by its door first: the hops do not pass its walls (house/leave-home.js).
    let way = null
    try { if (await require('./house/leave-home').leaveHome(ctx)) way = await require('./hunt-approach').approachSource(ctx, at, { stop: APPROACH_STOP_M, climb: here => reach.climb(plan.target, here) }) } catch { /* judged by where the Bot stands now */ }
    if (way?.built && !ctx.cancelled()) ctx.log?.(`プレイヤーモード: 食料源 ${name(plan.target)} と高さが違うため、掘る・積む道で同じ高さへ${way.ok ? '移りました' : `移れませんでした（${way.code ?? '理由不明'}）`}`)
    const gave = reach.approached(plan.target, before, ctx.getFeet?.() ?? before)
    if (gave) ctx.log?.(`プレイヤーモード: 食料源 ${name(plan.target)} へ歩いて近づけません（${String(ctx.hands.why?.() ?? '理由不明').slice(0, 60)}）。5分あけて別の食料源を探します`)
    return pending('食料源へ近づいてから狩ります。', gave ? failed('HUNT_NOT_REACHED', { remaining: left('gather') }) : partial('FOOD_HUNT', { remaining: left('gather') }))
  }
  if (plan.ready && !reach.given(plan.target?.runtimeId)) {
    ctx.activity?.('食料を集め、持ち物に入った数を確認しています。')
    const stop = () => forage.stop('食料集めを中断しました。')
    ctx.signal.addEventListener('abort', stop, { once: true })
    let hunt
    try { hunt = await forage.execute({ ...huntOptions(excludeRuntimeIds), maxSteps: MAX_BATCH, maxHits: MAX_BATCH, timeoutMs: 25000 }) } finally { ctx.signal.removeEventListener('abort', stop) }
    const gave = reach.note(hunt, ctx.getFeet?.())
    // A hunt that got nothing says which source it was and why, each time (it was silent until the source was given up).
    if (!gave && hunt?.target && !(hunt.foodGained > 0) && !(hunt.hits > 0)) {
      const at = hunt.target.position, here = ctx.getFeet?.(), ev = hunt.correctionEvidence, no = hunt.rejectedPreviews?.[0]
      const gap = at && here ? `${Math.hypot(at.x - here.x, at.z - here.z).toFixed(1)}m 高低${(at.y - here.y).toFixed(1)}` : '?'
      const facts = [`距離=${gap}`, here ? `足元=${[here.x, here.y, here.z].map(v => Number(v).toFixed(1)).join(',')}` : null, ev ? `補正=新${ev.fresh ? 1 : 0}・予測床${ev.workingSupported ? 1 : 0}・受信床${ev.serverSupported ? 1 : 0}` : null, no ? `下見=${no.code}:${String(no.errors?.[0] ?? '').slice(0, 50)}` : null, hunt.landing ? `着地=${hunt.landing}` : null, hunt.huntRefusal ? `攻撃不可=${String(hunt.huntRefusal).slice(0, 60)}` : null].filter(Boolean).join(' ')
      ctx.log?.(`プレイヤーモード: 狩りは空振り ${name(hunt.target)}#${hunt.target.runtimeId} 歩数=${hunt.steps ?? 0} ${facts}（${String(hunt.reason ?? '理由不明').slice(0, 40)}）`)
    }
    if (gave) ctx.log?.(gave.chased ? `プレイヤーモード: 食料源 ${name(hunt.target)} は歩いても当てられないため、5分あけて別の食料源を探します（${hunt.reason ?? '理由不明'}）` : `プレイヤーモード: 食料源 ${name(hunt.target)} へ歩いて近づけません（${hunt.reason ?? '理由不明'}）`)
    const reason = hunt?.serverConfirmed === true && hunt.foodGained > 0 ? '狩りで食料を受け取りました。調理できる分を確認します。'
      : hunt?.hits > 0 ? '狩りのあと、食料を回収できたか確認します。'
        : gave ? '別の食料源を探します。' : '食料源までの距離と経路を確認します。'
    return pending(reason, gave ? failed(gave.chased ? 'HUNT_NO_HIT' : 'HUNT_NOT_REACHED', { remaining: left('gather') }) : partial('FOOD_HUNT', { remaining: left('gather') }))
  }
  if (plan.ready) {
    const near = reach.trip(plan.target, feet)
    if (near && !ctx.operations.quarry.travelStatus().busy && !ctx.cancelled()) {
      ctx.log?.(`プレイヤーモード: 食料源 ${name(plan.target)} のそばへ長距離移動で行きます（${Math.round(plan.distance ?? 0)}m）`)
      // A prey's last cell is a search area. Once nearby, end the trip and
      // re-observe, even if no new correction confirms that exact cell.
      const until = () => {
        const here = ctx.getFeet()
        return !!here && !ctx.cancelled() && ctx.operations.quarry.travelStatus()?.phase !== 'night' &&
          Math.hypot(near.x + 0.5 - here.x, near.z + 0.5 - here.z) <= NEAR_M
      }
      await ctx.travelTo({ destination: near }, { aborted: ctx.cancelled, until })
      if (ctx.cancelled()) return pending('食料源の位置を確認します。')
      reach.walked(plan.target?.runtimeId)
      return pending('食料源のそばから狩りをやり直します。')
    }
  }
  if (!plan.ready && plan.code === 'INVENTORY_FULL') {
    if (!road && ctx.minePorts?.storage?.depositHome) {
      const stored = await ctx.minePorts.storage.depositHome({ freeSlots: 2, drain: false })
      if (stored?.status === 'completed') return pending('本拠点のチェストへ荷物を預け、食料を回収する空き枠を確保しました。')
    }
    if (ctx.drop && !ctx.cancelled()) {
      const { discardJunk } = require('./player-discard')
      // The same stacks stay as in the pack room's throw (the active supply's chain and the tunnel's stone pickaxes).
      const kept = () => require('./dragon-pack-room').offered(getInventory(), require('./dragon-pack-stash').activeSupplyKeep(ctx))
      const dropped = await discardJunk({ drop: ctx.drop, walk: ctx.walk, why: () => ctx.hands?.why?.(), cells: ctx.cells, getInventory: kept, getFeet: ctx.getFeet, shared: ctx.shared, say: text => ctx.log?.(`プレイヤーモード: ${text}`), now: ctx.now })
      if (dropped > 0) return pending('食料を回収するため不要品を整理して空き枠を確保しました。')
    }
  }
  if (!plan.ready && plan.code !== 'NO_KNOWN_FOOD_SOURCE') {
    const reason = plan.errors?.[0] ?? '食料探しの安全確認を待ちます。'
    // An enemy nobody fights is not waited for without end (dragon-threat-wait.js): the search goes on somewhere else.
    if (!THREAT.has(plan.code) || threatWait(ctx.shared, 'food', { now: ctx.now, fighting: ctx.runtime.combatOwns?.() === true })) return pending(reason)
    if (!ctx.operations.quarry.travelStatus().busy && !ctx.cancelled()) ctx.log?.(`プレイヤーモード: 近くの敵が ${WAIT_MS / 1000} 秒たっても離れず、戦闘にもならないため、食料を探す場所を変えます`)
  }
  if (!ctx.operations.quarry.travelStatus().busy && !ctx.cancelled()) {
    const index = state.foodSearch ?? 0
    // Return to the plots regularly so they are loaded and can grow.
    // Home visits do not consume a search direction. The six directions on
    // each ring are all visited before expanding to the next ring (up to 480m).
    const destination = road ? require('./stronghold/road-meal').nextSearch(ctx, feet, state.roadFoodSearch ?? 0)
      : index % 3 === 2 ? { x: origin.x + 3, z: origin.z + 9 } : spiralPoint(origin, index - Math.floor(index / 3))
    // The search trip ends as soon as a fresh food source comes into view (dragon-trip.js).
    let found = null
    const until = () => {
      const seen = forage.preview(huntOptions(reach.missedIds()))
      if (seen.ready !== true || reach.missed(seen.target?.runtimeId)) return false
      if (Number.isFinite(seen.distance) && seen.distance > SEARCH_STOP_M) return false
      found = seen
      return true
    }
    ctx.activity?.('食料源を探して移動しています。')
    const ahead = wanted === 32 && !raw && !bread && await require('./stronghold/road-supply').searchAhead(ctx, 'food', until)
    if (!ahead && !ctx.cancelled()) await ctx.travelTo({ destination }, { aborted: ctx.cancelled, until })
    if (found) ctx.log?.(`プレイヤーモード: 食料源 ${name(found.target)}#${found.target?.runtimeId} が見えたため探す移動をやめました（${Math.round(found.distance ?? 0)}m）`)
    if (!ahead && !ctx.cancelled()) {
      if (road) state.roadFoodSearch = ((state.roadFoodSearch ?? 0) + 1) % 6
      else state.foodSearch = index + 1
    }
  }
  return pending('畑の成長を待ちながら、周囲の食料源を探します。')
}

module.exports = { provisionFood, farmSites, PROVISIONS, MEAT, harvest, missedPlant, tend }
