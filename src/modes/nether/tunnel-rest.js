'use strict'

// The wait for health in the nether is taken inside the Bot's own tunnel when it can be.
//
// dragon-heal.js sent the Bot back through the gate at health 12 or less, even with food in the bag: from the fortress
// that is some 650 m of tunnel each way for every fight that went badly, and the rods take a dozen fights. A cell the
// Bot dug itself under a roof is out of a ghast's and a blaze's sight, so with food to eat, no enemy near, no hit in
// the last seconds and no fire, the meal and the wait are taken there. Anything else is the walk to the gate as before.
const { isSupportedFood } = require('../../actions/food')
const { NETHER_FOOD_MIN } = require('./nether-food')
const { inTunnel } = require('./fortress-tunnel')

const REGEN = 18
const foodCount = ctx => { try { return (ctx.runtime.inventory()?.items ?? []).reduce((sum, i) => sum + (isSupportedFood(i.name, ctx.runtime.raw()) ? i.count : 0), 0) } catch { return 0 } }

// True when this step's wait is taken here (the caller eats and waits); `nether.returning` set for health is let go.
function tunnelRest ({ ctx, nether, feet, hazardNow = false, threatened = false, hit = false, hunger = null }) {
  if (!nether || !feet || hazardNow || threatened || hit) return false
  const at = { x: Math.floor(feet.x), y: Math.floor(feet.y), z: Math.floor(feet.z) }
  if (!inTunnel(nether, at, ctx.getBlock)) return false
  const fed = ctx.operations?.food?.preview?.()?.ready === true || Number.isFinite(hunger) && hunger >= REGEN
  // Too little food is its own reason to go home (nether-food.js).
  if (!fed || foodCount(ctx) < NETHER_FOOD_MIN) return false
  if (nether.returning === 'supplies') nether.returning = null
  return true
}

module.exports = { tunnelRest }
