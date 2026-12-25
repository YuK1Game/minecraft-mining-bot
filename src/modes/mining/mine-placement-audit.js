'use strict'

const { observedScope } = require('../../movement/server-position-verifier')
const { air } = require('./mine-common')

// Ask for a fresh copy of the exact section, including already cached
// sections. Only a later terrain event for that cell can certify air.
async function freshAir (host, position, quiet, signal) {
  const { world, client } = host
  if (!world?.onTerrain || !client?.queue || !position || !['x', 'y', 'z'].every(a => Number.isSafeInteger(position[a])) ||
      position.y < -64 || position.y > 319 || Math.abs(position.x) > 30000000 || Math.abs(position.z) > 30000000) return false
  const { x, y, z } = position
  const open = () => quiet() && air(world.getBlock(x, y, z))
  if (!open()) return false
  const origin = { x: Math.floor(x / 16), y: Math.floor(y / 16), z: Math.floor(z / 16) }
  let detach, timer, cancel
  try {
    return await new Promise(resolve => {
      cancel = () => resolve(false)
      detach = world.onTerrain(event => {
        if (event.kind === 'subchunk' && event.x === origin.x && event.y === origin.y && event.z === origin.z ||
            event.kind === 'block' && event.position?.x === x && event.position.y === y && event.position.z === z) resolve(open())
      })
      signal?.addEventListener('abort', cancel, { once: true })
      timer = setTimeout(cancel, 2000)
      if (!quiet()) return cancel()
      client.queue('subchunk_request', { dimension: 0, origin, requests: [{ x: 0, y: 0, z: 0 }] })
    })
  } finally {
    detach?.()
    clearTimeout(timer)
    signal?.removeEventListener('abort', cancel)
  }
}

// Bound repeated observations while a failed placement remains pending.
function createMinePlacementAudit (rt) {
  let lastRequestAt = -Infinity
  return async (position, { signal, after } = {}) => {
    if (Date.now() - lastRequestAt < 30000) return null
    const initial = rt.quarryState(), scope = observedScope(initial), stream = rt.inputStream
    const revision = stream?.stats().actionRevision
    if (!scope || initial.dimension !== 'overworld' || !Number.isSafeInteger(revision)) return null
    const quiet = () => {
      const state = rt.quarryState(), stats = stream.stats()
      return !signal?.aborted && !rt.disposed && !rt.disposing && rt.host.shared.playerWanted === true &&
        observedScope(state) === scope && state.health >= initial.health &&
        rt.inputStream === stream && rt.inputOwner !== 'task' &&
        stats.actionRevision === revision && stats.queuedActions === 0 && stats.queuedTransaction === false
    }
    if (!quiet()) return null
    try {
      rt.requireIdle()
      lastRequestAt = Date.now()
      // A timeout already causes a full automatic inventory refresh. Reuse
      // that receipt only for this life, and only after the saved intent.
      const ledger = rt.host.shared.inventoryResync, prior = ledger?.lastRequest, s = prior?.scope
      const current = s && JSON.stringify([s.profile, String(s.realmId), s.connectionId, s.startedAt, s.dimension, String(s.runtimeEntityId), s.deathId]) === scope
      const refreshed = current && Number.isSafeInteger(after) && Date.parse(prior.requestedAt) > after &&
        Number.isSafeInteger(prior.fullCountAtSend) && ledger.actualFullCount > prior.fullCountAtSend &&
        prior.requestSent === true && prior.status === 'FRESH_MAIN_OBSERVED' && prior.freshMainObserved === true
      const request = refreshed ? prior : await rt.requestInventoryResyncWithReceipt('branch_mine_placement')
      const deadline = Date.now() + 2000
      let inventoryReceipt
      while (quiet() && Date.now() < deadline) {
        const received = rt.host.shared.inventoryResync?.lastRequest
        if (received?.requestedAt === request.requestedAt && received.source === request.source &&
          JSON.stringify(received.scope) === JSON.stringify(request.scope) &&
          received.requestSent === true && received.status === 'FRESH_MAIN_OBSERVED' &&
          received.freshMainObserved === true && Date.parse(received.observedAt) >= Date.parse(request.requestedAt)) {
          inventoryReceipt = received
          break
        }
        await new Promise(resolve => setTimeout(resolve, 50))
      }
      if (!inventoryReceipt || !quiet()) return null
      // The air check follows the earlier input on the same ordered connection.
      // It certifies the current cell, not the outcome of the old packet.
      if (!await freshAir(rt.host, position, quiet, signal) || !quiet()) return null
      rt.requireIdle()
      const target = { serverConfirmed: true, kind: 'received_mine_air', scope, position: { ...position } }
      return { target, inventoryObservedAt: inventoryReceipt.observedAt }
    } catch (error) {
      if (quiet() && Date.now() - lastRequestAt < 30000) rt.host.log?.(`採掘場: 設置後の再確認を完了できません（${error.code ?? 'MINE_AUDIT_INTERRUPTED'}）`)
      return null
    }
  }
}

module.exports = { createMinePlacementAudit }
