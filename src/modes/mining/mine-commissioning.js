'use strict'

const { supportsResource } = require('./mine-layers')
const INITIAL_PAIRS = 2

// One contract drives preparation, carried reservations, progress and placement.
// The room's final capacity/coordinates stay fixed; only its commissioning is phased.
function commissioningPlan (plan, layer, { branch = null, request = branch?.request, singleLayer = false } = {}) {
  const room = plan?.storage?.find(room => room.layer === layer)
  if (!room) return { rooms: [], pairs: [], pairIds: [], limit: 0 }
  const direct = singleLayer || request?.resource === 'diamond'
  const progressive = plan.schedule?.[layer] === 'progressive_v1'
  const initial = direct || progressive ? INITIAL_PAIRS : room.pairs.length
  const recorded = Number(branch?.storage?.targets?.[layer]) || 0
  const existing = room.pairs.reduce((n, pair, i) => branch?.storage?.pairs?.[pair.id] ? Math.max(n, i + 1) : n, 0)
  const limit = Math.min(room.pairs.length, Math.max(initial, recorded, existing))
  // Historical non-diamond deep requests commissioned the upper room first.
  // Preserve that contract for legacy layers, without charging unrelated newer layers.
  const upper = !direct && !progressive && layer !== 'upper' && supportsResource(plan.layers.find(l => l.id === layer), request?.resource ?? 'raw_gold')
    ? plan.storage.find(entry => entry.layer === 'upper') : null
  const rooms = [...(upper && upper !== room ? [{ ...upper, pairs: upper.pairs }] : []), { ...room, pairs: room.pairs.slice(0, limit) }]
  return { rooms, pairs: rooms.flatMap(room => room.pairs), pairIds: room.pairs.slice(0, limit).map(pair => pair.id), limit }
}

module.exports = { commissioningPlan, INITIAL_PAIRS }
