'use strict'

// The expedition's wait for health (from health 12 or less until 18, dragon-expedition.js).
//
// The wait heals only when something feeds it: a meal eaten now, or hunger of
// 18 or more (natural regeneration). With neither, the food comes first: the
// step that hunts and cooks at home. Before, only an empty pack sent it for
// food. Raw meat kept for the furnace (raw-meat-keep.js: hunger 10 or more
// and health above 12) is food in the pack that no meal may take, so the wait
// stood with it for ever (real Realm 2026-11-19 19:26-19:34 JST: health
// 17.03, hunger 16, raw meat 4 and no cooked food, 95 m west of the house,
// 「安全な場所で食事を取り、体力18以上への回復を待ちます。」 until the stall
// reset at ten minutes, which chose the same wait again).
const { hasFood } = require('./player-food')
const { homeCookBlocked } = require('./raw-meat-keep')
const { count: kitCount } = require('./dragon-supply-kit')
const { threatWait } = require('./dragon-threat-wait')

const { REST } = require('./dragon-rest-pit')
const { meleeHold } = require('./melee-hold')
const { nearestGate, cell } = require('./dragon-nether-portal')
const { isOnFire, inFireHazard, trackHealDamage, runWithHazardEscape, escapeHazard } = require('./dragon-heal-escape')

const PORTAL = /^minecraft:(?:nether_)?portal$/
const inPortal = (getBlock, feet) => typeof getBlock === 'function' && [0, 1].some(dy => PORTAL.test(getBlock(Math.floor(feet.x), Math.floor(feet.y) + dy, Math.floor(feet.z))?.name ?? ''))
async function stepOutOfPortal (ctx, feet) {
  if (typeof ctx.hands?.walk !== 'function') return false
  const { walkableCells } = require('./player-drops')
  const at = { x: Math.floor(feet.x), y: Math.floor(feet.y), z: Math.floor(feet.z) }
  const eye = typeof ctx.where === 'function' ? ctx.where() : { x: feet.x, y: feet.y + 1.62, z: feet.z }
  const near = [...walkableCells(eye, ctx.getBlock).values()]
    .filter(p => !inPortal(ctx.getBlock, { x: p.x + 0.5, y: p.y, z: p.z + 0.5 }) && Math.hypot(p.x - at.x, p.z - at.z) >= 2 && Math.hypot(p.x - at.x, p.z - at.z) <= 6)
    .sort((a, b) => Math.hypot(a.x - at.x, a.z - at.z) - Math.hypot(b.x - at.x, b.z - at.z))
  for (const p of near.slice(0, 4)) if (await ctx.hands.walk({ x: p.x + 0.5, y: p.y, z: p.z + 0.5 })) return true
  return false
}
const REGEN = 18
const FIGHT = '剣の届く敵を先に倒します。'
const WAIT = '安全な場所で食事を取り、体力18以上への回復を待ちます。'

