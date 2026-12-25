'use strict'

const { supportsResource } = require('./mine-layers')
const INITIAL_PAIRS = 2
const firstDiamondTrip = (plan, layer, request) => plan.schedule?.[layer] === 'progressive_v1' &&
  request?.resource === 'diamond' && request.requester === 'early'

// One contract drives preparation, carried reservations, progress and placement.
// The room's final capacity/coordinates stay fixed; only its commissioning is phased.
function commissioningPlan (plan, layer, { branch = null, request = branch?.request, singleLayer = false } = {}) {
  const room = plan?.storage?.find(room => room.layer === layer)
  if (!room) return { rooms: [], pairs: [], pairIds: [], limit: 0 }
  const direct = singleLayer || request?.resource === 'diamond'
  const progressive = plan.schedule?.[layer] === 'progressive_v1'
  // A deep expedition landing can start storing stone with four logs.
  // The first full cargo pair still asks for the next pair below.
  const firstDiamond = firstDiamondTrip(plan, layer, request)
  const initial = firstDiamond ? 1 : direct || progressive ? INITIAL_PAIRS : room.pairs.length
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

module.exports = { commissioningPlan, firstDiamondTrip, INITIAL_PAIRS }
