'use strict'

const { createHash } = require('node:crypto')
const { validRaw } = require('../../actions/chest')

// A name is not an item identity: two iron tools may have different wear,
// enchantments, names or contents. Store a bounded digest of the actual raw
// descriptor, without its transient network stack ID or its quantity.
function itemFingerprint (name, raw) {
  if (typeof name !== 'string' || !name || !validRaw(raw) || raw.count < 1 || !Number.isInteger(raw.metadata) || !Number.isInteger(raw.block_runtime_id)) return null
  const extra = raw.extra, plain = [false, 'false', 0].includes(extra?.has_nbt), tagged = [true, 'true', 65535].includes(extra?.has_nbt)
  const tag = extra?.nbt?.nbt ?? extra?.nbt ?? null
  if (!extra || !Array.isArray(extra.can_place_on) || !extra.can_place_on.every(s => typeof s === 'string') ||
    !Array.isArray(extra.can_destroy) || !extra.can_destroy.every(s => typeof s === 'string') ||
    !plain && !tagged || plain && tag !== null || tagged && (tag?.type !== 'compound' || !tag.value || typeof tag.value !== 'object' || Array.isArray(tag.value))) return null
  let nodes = 0
  const seen = new Set()
  function stable (value, depth = 0) {
    if (++nodes > 32768 || depth > 64) throw new Error('item descriptor too large')
    if (typeof value === 'bigint') return { integer: value.toString() }
    if (value === null || ['string', 'boolean'].includes(typeof value) || typeof value === 'number' && Number.isFinite(value)) return value
    if (!value || typeof value !== 'object' || seen.has(value)) throw new Error('unknown item descriptor')
    seen.add(value)
    const out = ArrayBuffer.isView(value) ? { bytes: Array.from(new Uint8Array(value.buffer, value.byteOffset, value.byteLength)) }
      : Array.isArray(value) ? value.map(v => stable(v, depth + 1))
        : Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key], depth + 1)]))
    seen.delete(value)
    return out
  }
  try {
    const canonical = JSON.stringify(stable({ name: name.includes(':') ? name : `minecraft:${name}`, metadata: raw.metadata,
      blockRuntimeId: raw.block_runtime_id, extra: { ...extra, has_nbt: tagged, nbt: tag } }))
    return canonical.length <= 262144 ? createHash('sha256').update(canonical).digest('hex') : null
  } catch { return null }
}

// Container ports retain the decorated received rows when they close a
// window. Reading rawItem after close would lose that evidence entirely.
function cargoOperations (operations) {
  const chest = operations.chest
  return { ...operations, chest: { ...chest, snapshot: (...args) => {
    const out = chest.snapshot(...args)
    return !Array.isArray(out?.slots) ? out : { ...out, slots: out.slots.map(row => {
      const raw = row.known === true && row.count > 0 ? chest.rawItem?.(row.slot) : null
      return { ...row, fingerprint: raw?.count === row.count && raw?.stack_id === row.stackId ? itemFingerprint(row.name, raw) : null }
    }) }
  } } }
}

function mainSnapshot (ctx, inventory) {
  if (inventory?.known !== true || inventory.uncertain || ctx.shared?.inventoryUncertain || typeof ctx.runtime?.mainSlot !== 'function') return null
  const rows = inventory.items
  if (!Array.isArray(rows) || new Set(rows.map(row => row.slot)).size !== rows.length || rows.some(row => !Number.isInteger(row.slot) || row.slot < 0 || row.slot > 35)) return null
  const out = []
  for (let slot = 0; slot < 36; slot++) {
    const raw = ctx.runtime.mainSlot(slot), row = rows.find(row => row.slot === slot)
    if (!validRaw(raw) || (row?.count ?? 0) !== raw.count) return null
    if (!raw.count) { out.push({ slot, count: 0, name: null, stackId: 0, fingerprint: null }); continue }
    const fingerprint = itemFingerprint(row?.name, raw)
    if (!fingerprint || row.stackId != null && row.stackId !== raw.stack_id || (row.networkId ?? row.network_id) != null && (row.networkId ?? row.network_id) !== raw.network_id) return null
    out.push({ slot, name: row.name, count: raw.count, stackId: raw.stack_id, fingerprint })
  }
  return out
}

