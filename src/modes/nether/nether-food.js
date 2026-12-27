'use strict'

// The food line the nether turns back at, shared by the trip and the kit that sends it.
//
// The kit let the Bot go in with 4 cooked food (its count had not risen for ten minutes), and the nether's hunt turned
// back below 8 at once: in through the gate, out again, about once a minute from 20:17 (live 2026-12-08, the gate at
// 15462,72,11654, 「体力・補給・接敵状況から退路へ戻ります」 eleven times in ten minutes). One number for both.
const NETHER_FOOD_MIN = 8
// …and the line the kit sends it in at, above the turn-back line: with exactly 8 the Bot left for the gate (live
// 2026-12-09 01:49 JST, cooked food 8 of 32) and ate one on the way, so the trip would turn back on its first look.
const NETHER_FOOD_ENTER = NETHER_FOOD_MIN + 4

// Match the food order to the half-stock accepted on a repeat trip.
// Exploration of a new site keeps the full hunting target.
function refillGoal (route, need, fallback = need) {
  const known = route?.pearlGoal ? route.pearlHunt?.goodSite : route?.blazeSpawner
  return route?.roundTrip && route.firstReturned && !route.barterGoal && known
    ? Math.max(NETHER_FOOD_ENTER, Math.ceil(need / 2)) : fallback
}

// Keep the bow the objective when string can actually be gathered here.
// A blind search otherwise walks right past food needed for this same kit.
function foodOnBowSearch (ctx, held, wanted) {
  if (ctx.runtime.raw()?.dimension !== 'overworld' || held('food') >= wanted || held('string') >= 3 ||
      !ctx.operations.foraging?.preview || ctx.shared.mineFetch || ctx.memory?.early?.mine?.branch?.segmentTask) return false
  const raw = held('raw_food')
  const finishing = ctx.shared.activeSupply?.name === 'food' && ctx.shared.activeSupply.target === wanted && raw > 0
  if (finishing) return true
  const prey = ctx.operations.foraging.preview({ stockpile: true })
  if (!(raw >= Math.min(require('../cook-trip').BATCH, wanted - held('food')) || prey?.ready && prey.distance <= 32)) return false
  const gather = require('../dragon-supply-gather')
  if (gather.mobInView(ctx, 'string') || gather.inView(ctx, 'string').length) return false
  const stock = require('../dragon-stored-items').nextStored
  const feet = ctx.getFeet?.()
  return !stock(ctx.shared, 'bow', feet, 1) && !stock(ctx.shared, 'string', feet, 3 - held('string'))
}

module.exports = { NETHER_FOOD_MIN, NETHER_FOOD_ENTER, foodOnBowSearch, refillGoal }
