'use strict'

const bare = name => String(name ?? '').replace(/^minecraft:/, '')
const valid = name => /^[a-z][a-z0-9_]*$/.test(name)

function mergeKeep (...maps) {
  const out = {}
  for (const map of maps) for (const [key, count] of Object.entries(map ?? {})) {
    const name = bare(key)
    if (valid(name) && Number.isSafeInteger(count) && count >= 0) out[name] = Math.max(out[name] ?? 0, count)
  }
  return out
}

// Values are total inventory minima, including the mining reserve. A carried
// migration stack is a separate delivery and may not pay for construction.
function waterguardKeep (state, base = {}) {
  const request = state?.materialRequest
  const keep = mergeKeep(base, state?.done ? null : state?.carry?.keep,
    state?.starter?.upgrade?.completed ? null : state?.starter?.upgrade?.keep,
    !state?.done && request?.name ? { [request.name]: request.target } : null)
  const transit = state?.migration?.inTransit
  const cargo = transit?.version === 2 && Array.isArray(transit.stacks) ? transit.stacks : transit ? [transit] : []
  const delivered = new Map()
  for (const stack of cargo) {
    const name = bare(stack.name)
    if (!valid(name) || !Number.isSafeInteger(stack.count) || stack.count <= 0) continue
    const held = delivered.get(name) ?? { count: 0, baselines: new Map() }, fingerprint = stack.fingerprint ?? name
    held.count += stack.count
    held.baselines.set(fingerprint, Math.max(held.baselines.get(fingerprint) ?? 0, Number.isSafeInteger(stack.baseline) ? stack.baseline : 0))
    delivered.set(name, held)
  }
  for (const [name, held] of delivered) keep[name] = Math.max(keep[name] ?? 0, [...held.baselines.values()].reduce((n, count) => n + count, 0)) + held.count
  for (const pending of [state?.migration?.pending, state?.migration?.pendingDeposit]) {
    const name = bare(pending?.name)
    if (!valid(name) || !Array.isArray(pending?.before) || !Number.isSafeInteger(pending.count)) continue
    const before = pending.before.filter(row => bare(row.name) === name).reduce((n, row) => n + Math.max(0, row.count ?? 0), 0)
    keep[name] = Math.max(keep[name] ?? 0, before + (pending === state.migration.pending ? pending.count : 0))
  }
  return keep
}

function rememberMaterial (ctx, state, step, supply) {
  const inventory = typeof ctx.getInventory === 'function' ? ctx.getInventory() : ctx.runtime?.inventory?.()
  if (ctx.shared?.inventoryUncertain || inventory?.known !== true || inventory.uncertain === true) return false
  state.carry = { stepId: step.id, keep: mergeKeep(supply?.hold) }
  return true
}

function rememberRequest (ctx, state, request) {
  const inventory = typeof ctx.getInventory === 'function' ? ctx.getInventory() : ctx.runtime?.inventory?.()
  if (ctx.shared?.inventoryUncertain || inventory?.known !== true || inventory.uncertain === true) return false
  state.carry = { ...state.carry, keep: mergeKeep(state.carry?.keep, { [request.name]: request.target }) }
  return true
}

module.exports = { mergeKeep, waterguardKeep, rememberMaterial, rememberRequest }