const knownChest = rows => Array.isArray(rows) && rows.length > 0 && rows.every(row => row.known === true && Number.isSafeInteger(row.count) && row.count >= 0 && (row.count === 0 || typeof row.name === 'string' && typeof row.fingerprint === 'string'))
const total = (rows, fingerprint) => rows.filter(row => row.fingerprint === fingerprint).reduce((count, row) => count + row.count, 0)
const compact = rows => rows.map(({ slot, name, count, stackId, fingerprint }) => ({ slot, name, count, stackId, fingerprint }))
const countAt = (rows, slot, fingerprint) => { const row = rows.find(row => row.slot === slot); return row?.fingerprint === fingerprint ? row.count : 0 }
const validIntent = pending => pending?.version === 1 && typeof pending.fingerprint === 'string' && Array.isArray(pending.before) && Array.isArray(pending.beforeChest)

function withdrawalIntent (row, main, chest, scope) {
  if (!main || !knownChest(chest) || !row?.fingerprint || !Number.isInteger(row.stackId) || row.stackId < 1) return null
  return { version: 1, name: row.name, fingerprint: row.fingerprint, count: Math.min(row.count, 64), chestSlot: row.slot, stackId: row.stackId,
    before: compact(main), beforeChest: compact(chest), scope }
}

// Both sides must identify the same metadata/NBT, and the gain must be new
// units in received main slots. A relocated pre-existing stack is not cargo.
function withdrawnCargo (pending, main, chest, scope) {
  if (!validIntent(pending) || !main || !knownChest(chest)) return null
  const fp = pending.fingerprint, removed = countAt(pending.beforeChest, pending.chestSlot, fp) - countAt(chest, pending.chestSlot, fp)
  const gained = total(main, fp) - total(pending.before, fp)
  if (gained <= 0 || gained !== removed || gained > pending.count || total(pending.beforeChest, fp) - total(chest, fp) !== removed) return null
  const rows = main.filter(row => row.fingerprint === fp && row.count > countAt(pending.before, row.slot, fp)).map(row => ({
    slot: row.slot, stackId: row.stackId, count: row.count - countAt(pending.before, row.slot, fp), baseCount: countAt(pending.before, row.slot, fp), observedCount: row.count
  }))
  if (rows.reduce((n, row) => n + row.count, 0) !== gained) return null
  return { version: 1, name: pending.name, fingerprint: fp, count: gained, baseline: total(pending.before, fp), scope, rows }
}

function bindCargo (cargo, main, scope) {
  if (cargo?.version !== 1 || !main || !Array.isArray(cargo.rows) || cargo.count <= 0 || cargo.rows.reduce((n, row) => n + row.count, 0) !== cargo.count ||
    total(main, cargo.fingerprint) !== cargo.baseline + cargo.count) return null
  const used = new Set(), rows = []
  for (const owned of cargo.rows) {
    const matching = main.filter(row => !used.has(row.slot) && row.fingerprint === cargo.fingerprint && row.count === owned.observedCount)
    // Reconnects and equipment swaps may replace stack IDs. Rebind only a
    // unique full descriptor (or the exact original slot) with the original
    // total quantity, preserving the pre-existing baseline in every case.
    const byId = scope === cargo.scope ? matching.filter(row => row.stackId === owned.stackId) : []
    const row = byId.length === 1 ? byId[0] : matching.find(row => row.slot === owned.slot) ?? (matching.length === 1 ? matching[0] : null)
    if (!row || row.count < owned.baseCount + owned.count) return null
    used.add(row.slot)
    rows.push({ ...owned, slot: row.slot, stackId: row.stackId, observedCount: row.count })
  }
  return { ...cargo, scope, rows }
}

function depositIntent (cargo, main, chest, target, scope) {
  const bound = bindCargo(cargo, main, scope)
  if (!bound || !knownChest(chest)) return null
  return { version: 1, target: { ...target }, name: bound.name, fingerprint: bound.fingerprint, count: bound.count,
    cargo: bound, before: compact(main), beforeChest: compact(chest), scope }
}

