'use strict'

const { observedScope } = require('../movement/server-position-verifier')
const { receipt, dryVolume } = require('./stronghold/stand-receipt')
const { observedDryStand } = require('../movement/water-ledges')

// A previous landing may remain unresolved even after the player has
// walked to dry ground. Recheck only a settled, fully observed footprint
// when both poses are out of water. Do not replace a movement packet.
async function confirmDeparture (ctx) {
  const { runtime, getBlock, getFeet, cancelled } = ctx
  const scope = observedScope(runtime.mineState?.())
  const secure = feet => observedDryStand(getBlock, feet)
  const safe = feet => !cancelled() && runtime.raw()?.dimension === 'overworld' &&
    !['moving', 'settling'].includes(runtime.motion?.()?.phase) && dryVolume(feet, secure, getBlock) &&
    [0, 1].every(offset => {
      const b = getBlock(Math.floor(feet.x), Math.round(feet.y) + offset, Math.floor(feet.z))
      return b?.known === true && !b.extra?.length && /^minecraft:(?:air|cave_air|void_air)$/.test(b.name)
    })
  if (!scope || !safe(getFeet())) return false
  const bound = await receipt(ctx, scope, { radius: 0.12, operationId: 'player_departure' })
  return !!bound && bound.valid() && safe(bound.feet)
}

// Packing and leaving are asynchronous preparations for the same trip. A
// stop while either is saving/settling must still cancel the eventual start.
async function departPlayer ({ input, aborted, canPack, pack, leave, stillInside = () => false, dry, waterNeeded, travel, ground = null, landing = null }) {
  const owner = landing?.scope()
  const check = () => {
    if (aborted() || (landing && landing.scope() !== owner)) throw Object.assign(new Error('長距離移動を中断しました。'), { code: 'LONG_TRAVEL_CANCELLED' })
  }
  // A bank can look dry before the received pose and terrain agree. Keep a
  // failed landing across retries in this life, not across worlds or respawns.
  const waiting = () => {
    if (!landing || landing.pending == null) return false
    if (landing.pending === owner && !landing.confirmedDry()) return true
    delete landing.pending
    return false
  }
  check()
  if (!waiting()) {
    if (canPack()) { await pack(); check() }
    try { await leave() } catch { /* A normal failed house exit keeps the existing fallback. */ }
    check()
  }
  if (stillInside()) throw Object.assign(new Error('家の外へ出られないため、長距離移動を始めません。'), { code: 'HOUSE_EXIT_FAILED' })
  const out = await dry()
  check()
  const unconfirmed = out?.reason === 'DRY_POSITION_UNCONFIRMED'
  if (unconfirmed && landing) landing.pending = owner
  if (!unconfirmed && waiting() && !waterNeeded() && landing.confirmStand) {
    const dryNow = await landing.confirmStand(aborted)
    check()
    if (dryNow === true && !waterNeeded() && !stillInside()) delete landing.pending
  }
  if ((unconfirmed && !landing) || waiting() || waterNeeded()) throw Object.assign(new Error('水から上がれないため、長距離移動を始めません。'), { code: 'WATER_EXIT_FAILED' })
  // A ledge no walk leads off is left first (modes/island-start.js).
  if (typeof ground === 'function') { try { await ground() } catch {} check() }
  const result = await travel(input, { aborted })
  check()
  return result
}

module.exports = { departPlayer, confirmDeparture }
