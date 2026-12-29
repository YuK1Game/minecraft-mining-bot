'use strict'

const { fieldTarget } = require('./stronghold-seed')

const { away } = require('../field-kitchen')
const { onSurfaceTrip } = require('./trip-room')
const { fieldRefit } = require('./road-supply')

// A surface meal or a top-up during a post-departure search. Initial
// provisioning and mine orders still use the house.
function onRoad (ctx, wanted) {
  const feet = ctx.getFeet?.()
  return wanted > 0 && (wanted <= 6 || wanted <= 32 && fieldRefit(ctx) || require('./provisions').campOrder(ctx, wanted)) && ctx.shared?.dragonSurfaceTrip === true &&
    ctx.runtime.raw()?.dimension === 'overworld' && onSurfaceTrip(ctx.memory, feet) &&
    away(feet, ctx.shared.playerHouse?.origin)
}

// A search starts where the meal is needed. Probe along the current
// route first, then fan out. No result is inferred from travel itself.
function nextSearch (ctx, feet, index) {
  const memory = ctx.memory, s = memory.stronghold
  const goal = s.refitting && !fieldRefit(ctx) ? s.ironOven ?? memory.early?.mine?.branch?.plan?.shaft?.approach : s.surface ?? fieldTarget(s)
  const heading = Number.isFinite(goal?.x) && Number.isFinite(goal?.z)
    ? Math.atan2(goal.z - feet.z, goal.x - feet.x) : 0
  const angles = [0, 60, -60, 105, -105, 180]
  const angle = heading + angles[index % angles.length] * Math.PI / 180
  return { x: Math.round(feet.x + Math.cos(angle) * 48), z: Math.round(feet.z + Math.sin(angle) * 48) }
}

module.exports = { onRoad, nextSearch }
