'use strict'

const { onSurfaceTrip } = require('./trip-room')
const { count, countOrBetter } = require('../dragon-supply-kit')

function fieldRefit (ctx) {
  const record = ctx.memory, s = record?.stronghold
  return ctx.shared?.dragonSurfaceTrip === true && !!s?.kitReady && s.triangulated === true &&
    !s.ironOven && !s.surface && !ctx.shared.mineFetch && Number.isFinite(s.refitting) &&
    s.refitting === record.lastDeath?.at && Number.isFinite(s.destination?.x) && Number.isFinite(s.destination?.z) &&
    onSurfaceTrip(record, ctx.getFeet?.())
}

// The original departure already happened. Keep replacing arrows on the
// way to the triangulated site instead of searching in rings around home.
// The normal kit checks still own the supply result and the End entry.
function searchLeg (ctx, resource, feet = ctx.getFeet?.()) {
  if (!['flint', 'food'].includes(resource) || !feet || !fieldRefit(ctx) || ctx.cancelled() || !ctx.travelTo ||
      ctx.shared.inventoryUncertain || ctx.runtime.combatOwns?.() || ctx.operations?.quarry?.travelStatus?.()?.busy) return null
  const live = ctx.runtime.raw()
  if (live?.dimension !== 'overworld' || !(live.health >= 18)) return null
  const bag = ctx.runtime.inventory(), armor = ctx.runtime.armor?.()
  if (bag?.known !== true || bag.uncertain || armor?.known !== true || armor.uncertain) return null
  const gear = [...bag.items, ...(armor.worn ?? []), armor.offhand].filter(i => i?.name && i.known !== false)
    .map(i => ({ ...i, count: i.count ?? 1 }))
  if (['iron_sword', 'iron_pickaxe', 'iron_helmet', 'iron_chestplate', 'iron_leggings', 'iron_boots',
    'water_bucket', 'bow', 'shield', 'bed'].some(name => !countOrBetter(name, gear))) return null
  if (resource === 'flint' && (count('gravel', bag.items) || count('flint', bag.items) || count('feather', bag.items) < 1)) return null
  if (count('ender_eye', bag.items) < 12 || count('food', bag.items) < 8 || count('cobblestone', bag.items) < 32) return null
  const goal = ctx.memory.stronghold.destination, dx = goal.x - feet.x, dz = goal.z - feet.z
  const far = Math.hypot(dx, dz)
  if (!(far > 96)) return null
  const turns = ctx.shared.roadSupplyTurns ?? 0
  const fan = far > 160 ? [0, 40, -40, 70, -70] : [0, 40, -40]
  const offset = fan[turns % fan.length] * Math.PI / 180
  const angle = Math.atan2(dz, dx) + offset
  const step = Math.min(160, (far - 48) * Math.cos(offset))
  return { x: Math.round(feet.x + Math.cos(angle) * step), z: Math.round(feet.z + Math.sin(angle) * step) }
}

async function searchAhead (ctx, resource, visible) {
  const destination = searchLeg(ctx, resource)
  if (!destination) return false
  let last = { ...ctx.getFeet() }
  const until = () => {
    const at = ctx.getFeet()
    if (!at || ctx.cancelled()) return false
    if (Math.hypot(at.x - destination.x, at.z - destination.z) <= 14) return true
    if (resource === 'flint' && Math.hypot(at.x - last.x, at.y - last.y, at.z - last.z) < 6) return false
    last = { ...at }
    return visible()
  }
  ctx.log?.(`要塞遠征: アイの推定地点に向かいながら${resource === 'food' ? '食料' : '砂利'}を探します。次の探索地点 (${destination.x}, ${destination.z})`)
  let outcome
  try { outcome = await ctx.travelTo({ destination }, { aborted: ctx.cancelled, until }) } catch { return false }
  if (!ctx.cancelled() && !outcome?.busy) {
    const failed = ['stalled', 'spent'].includes(outcome?.ended) || outcome?.phase === 'stopped' && outcome.ended !== 'cancelled'
    ctx.shared.roadSupplyTurns = failed ? (ctx.shared.roadSupplyTurns ?? 0) + 1 : 0
  }
  return true
}

module.exports = { fieldRefit, searchLeg, searchAhead }
