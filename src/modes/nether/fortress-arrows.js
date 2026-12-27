'use strict'

const { committed } = require('./kit-commit')
const { NETHER_FOOD_ENTER } = require('./nether-food')
const { nextStored } = require('../dragon-stored-items')
const { hostileWithin } = require('../work-danger')

// The ordinary kit does not go hunting for arrow parts. After seeing
// a blaze spawner, use the feathers and flint already beside the house
// even if a previous trip left a single arrow in the bag.
function localStock (ctx, held) {
  const n = ctx.memory?.nether, origin = ctx.shared?.playerHouse?.origin
  if (ctx.memory?.stage !== 'nether' || !n?.roundTrip || !n.blazeSpawner || !n.homeGate || n.returning ||
      !origin || ctx.runtime.raw()?.dimension !== 'overworld' || held('arrow') >= 16 || ctx.shared.inventoryUncertain ||
      ctx.shared.mineFetch || committed(ctx.shared, (ctx.now ?? Date.now)())) return null
  const feet = ctx.getFeet?.()
  if (!feet || Math.hypot(feet.x - origin.x - 8, feet.z - origin.z - 8) > 48 || Math.abs(feet.y - origin.y) > 12) return null
  return name => {
    const row = nextStored(ctx.shared, name, feet, 1, { maxHomeDistance: 48, now: (ctx.now ?? Date.now)() })
    return row?.home ? row.count : 0
  }
}

// After making the igniter, keep a nearby gravel source long enough
// for the arrows. Do not travel for it or take the last food for it.
function gravelForArrows (ctx, held) {
  if (!held('flint_and_steel') || held('food') < 3 || held('flint') >= 4 ||
      !(ctx.runtime.raw()?.health >= 18) || ctx.runtime.combatOwns?.()) return 0
  const atHome = localStock(ctx, held)
  if (!atHome || !(held('bow') || atHome('bow')) || hostileWithin(ctx, 12)) return 0
  const arrows = held('arrow') + atHome('arrow')
  const wanted = Math.min(Math.ceil((16 - arrows) / 4), held('feather') + atHome('feather')) - held('flint') - atHome('flint')
  if (wanted <= 0 || !held('gravel') && !require('../dragon-supply-gather').inView(ctx, 'flint').some(p => p.distance <= 36)) return 0
  return wanted
}

function ammoOrder (ctx, held) {
  if (!held('bow') || held('food') < NETHER_FOOD_ENTER) return null
  const atHome = localStock(ctx, held)
  if (!atHome) return null
  const arrows = held('arrow'), stored = atHome('arrow')
  if (stored) return ['arrow', Math.min(16, arrows + stored)]
  const batches = Math.min(Math.ceil((16 - arrows) / 4), held('feather') + atHome('feather'))
  if (batches <= 0) return null
  const flint = held('flint') + atHome('flint')
  if (flint) return ['arrow', Math.min(16, arrows + 4 * Math.min(flint, batches))]
  if (held('gravel') || atHome('gravel') || require('../dragon-supply-gather').inView(ctx, 'flint').length) return ['flint', batches]
  return null
}

// A hunt for food can take the player back past a previously worked
// gravel bank. One daylight stop, only on received ground near home.
async function visitGravel (ctx, held) {
  if (!held('bow') || !held('flint_and_steel') || held('food') < 6 || held('arrow') >= 8 ||
      held('gravel') || held('flint') || !ctx.hands?.approach || ctx.cancelled?.() ||
      !(ctx.runtime.raw()?.health >= 18) || ctx.runtime.combatOwns?.()) return null
  const atHome = localStock(ctx, held)
  if (!atHome || !(held('feather') + atHome('feather')) || atHome('arrow') || atHome('flint') || atHome('gravel') || hostileWithin(ctx, 12)) return null
  const clock = require('../../runtime/world-clock').overworldClock(ctx.shared, 'overworld')
  if (!clock || clock.time % 24000 >= 9200) return null
  const now = (ctx.now ?? Date.now)(), shared = ctx.shared
  let search = shared.fortressGravel
  const gather = require('../dragon-supply-gather')
  if (!search || now < search.at || now - search.at >= 15 * 60000) {
    const feet = ctx.getFeet()
    const origin = shared.playerHouse.origin
    if (Math.hypot(feet.x - origin.x - 8, feet.z - origin.z - 8) > 24) return null
    const target = await gather.receivedSourceDestination(ctx, 'flint', feet, { radius: 32, nearby: true })
    if (ctx.cancelled()) return null
    search = shared.fortressGravel = { at: now, target, misses: 0 }
  }
  if (!search.target || now - search.at >= 120000 || search.misses >= 3) return null
  const p = search.target, feet = ctx.getFeet()
  const b = ctx.getBlock(p.x, p.y, p.z)
  if (!b?.known || b.name !== 'minecraft:gravel' || gather.unavailable(ctx)(b, p)) return null
  const reason = '要塞で弓を使うため、拠点近くで確認した砂利から火打石を集めます。'
  ctx.activity?.(reason)
  const distance = q => q ? Math.hypot(p.x + 0.5 - q.x, p.y - q.y, p.z + 0.5 - q.z) : Infinity
  if (distance(feet) > 6) {
    if (await require('../house/leave-home').leaveHome(ctx) && !ctx.cancelled()) {
      await ctx.hands.approach({ x: p.x + 0.5, y: p.y + 1, z: p.z + 0.5 }, 4, { avoid: require('../house/house-outdoors').indoors(ctx) })
    }
    if (!ctx.cancelled() && distance(ctx.getFeet()) >= distance(feet) - 0.5) search.misses++
  } else {
    const soil = held('dirt')
    await gather.collect(ctx, 'flint', { localOnly: true })
    if (!ctx.cancelled() && !held('gravel') && !held('flint') && held('dirt') <= soil) search.misses++
  }
  return { done: false, reason }
}

module.exports = { ammoOrder, gravelForArrows, visitGravel }