function depositedCargo (pending, main, chest, scope) {
  if (!validIntent(pending) || !pending.cargo || !main || !knownChest(chest)) return null
  const fp = pending.fingerprint, delivered = total(chest, fp) - total(pending.beforeChest, fp), lost = total(pending.before, fp) - total(main, fp)
  if (delivered <= 0 || delivered !== lost || delivered > pending.count) return null
  let removed = 0
  const rows = []
  for (const owned of pending.cargo.rows) {
    const amount = countAt(pending.before, owned.slot, fp) - countAt(main, owned.slot, fp)
    if (amount < 0 || amount > owned.count) return null
    removed += amount
    if (amount < owned.count) {
      const row = main.find(row => row.slot === owned.slot && row.fingerprint === fp)
      if (!row || row.count < owned.baseCount + owned.count - amount) return null
      rows.push({ ...owned, count: owned.count - amount, observedCount: row.count, stackId: row.stackId })
    }
  }
  if (removed !== delivered) return null
  const count = pending.cargo.count - delivered
  const cargo = count ? { ...pending.cargo, rows, count, scope } : null
  if (total(main, fp) !== pending.cargo.baseline + count) return null
  return { delivered, cargo }
}

function transferUnchanged (pending, main, chest) {
  if (!validIntent(pending) || !main || !knownChest(chest)) return false
  const same = (before, after) => before.length === after.length && before.every(row => countAt(before, row.slot, pending.fingerprint) === countAt(after, row.slot, pending.fingerprint))
  return same(pending.before, main) && same(pending.beforeChest, chest)
}

function asBatch (value) {
  if (!value) return null
  if (value.version === 1 && value.fingerprint && Array.isArray(value.rows)) return { version: 2, phase: 'deliver', stacks: [value] }
  return value.version === 2 && ['collect', 'deliver'].includes(value.phase) && Array.isArray(value.stacks) && value.stacks.length > 0 ? value : null
}

// A later withdrawal may merge with an earlier part of the same shipment.
// Merge the slot entitlements while retaining the baseline from before the
// first withdrawal, rather than counting the first cargo as carried supplies.
function appendCargo (value, incoming, before, main, scope) {
  const batch = value ? asBatch(value) : { version: 2, phase: 'collect', stacks: [] }
  if (!batch || !incoming || !main) return null
  const stacks = []
  let merged = false
  for (const previous of batch.stacks) {
    if (previous.fingerprint !== incoming.fingerprint) {
      const rebound = bindCargo(previous, main, scope)
      if (!rebound) return null
      stacks.push(rebound)
      continue
    }
    const prior = bindCargo(previous, before, scope)
    if (!prior) return null
    const owned = new Map()
    for (const row of [...prior.rows, ...incoming.rows]) owned.set(row.slot, (owned.get(row.slot) ?? 0) + row.count)
    const rows = []
    for (const [slot, count] of owned) {
      const row = main.find(row => row.slot === slot && row.fingerprint === incoming.fingerprint)
      if (!row || row.count < count) return null
      rows.push({ slot, count, stackId: row.stackId, baseCount: row.count - count, observedCount: row.count })
    }
    const count = previous.count + incoming.count
    if (total(main, incoming.fingerprint) !== previous.baseline + count) return null
    stacks.push({ ...previous, count, rows, scope })
    merged = true
  }
  if (!merged) stacks.push(incoming)
  return { ...batch, stacks }
}

function replaceCargo (value, fingerprint, replacement) {
  const batch = asBatch(value)
  if (!batch || !batch.stacks.some(stack => stack.fingerprint === fingerprint)) return null
  const stacks = batch.stacks.flatMap(stack => stack.fingerprint !== fingerprint ? [stack] : replacement ? [replacement] : [])
  return stacks.length ? { ...batch, stacks } : null
}

module.exports = { itemFingerprint, cargoOperations, mainSnapshot, knownChest, total, compact,
  withdrawalIntent, withdrawnCargo, bindCargo, depositIntent, depositedCargo, transferUnchanged, asBatch, appendCargo, replaceCargo }