// A long-travel retreat can have no landing on the steep ground by a
// portal. With actual cargo and a nearby clear home entrance, run there
// on the ordinary walking route first. Never dig or chase an archer here.
async function homeCover (ctx, record, shared, runtime, feet) {
  const origin = shared?.playerHouse?.origin
  const delivering = record?.stage === 'nether' || (record?.stage === 'stronghold' && !record.stronghold?.departed)
  if (!delivering || !record.nether?.roundTrip || !shared?.expeditionStarterOnly || !origin ||
      !feet || !ctx.getBlock || !ctx.hands?.walk || ctx.cancelled?.() || shared.inventoryUncertain) return false
  const bag = runtime.inventory?.()
  if (!bag?.known || bag.uncertain || !bag.items?.some(i => i.count > 0 &&
    /^minecraft:(?:ender_pearl|ender_eye|blaze_powder|blaze_rod)$/.test(i.name))) return false
  const { inside } = require('./house/house-exit')
  if (inside(origin, feet)) return false
  const { doorOf, doorStands } = require('./house/house-door')
  const door = doorOf(origin)
  if (!door || Math.hypot(feet.x - door.x - 0.5, feet.y - door.y, feet.z - door.z - 0.5) > 14) return false
  const b = ctx.getBlock(door.x, door.y, door.z)
  if (!b?.known || !/_door$/.test(b.name) || b.extra?.length) return false
  const entrance = doorStands(ctx.getBlock, door).find(p => !inside(origin, p))
  const foes = runtime.hostiles?.()
  if (!entrance || !Array.isArray(foes) || foes.some(m => m.alive !== false && (!m.positionKnown || !m.position ||
    inside(origin, m.position) || Math.hypot(m.position.x - entrance.x, m.position.y - entrance.y, m.position.z - entrance.z) < 3))) return false
  const gap = p => Math.hypot(p.x - entrance.x, p.y - entrance.y, p.z - entrance.z)
  const before = gap(feet)
  const walk = p => !ctx.cancelled?.() && ctx.hands.walk(p, { sprint: true, throughDamage: true })
  return runWithHazardEscape(shared, async () => {
    if (before > 1) await walk(entrance)
    else {
      const { openDoor } = require('./house/house-door')
      const use = ctx.operations?.interactions
      if (!use?.useDoor || ctx.cancelled?.()) return false
      const opened = await openDoor({ origin, getBlock: ctx.getBlock, getFeet: ctx.getFeet, walk,
        useDoor: p => use.useDoor(p), useBlock: opt => ctx.hands.useBlock?.(opt), aborted: () => !!ctx.cancelled?.(), log: ctx.log })
      const inner = opened && !inside(origin, ctx.getFeet()) && doorStands(ctx.getBlock, door).find(p => inside(origin, p))
      if (inner) await walk(inner)
    }
    const after = ctx.getFeet()
    return !!after && (inside(origin, after) || gap(after) < before - 0.5)
  })
}

// Nothing in the pack feeds the wait: no food, or food no meal may take while the hunger does not regenerate.
// `meal`: the eat preview. An unreceived hunger does not regenerate.
function unfed ({ meal, inventory, hunger }) {
  if (meal?.ready === true) return false
  if (!hasFood(inventory)) return true
  return meal?.code === 'FOOD_KEPT' && !(Number.isFinite(hunger) && hunger >= REGEN)
}

