'use strict'

const { overworldClock } = require('../../runtime/world-clock')
const { occupied } = require('../mining/mine-carry')
const { hostileWithin } = require('../work-danger')
const { mobRest } = require('../supply-mob-rest')

// Surface searches for arrows should still be within a day's walk
// of the bed. This anchor is not used once the expedition departs.
function searchHome (ctx) {
  const home = ctx.shared?.playerHouse?.origin
  if (!ctx.shared?.expeditionStarterOnly || ctx.memory?.stage !== 'stronghold' ||
      ctx.memory.stronghold?.departed || ctx.memory.recovery || ctx.memory.lootRecovery ||
      !Number.isFinite(home?.x) || !Number.isFinite(home?.z)) return null
  return { x: Math.floor(home.x + 8), z: Math.floor(home.z + 8) }
}

// Once a feather dropped, the next missing ingredient became flint and
// the hunt walked away from the rest of the flock. Keep this detour
// short and local; the normal hunt still verifies the individual actor.
function nearbyChicken (ctx, held, recipes) {
  if (!ctx.shared?.expeditionStarterOnly || ctx.memory?.stage !== 'stronghold' ||
      ctx.memory.stronghold?.departed || ctx.memory.recovery || ctx.memory.lootRecovery ||
      ctx.shared.inventoryUncertain || ctx.shared.mineFetch || ctx.cancelled() ||
      held('arrow') < 4 || held('flint') || held('gravel') || !held('feather') ||
      held('feather') >= Math.min(8, recipes)) return null
  const raw = ctx.runtime.raw(), feet = ctx.getFeet?.(), used = occupied(ctx.runtime.inventory())
  if (raw?.dimension !== 'overworld' || !(raw.health >= 16) || !feet || ctx.runtime.combatOwns?.() ||
      !Array.isArray(ctx.runtime.hostiles?.()) || hostileWithin(ctx, 12) ||
      used == null || used > 34) return null
  const phase = require('../../travel/night-stop').dayPhase(overworldClock(ctx.shared, raw.dimension))
  if (!phase.known || phase.dayTime >= 10000) return null
  const rest = mobRest(ctx.shared, { now: ctx.now })
  const distance = p => Math.hypot(p.x - feet.x, p.z - feet.z)
  const bird = (ctx.operations.perception?.entities?.() ?? []).filter(a =>
    a?.entityType === 'minecraft:chicken' && a.runtimeId != null && a.alive === true && a.dimension === raw.dimension &&
    a.positionKnown === true && a.position && !a.isBaby && !a.baby && !a.owned && !a.tamed && !a.isTamed && !a.protected &&
    a.owner == null && a.ownerId == null &&
    a.natural !== false && Math.abs(a.position.y - feet.y) <= 4 && distance(a.position) <= 24 &&
    !rest.resting(a.runtimeId)).sort((a, b) => distance(a.position) - distance(b.position))[0]
  if (!bird) return null
  const now = (ctx.now ?? Date.now)(), prior = ctx.shared.arrowFlock
  if (!prior || prior.feathers !== held('feather') || now - prior.at > 120000) {
    ctx.shared.arrowFlock = { at: now, feathers: held('feather') }
  } else if (now - prior.at >= 30000) return null
  return bird.runtimeId
}

module.exports = { nearbyChicken, searchHome }
