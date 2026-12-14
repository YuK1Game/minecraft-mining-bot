'use strict'

const { observedScope } = require('../movement/server-position-verifier')
const { areaContainsFeet } = require('../common/chunk-area')
const { finitePoint, distance3 } = require('../common/vec3')

const feetOf = s => finitePoint(s?.position) ? { x: s.position.x, y: s.position.y - 1.62, z: s.position.z } : null
const stamp = value => typeof value === 'number' ? value : Date.parse(value)
const received = s => s?.positionSource !== 'client_prediction' && s?.positionServerConfirmed !== false
const singleColumn = (p, radius) => ['x', 'z'].every(k => Math.floor(p[k] - radius) === Math.floor(p[k] + radius))

// Keep one *historical* checkpoint per trip. A verified volume can bound
// progress and identify a column, not supply precise feet for a saved trail,
// an input, or final arrival. Only a new packet can replace that checkpoint.
function createTripProgress ({ getState, getConfirmedState, generation, rawContradicted, now }) {
  let checkpoint = null
  function read (state = getState()) {
    const raw = getConfirmedState(), feet = feetOf(raw)
    if (!feet) return null
    const packet = received(raw) ? feet : null
    if (checkpoint && (checkpoint.stamp !== raw.positionUpdatedAt || !packet || distance3(checkpoint.packet, packet) > 0 ||
        checkpoint.scope !== observedScope(state) || checkpoint.generation !== generation())) checkpoint = null
    const volume = checkpoint?.proof
    const exact = !volume && !rawContradicted?.(state, raw) ? packet : null
    const point = volume?.feet ?? exact
    const radius = volume?.radius ?? 0
    return {
      exact, point, radius,
      column: point && singleColumn(point, radius) ? point : null,
      rounded: exact && { x: Math.round(exact.x), y: Math.round(exact.y), z: Math.round(exact.z) },
      remaining: dest => {
        if (!point) return null
        const distance = Math.hypot(point.x - dest.x, point.z - dest.z)
        return radius ? Math.ceil(distance + radius) : Math.round(distance)
      }
    }
  }
  function begin () {
    const state = getState()
    return { at: now(), scope: observedScope(state), health: state?.health, generation: generation?.(), stamp: getConfirmedState()?.positionUpdatedAt }
  }
  function accept (start, operationId, area, status) {
    const state = getState(), raw = getConfirmedState(), packet = received(raw) && feetOf(raw), proof = status.positionProof
    // No further candidates from the old origin if the chunk already finished
    // but its endpoint could not be used. Keep the existing retry bounds.
    const unconfirmed = { ok: false, code: 'CHUNK_TRAVEL_POSITION_UNCONFIRMED', recheck: true }
    if (status.legs === 0) return { ok: false, code: 'CHUNK_TRAVEL_IN_PLACE', recheck: true }
    // A single, received-only state provider has no prediction stream to reconcile.
    if (getState === getConfirmedState && !generation && !operationId && !status.operationId && !proof) return packet ? { ok: true } : unconfirmed
    if (!start.scope || !Number.isSafeInteger(start.generation) || start.generation < 0 || !operationId) return unconfirmed
    if (start.scope !== observedScope(state) || start.generation !== generation() || status.operationId !== operationId) {
      return { ok: false, code: 'CHUNK_TRAVEL_CONTEXT_CHANGED' }
    }
    if (state.health < start.health) return { ok: false, code: 'CHUNK_TRAVEL_DAMAGED' }
    const current = feetOf(state)
    if (!packet || !current || !Number.isSafeInteger(status.legs) || status.legs < 1 ||
        proof?.confirmed !== true || proof.source !== 'server_position_volume' || proof.radius !== 0.2 ||
        proof.scope !== start.scope || proof.generation !== start.generation || !Number.isFinite(proof.observedAt) ||
        proof.observedAt < start.at || proof.observedAt > now() || !areaContainsFeet(area, proof.feet, proof.radius) ||
        distance3(proof.feet, current) > 0.045) return unconfirmed
    // A matching packet may precede the final witness. An intermediate
    // packet elsewhere must not displace it; a later correction vetoes it.
    const at = stamp(raw.positionUpdatedAt)
    if (raw.positionUpdatedAt !== start.stamp && at >= start.at) {
      checkpoint = null
      if (at > now()) return unconfirmed
      if (distance3(packet, proof.feet) <= proof.radius) return { ok: true }
      if (at >= proof.observedAt) return unconfirmed
    }
    checkpoint = { ...start, stamp: raw.positionUpdatedAt, packet, proof }
    return { ok: true }
  }
  return { begin, accept, read }
}

module.exports = { createTripProgress, feetOf }