// One step of the wait. nether / recover: the expedition's own steps for the way back to the food.
// rest: the wait's covered pit (dragon-rest-pit.js), or null.
async function heal ({ ctx, record, dim, shared, runtime, threatened, supplies, nether, recover, rest = null, now = Date.now }) {
  const hunger = () => ctx.operations.food.snapshot?.()?.hunger
  const feet = ctx.getFeet?.()
  const raw = runtime.raw?.()
  const host = runtime.host?.()
  const inFire = inFireHazard(ctx.getBlock, feet)
  const onFire = isOnFire(raw, shared, host)
  const losingHealth = trackHealDamage(shared, raw?.health, now())
  const hazardNow = inFire || onFire || losingHealth
  // Under its lid the wait and its meals go on whatever stands above; with nothing left to feed it,
  // or if burning / taking ongoing damage inside, leave the pit.
  if (rest?.inside()) {
    if (hazardNow) return rest.leave('hurt')
    const meal = ctx.operations.food.preview()
    if (meal.ready) await ctx.operations.food.eat()
    else if (!(Number.isFinite(hunger()) && hunger() >= REGEN) && unfed({ meal, inventory: runtime.inventory(), hunger: hunger() })) return rest.leave('unfed')
    return { phase: 'recovering', reason: REST }
  }
  // Standing in fire / soul_fire / magma / campfire: step out to a safe non-lava cell immediately
  // instead of waiting or eating in the fire (live 2026-12-07 03:10 JST).
  if (inFire) {
    const escaped = await escapeHazard({ ctx, shared, feet, inFire, onFire, losingHealth })
    if (escaped) return escaped
  }
  // In the overworld the wait is not taken inside a portal: there the server answered no inventory opening, so every
  // meal's swap timed out 「持ち替え結果を確認できませんでした」 and the Bot stood in the gate at health 10 for over half an
  // hour, again after a rejoin (live 2026-12-08 11:40-12:24 JST, (15462, 72, 11654)). It steps out first.
  if (dim === 'overworld' && feet && inPortal(ctx.getBlock, feet)) {
    const out = await stepOutOfPortal(ctx, feet)
    return { phase: 'recovering', reason: out ? 'ゲートの外へ出てから食事を取ります。' : 'ゲートの外の立ち位置を探しています。' }
  }
  // In the Nether, do not stand and wait for health when a return gate is available:
  // cross back to the Overworld to recover safely, even while holding food.
  if (dim === 'nether' && record?.nether) {
    // By the blazes' spawner: under the lid of the pit next to it, not 650 m back to the gate (nether/blaze-post.js).
    // A pit that stands is walked into at once; one still to be dug is asked for after the tunnel's refuge below.
    const blazePost = require('./nether/blaze-post')
    const posted = await blazePost.heal(ctx, record.nether, feet, { now: now(), dig: false })
    if (posted) return posted
    // A pearl just dropped beside the Bot first (nether/pearl-grab.js): the walk to the tunnel left one behind.
    if (record.nether.pearlGoal && !inFire) {
      const grabbed = await require('./nether/pearl-grab').grab(ctx, feet, { health: raw?.health, hitAt: Number(shared?.travelLastDamageAt ?? 0), hostiles: runtime.hostiles?.(), now: now() })
      if (grabbed) return grabbed
    }
    // Under the lid dug for a ghast on the forest's floor: the wait goes on there (nether/ghast-pit.js).
    const ghastPit = require('./nether/ghast-pit')
    const lidded = await ghastPit.heal(ctx, record.nether, { now: now() })
    if (lidded) return lidded
    // By the pearl hunt's hole: at its end with the mouth shut, not a walk across the open to the tunnel (nether/hole-heal.js).
    const holed = await require('./nether/hole-heal').heal(ctx, record.nether, feet, { now: now(), hostiles: runtime.hostiles?.(), hit: now() - Number(shared?.travelLastDamageAt ?? 0) < 10000, hunger: hunger() })
    if (holed) return holed
    // Fed, unseen and inside its own tunnel: the wait is taken there, not behind 650 m of walk (nether/tunnel-rest.js).
    if (require('./nether/tunnel-rest').tunnelRest({ ctx, nether: record.nether, feet, hazardNow, threatened: threatened(), hit: now() - Number(shared?.travelLastDamageAt ?? 0) < 10000, hunger: hunger() })) {
      if (ctx.operations.food.preview().ready) await ctx.operations.food.eat()
      return { phase: 'recovering', reason: '自分で掘った地下通路の中で食事を取り、体力の回復を待ちます。' }
    }
    // Beside its own tunnel, or in it with an enemy about: into the tunnel, not through the gate (nether/tunnel-refuge.js).
    // Burning or shot at is no reason against it (a ghast's fire: the rock over the tunnel is what ends it); only a
    // Bot that could not step out of the fire it stands in is left to the steps below.
    const refuge = await require('./nether/tunnel-refuge').takeRefuge({ ctx, nether: record.nether, feet, shared, hostiles: runtime.hostiles?.(), hazardNow: inFire, hit: now() - Number(shared?.travelLastDamageAt ?? 0) < 10000, hunger: hunger(), now: now() })
    if (refuge) return refuge
    // No tunnel of its own at hand and no blaze about: the pit is dug now (three blocks, a few seconds), not 650 m walked.
    const dugIn = await blazePost.heal(ctx, record.nether, feet, { now: now(), blazes: (runtime.hostiles?.() ?? []).filter(actor => actor?.entityType === 'minecraft:blaze') })
    if (dugIn) return dugIn
    const fromGhast = await ghastPit.heal(ctx, record.nether, { now: now(), dig: true })
    if (fromGhast) return fromGhast
    if (!record.nether.gate && typeof ctx.getBlock === 'function' && feet) {
      const foundGate = nearestGate(ctx.getBlock, cell(feet), 10)
      if (foundGate) record.nether.gate = foundGate
    }
    const arrival = record.nether.arrival
    const gateCooling = Boolean(arrival && !arrival.cleared && Number.isFinite(arrival.leftAt) && now() - arrival.leftAt < 16000)
    if (record.nether.gate && !gateCooling) {
      // A refuge may cancel a health retreat. Keep a prior cargo or
      // objective return intact across the same heal.
      if (!record.nether.returning) {
        record.nether.returning = 'supplies'
        record.nether.returningFor = 'health'
      }
      // The fight gives way to the walk back for a few seconds (combat-coordinator.js `yieldToGate`), within reach of
      // the gate only: far from it the walk ends nowhere and the enemy beside the Bot is the fight's.
      if (require('./dragon-nether-route').gateYields(feet, record.nether.gate)) require('./nether/fight-yield').give(shared, 5000, now())
      return runWithHazardEscape(shared, () => nether(ctx))
    }
  }
  // Badly hurt in the open with nothing near: the wait is taken under a lid, before a retreat leads it on.
  if (dim === 'overworld' && rest && !hazardNow) {
    const dug = await rest.enter({ fed: ctx.operations.food.preview().ready === true || Number.isFinite(hunger()) && hunger() >= REGEN })
    if (dug) return dug
  }
  // An enemy that stands near without hitting for twenty seconds no longer holds the meal and the hunt
  // (live 2026-11-19 01:21-01:34 JST: thirteen minutes at health 7 with no food, then a creeper).
  // Armed, with an enemy within the sword's few steps: the fight finishes it, the retreat does not take the input
  // (melee-hold.js). A creeper is still backed away from.
  if (threatened() && meleeHold({ inventory: runtime.inventory(), hostiles: runtime.hostiles?.(), feet, shared, now: now() })) return { phase: 'recovering', reason: FIGHT }
  const hit = now() - Number(shared.travelLastDamageAt ?? 0) < 10000
  if (threatened() && threatWait(shared, 'recover', { fighting: hit || hazardNow, slot: 'dragonRecoverWait' })) {
    if (dim === 'overworld' && (hit || losingHealth) && await homeCover(ctx, record, shared, runtime, feet)) {
      return { phase: 'recovering', reason: '戦利品を持って本拠点の入口へ退避しています。' }
    }
    const moved = await runWithHazardEscape(shared, () => runtime.travel().retreatFromHostiles(ctx.signal))
    if (moved === false && !ctx.cancelled?.()) {
      const escaped = await escapeHazard({ ctx, shared, feet, inFire, onFire, losingHealth })
      return escaped ?? { phase: 'recovering', reason: '退避経路が見つからないため、足元と周囲の敵を確認し直します。' }
    }
    return { phase: 'recovering', reason: '被弾したため、攻撃を中断して退避します。' }
  }
  // Burning or still losing health while waiting: move to a safe non-lava cell instead of standing still.
  if (onFire || losingHealth) {
    const escaped = await escapeHazard({ ctx, shared, feet, inFire, onFire, losingHealth })
    if (escaped) return escaped
  }
  const food = ctx.operations.food
  const meal = food.preview()
  if (meal.ready) await food.eat()
  else if (unfed({ meal, inventory: runtime.inventory(), hunger: food.snapshot?.()?.hunger })) {
    // Immediately after consuming the last serving the bag is empty,
    // but the server can still regenerate health without more food.
    if (shared.expeditionStarterOnly && dim === 'overworld' && record.stage === 'early' && !record.recovery &&
      !shared.playerHouse?.origin && !hazardNow && !threatened() && Number.isFinite(hunger()) && hunger() >= REGEN) {
      return { phase: 'recovering', reason: WAIT }
    }
    // Before the first shelter a food search may lead hundreds of
    // metres away. Keep the ordinary food controller's threat, inventory
    // and terrain checks for emergency meals, including at send time.
    if (dim === 'overworld' && !record.recovery && record.stage === 'early' && !shared.playerHouse?.origin &&
        meal.code === 'FOOD_NOT_IN_INVENTORY' && !hazardNow && !hit && !threatened()) {
      const level = hunger(), bag = runtime.inventory()
      if (raw?.health <= 10 && level < REGEN && bag?.known && !bag.uncertain &&
        !bag.items?.some(i => i.name === 'minecraft:rotten_flesh' && i.count > 0) &&
        await require('./supply-drops').pickUpSupply(ctx, 'rotten_flesh', 10)) {
        return { phase: 'recovering', reason: '近くで非常用の食料を回収しました。食べられる状況か確認します。' }
      }
      if (bag?.known && !bag.uncertain && Number.isFinite(level) && bag.items?.some(i => i.name === 'minecraft:rotten_flesh' && i.count > 0)) {
        if (level >= REGEN) return { phase: 'recovering', reason: WAIT }
        const options = { allowEmergencyRotten: true }
        const emergency = food.preview(options)
        if (emergency.ready && emergency.name === 'minecraft:rotten_flesh') {
          await food.eat(options)
          return { phase: 'recovering', reason: WAIT }
        }
      }
    }
    if (dim === 'nether' && record.nether.gate) {
      record.nether.returning ||= 'supplies'
      delete record.nether.returningFor
      return nether(ctx)
    }
    if (record.recovery && (!record.recovery.gather || record.recovery.gather.name === 'food')) return recover(ctx, record)
    // Without a house yet (a fresh start) the hunt is still the way to food: waiting for health at hunger 16 with no food
    // can never end, as health does not come back under hunger 18 (live 2026-11-29 19:55-20:00 JST, health 4).
    if (dim === 'overworld') return supplies.acquire('food', 1)
  }
  return { phase: 'recovering', reason: WAIT }
}

