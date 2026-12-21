'use strict'

const { observedScope } = require('../../movement/server-position-verifier')
const { distance } = require('../dragon-stronghold-navigation')
const finite = p => p && [p.x, p.y, p.z].every(Number.isFinite)

// The server can keep an old movement packet while accepting ordinary
// walking. Only a new response to a scoped position check can bound the
// current location between packets. Any later correction invalidates it.
async function receipt (ctx, scope, { radius, operationId }) {
  const at = ctx.getFeet()
  if (!finite(at) || !scope || ctx.cancelled() || !ctx.runtime.mineConfirmPosition) return null
  const point = { ...at }, start = Date.now()
  const stamp = ctx.runtime.raw().positionUpdatedAt
  let proof
  try {
    proof = await ctx.runtime.mineConfirmPosition(point, { radius, signal: ctx.signal, operationId })
  } catch { return null }
  const valid = () => {
    const now = Date.now(), feet = ctx.getFeet()
    return !ctx.cancelled() && ctx.runtime.raw().positionUpdatedAt === stamp &&
      observedScope(ctx.runtime.mineState()) === scope && proof?.scope === scope &&
      proof.serverConfirmed === true && proof.kind === 'server_position_volume' && proof.radius === radius &&
      typeof proof.requestId === 'string' && !!proof.requestId &&
      Number.isFinite(proof.receivedAt) && proof.receivedAt >= start && proof.receivedAt <= now &&
      now - proof.receivedAt <= 1500 && finite(feet) && finite(proof.feet) &&
      distance(point, proof.feet) <= 0.015 && distance(feet, point) <= 0.045
  }
  return valid() ? { feet: { ...proof.feet }, valid } : null
}

// A location bound is useful for an inventory operation only when the
// whole footprint is on one ordinary dry block and the body is clear.
function dryVolume (feet, secure, getBlock) {
  if (!finite(feet) || !secure(feet) || Math.abs(feet.y - Math.round(feet.y)) > 0.015) return false
  const x = Math.floor(feet.x), y = Math.round(feet.y), z = Math.floor(feet.z)
  return Math.abs(feet.x - x - 0.5) <= 0.07 && Math.abs(feet.z - z - 0.5) <= 0.07 &&
    /^minecraft:(?:stone|cobblestone|grass_block|dirt|coarse_dirt|deepslate|andesite|diorite|granite|sandstone)$/.test(getBlock(x, y - 1, z)?.name)
}

module.exports = { receipt, dryVolume }
