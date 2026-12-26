'use strict'

const { committed } = require('./kit-commit')
const { NETHER_FOOD_ENTER } = require('./nether-food')
const { nextStored } = require('../dragon-stored-items')

// The ordinary kit does not go hunting for arrow parts. After seeing
// a blaze spawner, use the feathers and flint already beside the house
// even if a previous trip left a single arrow in the bag.
function ammoOrder (ctx, held) {
  const n = ctx.memory?.nether, origin = ctx.shared?.playerHouse?.origin
  if (ctx.memory?.stage !== 'nether' || !n?.roundTrip || !n.blazeSpawner || !n.homeGate || n.returning ||
      !origin || ctx.runtime.raw()?.dimension !== 'overworld' || !held('bow') ||
      held('food') < NETHER_FOOD_ENTER || held('arrow') >= 16 || ctx.shared.inventoryUncertain ||
      ctx.shared.mineFetch || committed(ctx.shared, (ctx.now ?? Date.now)())) return null
  const feet = ctx.getFeet?.()
  if (!feet || Math.hypot(feet.x - origin.x - 8, feet.z - origin.z - 8) > 48 || Math.abs(feet.y - origin.y) > 12) return null
  const atHome = name => {
    const row = nextStored(ctx.shared, name, feet, 1, { maxHomeDistance: 48, now: (ctx.now ?? Date.now)() })
    return row?.home ? row.count : 0
  }
  const arrows = held('arrow'), stored = atHome('arrow')
  if (stored) return ['arrow', Math.min(16, arrows + stored)]
  const batches = Math.min(Math.ceil((16 - arrows) / 4), held('feather') + atHome('feather'))
  if (batches <= 0) return null
  const flint = held('flint') + atHome('flint')
  if (flint) return ['arrow', Math.min(16, arrows + 4 * Math.min(flint, batches))]
  if (held('gravel') || atHome('gravel') || require('../dragon-supply-gather').inView(ctx, 'flint').length) return ['flint', batches]
  return null
}

module.exports = { ammoOrder }
