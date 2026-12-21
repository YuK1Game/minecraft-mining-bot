'use strict'

// Raw meat on the way to the furnace is not eaten as a snack.
//
// Hunger below 18 starts a meal (user 2026-11-14). The expedition hunts to cook
// 32 pieces at the home furnace, and its hunger sits at 14-17 while it walks
// and fights: every piece of raw meat was eaten within a minute of the hunt,
// before any reached the furnace (live 2026-11-19 03:35-03:55 JST: chicken 1
// and beef 5 gained, all eaten raw by 「待機中の食事」 at hunger 15-17, zero
// cooks in twenty minutes, cooked food 0 throughout). Raw beef restores 3,
// cooked 8.
//
// While the player plays with a house (its furnace), raw meat is kept when
// the Bot is neither hungry (hunger HUNGER or more: it can still sprint and
// is far from starving) nor hurt (health HEALTH or more: the expedition's own
// recovery starts at 12). Other food is eaten as before; below either bound
// the raw meat is eaten as before.
const RAW = /^minecraft:(?:beef|porkchop|mutton|chicken|rabbit|cod|salmon)$/
const HUNGER = 10, HEALTH = 12

//
// Only while the expedition owns the work: its food step is the one that carries the meat to the furnace. While the
// ordinary work runs (the house is being built or repaired) nothing cooks, and kept meat only kept the Bot hungry
// (live 2026-11-19 15:40-15:55 JST: raw meat 6, cooked 0, hunger 12 and health 15 in a tunnel, no regeneration).
//
// With the furnaces of a base still being built near by (early-kitchen.js), the meat is kept for them too, and also
// when the Bot is hurt: eaten raw one piece at a time at health 11 it never brought the hunger to where health comes
// back, and nothing was ever cooked (live 2026-11-30 06:39-07:09 JST). Starving (hunger under HUNGER) still eats it.
const homeCookBlocked = (shared, now = Date.now()) => Number.isFinite(shared?.dragonHomeCookBlocked?.until) && now < shared.dragonHomeCookBlocked.until

// Badly hurt, the meat is eaten whatever waits to cook it: live 2026-12-11 19:14-19:16 JST the Bot stood at 5.18 with
// hunger 16 and one raw mutton, and walked out for a log to cook it while its health did not come back; at 19:22 the
// same at 8.18 with a raw salmon. Above it the kitchen's keep stands (early-kitchen.js, live 2026-11-30 at 11).
const HURT = 9
const keeping = (shared, { hunger, health }, now = Date.now()) => {
  if (Number.isFinite(health) && health <= HURT) return false
  if (!(shared?.playerWanted === true && shared.botMode === 'player' && shared.dragonOwnsWork?.() === true && Number.isFinite(hunger) && hunger >= HUNGER)) return false
  if (homeCookBlocked(shared, now)) return false
  // The stronghold march has no trip back to the house furnace. Use the
  // normal food selector, preserving its safety rules.
  if (shared.dragonSurfaceTrip === true && shared.dragonGoal?.key === 'stronghold' && hunger < 18) return false
  if (require('./early-kitchen').kitchenKeeps(shared)) return true
  return !!shared.playerHouse?.origin && Number.isFinite(health) && health > HEALTH
}

// The items a snack may take: all of them, or all but the raw meat.
function snackItems (shared, vitals, items = []) {
  return keeping(shared, vitals) ? items.filter(item => !RAW.test(item?.name ?? '')) : items
}

// Hunting an animal yields raw meat; when raw meat is kept for the furnace,
// hunting as a between-leg hunger snack cannot feed the player (live 2026-11-25
// 10:47-11:07 JST: prepGather chased animals for 20 min at hunger 11-12 while
// walking home to cook 13 raw meat).
const huntForSnack = (shared, vitals) => !keeping(shared, vitals)

// The eat operation asks this rule for every food it might choose (actions/food.js setKeep), so no meal path eats
// the kept meat. A runtime built without the food module (a partial test harness) has nothing to wire.
//
// Nothing in the bag that burns (cook-fuel.js `cookFuel`) and hunger under NO_FUEL_HUNGER: the meat is eaten. Live
// 2026-12-10 22:00-22:04 JST the Bot held raw cod 4 and salmon 1 at hunger 11 and health 15.9 with no log, coal or
// charcoal (the mine's coal behind a refused way in, no tree near): the food step fished and walked 128 m for logs
// while the fish it carried were kept, and with hunger under 18 health did not come back.
const NO_FUEL_HUNGER = 16
function fuelLess (items, vitals) {
  if (!Array.isArray(items) || !(Number(vitals?.hunger) < NO_FUEL_HUNGER)) return false
  // Fuel for all the raw meat carried: one plank does not cook five fish (live 22:14 JST, oak_planks 1).
  const raw = items.reduce((sum, item) => sum + (RAW.test(item?.name ?? '') ? item.count ?? 0 : 0), 0)
  return require('./cook-fuel').cookFuel(items, Math.max(1, Math.min(8, raw))) === null
}

// `items`: the bag's items now, when the runtime can tell them (null: not known, the rule keeps as before).
function wire (food, shared, items = () => null) {
  let module = null
  try { module = food() } catch { return false }
  if (typeof module?.setKeep !== 'function') return false
  module.setKeep((item, vitals) => {
    if (!RAW.test(item?.name ?? '') || !keeping(shared(), vitals)) return false
    let bag = null
    try { bag = items() } catch { bag = null }
    return !fuelLess(bag, vitals)
  })
  return true
}

module.exports = { wire, snackItems, keeping, huntForSnack, homeCookBlocked, fuelLess, RAW, HUNGER, HEALTH, HURT, NO_FUEL_HUNGER }
