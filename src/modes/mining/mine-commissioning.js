'use strict'

const { supportsResource } = require('./mine-layers')
const INITIAL_PAIRS = 2
const refitMetals = (ctx, request) => !!ctx.memory?.nether?.roundTrip && request?.requester === ctx.memory.stage &&
  (ctx.memory.stage === 'nether' || (ctx.memory.stage === 'stronghold' && !ctx.memory.stronghold?.departed && request.resource === 'raw_iron'))
const gearDiamonds = request => request?.resource === 'diamond' && ['early', 'stronghold'].includes(request.requester)
const refitDiamonds = (ctx, request) => ctx.shared?.expeditionStarterOnly === true &&
  ctx.memory?.stage === 'stronghold' && !ctx.memory.stronghold?.departed &&
  request?.requester === 'stronghold' && request.resource === 'diamond'
// Torches made on the mine's own level (mine-light-refill.js): the first diamond order needs them as a later refit does.
// Live 2026-12-31 13:45-13:55 JST (Y-55, early.diamond): torch 0 with 9 logs, 9 sticks and 368 cobbled deepslate in the
// bag, five minutes of the night stood out and then a climb and a walk home for charcoal.
// The pickaxe lost before the gate's obsidian was mined is made again the same way (`lostPick`): 12 torches and two logs
// went down, one torch was left after five minutes of corridor, and the night was stood out there before the climb for
// more (live 2026-12-31 18:18-18:30 JST).
const lostPick = (ctx, request) => ctx.shared?.expeditionStarterOnly === true &&
  ctx.memory?.stage === 'nether' && request?.requester === 'nether' && request.resource === 'diamond'
const lightsInMine = (ctx, request) => refitDiamonds(ctx, request) || lostPick(ctx, request) || (ctx.shared?.expeditionStarterOnly === true &&
  ctx.memory?.stage === 'early' && request?.requester === 'early' && request.resource === 'diamond')
const outpostIron = (ctx, request) => ctx.shared?.expeditionStarterOnly === true &&
  ctx.memory?.stage === 'stronghold' && request?.resource === 'raw_iron' &&
  !request.delivered && refitMetals(ctx, request)
const firstDiamondTrip = (plan, layer, request) => plan.schedule?.[layer] === 'progressive_v1' &&
  gearDiamonds(request)
function firstCargoPair (plan, layer, request) {
  if (firstDiamondTrip(plan, layer, request)) return true
  if (request?.requester !== 'nether' || plan.schedule?.[layer] !== 'progressive_v1') return false
  const level = plan.layers.find(l => l.id === layer)
  if (request.resource === 'raw_gold') return level?.oreRoute?.resource === 'diamond'
  return request.resource === 'raw_iron' && level?.stacked === true && Number.isInteger(level.length) && level.y > plan.shaft.bottomY
}

// One contract drives preparation, carried reservations, progress and placement.
// The room's final capacity/coordinates stay fixed; only its commissioning is phased.
function commissioningPlan (plan, layer, { branch = null, request = branch?.request, singleLayer = false } = {}) {
  const room = plan?.storage?.find(room => room.layer === layer)
  if (!room) return { rooms: [], pairs: [], pairIds: [], limit: 0 }
  const direct = singleLayer || request?.resource === 'diamond'
  const progressive = plan.schedule?.[layer] === 'progressive_v1'
  // An expedition landing can start storing stone with four logs.
  // The first full cargo pair still asks for the next pair below.
  const initial = firstCargoPair(plan, layer, request) ? 1 : direct || progressive ? INITIAL_PAIRS : room.pairs.length
  const recorded = Number(branch?.storage?.targets?.[layer]) || 0
  // The supply pair is last in the blueprint. Its index in an older
  // request is not evidence that every intervening cargo pair filled up.
  const supply = room.pairs[recorded - 1]?.purpose === 'supply'
  const prefix = Math.max(initial, supply ? 0 : recorded)
  const required = room.pairs.filter((pair, i) => i < prefix || branch?.storage?.pairs?.[pair.id] ||
    pair.purpose === 'supply' && (supply || branch?.storage?.supplyTargets?.[layer]))
  // Historical non-diamond deep requests commissioned the upper room first.
  // Preserve that contract for legacy layers, without charging unrelated newer layers.
  const upper = !direct && !progressive && layer !== 'upper' && supportsResource(plan.layers.find(l => l.id === layer), request?.resource ?? 'raw_gold')
    ? plan.storage.find(entry => entry.layer === 'upper') : null
  const rooms = [...(upper && upper !== room ? [{ ...upper, pairs: upper.pairs }] : []), { ...room, pairs: required }]
  return { rooms, pairs: rooms.flatMap(room => room.pairs), pairIds: required.map(pair => pair.id), limit: required.length }
}

module.exports = { commissioningPlan, firstDiamondTrip, firstCargoPair, gearDiamonds, refitDiamonds, lostPick, lightsInMine, refitMetals, outpostIron, INITIAL_PAIRS }