// Hunger this low with nothing to eat: the food comes before the work, while the health is still whole.
// Before, only health of 12 or less sent the expedition for food, so a Bot with an empty pack worked on
// until it starved down to that (real Realm 2026-11-24 08:16 JST: hunger 6, no food, no armour, health
// 19.5, 「採掘場の資材を準備しています」; hunger had been under 18 - no regeneration - since 07:47).
// Once a food trip begins, keep gathering cooked provisions up to FOOD_TRIP (real Realm 2026-11-25
// 10:14-10:31 JST: acquiring only 1 food let the Bot eat 1 raw/cooked meat, jump hunger 6 -> 8/10 with
// 0 food left, climb 54 blocks back down to the Y=16 branch mine, dig 3 steps, and repeat every 5 min).
// Keep hunger at or above REGEN (18) so natural health regeneration stays active
// (user spec 2026-11-28). When hunger drops below 18 (<= 17), eat held food
// immediately or start a food trip up to FOOD_TRIP cooked provisions.
const HUNGRY = REGEN - 1
const FOOD_TRIP = 6
// A trip that runs on with hunger already back at REGEN ends after FOOD_TRIP_MS: live 2026-12-11 19:2x-19:41 JST the
// Bot at hunger 20 carried raw salmon 3, raw cod 3, apples 2 and a carrot, and still walked for logs to cook toward 6
// (「food 0/6 ← log 0/4」), with the End kit waiting. Raw meat and snacks carried count toward FOOD_TRIP there.
const FOOD_TRIP_MS = 10 * 60000
const RAW_FOOD = /^minecraft:(?:beef|porkchop|mutton|chicken|rabbit|cod|salmon)$/
const MEAL_REST_MS = 3 * 60000, MEAL_URGENT = 12
function eatsCarried (items) {
  const snacks = new Set(require('./food-stock').SNACKS.map(name => `minecraft:${name}`))
  return items.reduce((sum, item) => sum + (RAW_FOOD.test(item?.name ?? '') || snacks.has(item?.name) ? Math.max(0, item.count ?? 0) : 0), 0)
}
function endTrip (shared) {
  delete shared.dragonFoodTrip
  delete shared.dragonFoodTripSince
}
// What that asks for now: 'eat' (a meal can be taken), 'food' (the way to food), or null (not hungry, or not here).
function hungry ({ ctx, record, dim, shared, runtime, threatened }) {
  const food = ctx.operations.food, hunger = food?.snapshot?.()?.hunger
  const recoveryCheckingChest = !!record.recovery && (!record.recovery.gather || record.recovery.gather.name === 'food')
  // Every stage on the overworld: at the nether stage the Bot mined gold at Y-15 for its boots with no food left, ate the
  // raw meat down at hunger 6 and fought seven enemies at health 6 with nothing to eat (live 2026-12-09 07:08-07:20 JST);
  // the food line was only the early stage's.
  if (dim !== 'overworld' || recoveryCheckingChest || !shared?.playerHouse?.origin) {
    if (shared) endTrip(shared)
    return null
  }
  if (!Number.isFinite(hunger) || threatened()) return null
  // Reaching regeneration on the outward march ends the emergency meal.
  // A kitchen stock-up here can send the traveller kilometres back home.
  if (shared.dragonSurfaceTrip && record.stage === 'stronghold' && hunger >= REGEN) {
    endTrip(shared)
    return null
  }
  const inventory = runtime.inventory()
  const cooked = inventory?.known === true && !inventory.uncertain && Array.isArray(inventory.items)
    ? kitCount('food', inventory.items)
    : null
  if (shared.dragonFoodTrip && cooked !== null && cooked >= FOOD_TRIP) endTrip(shared)
  const meal = food.preview()
  // A meal that keeps failing (its swap to the hand unanswered) is not tried again every tick while hunger is not low:
  // the expedition did nothing else for six minutes at hunger 17 (live 2026-11-29 17:39-17:45 JST, 「持ち替え結果を確認できませんでした」).
  const failedMeals = shared.dragonMealFailures, now = (ctx.now ?? Date.now)()
  const cookBlocked = homeCookBlocked(shared, now)
  if (cookBlocked) endTrip(shared)
  const mealResting = failedMeals && failedMeals.count >= 2 && now - failedMeals.at < MEAL_REST_MS && hunger > MEAL_URGENT
  if (hunger <= HUNGRY) {
    if (meal?.ready === true) return mealResting ? null : 'eat'
    if (unfed({ meal, inventory, hunger })) {
      if (!cookBlocked) {
        if (shared.dragonFoodTrip !== true || !Number.isFinite(shared.dragonFoodTripSince)) shared.dragonFoodTripSince = now
        shared.dragonFoodTrip = true
      }
      return 'food'
    }
    return null
  }
  if (!shared.dragonFoodTrip || cooked === null) return null
  if (!Number.isFinite(shared.dragonFoodTripSince)) shared.dragonFoodTripSince = now
  if (cooked + eatsCarried(inventory.items) >= FOOD_TRIP || now - shared.dragonFoodTripSince >= FOOD_TRIP_MS) {
    endTrip(shared)
    return null
  }
  if (cooked < FOOD_TRIP) return 'food'
  return null
}
async function feed (want, { ctx, supplies }) {
  if (want === 'food') return supplies.acquire('food', FOOD_TRIP)
  const shared = ctx.shared ?? {}, now = (ctx.now ?? Date.now)()
  try { await ctx.operations.food.eat() } catch (error) {
    const last = shared.dragonMealFailures
    shared.dragonMealFailures = { count: last && now - last.at < MEAL_REST_MS ? last.count + 1 : 1, at: now }
    throw error
  }
  delete shared.dragonMealFailures
  return { phase: 'recovering', reason: '満腹度が少ないため、先に食事を取ります。' }
}

module.exports = { FIGHT, heal, hungry, feed, unfed, REGEN, HUNGRY, FOOD_TRIP, FOOD_TRIP_MS, WAIT }
