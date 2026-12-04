'use strict'

// Fixed blueprint storage grows only from received, paired 54-slot windows.
// Predictions choose a batch; the ordinary chest transfer still proves every
// actual move. A whole main inventory (36 slots) is the conservative next
// return allowance, not an assertion about unmined resources.
const { stackLimit } = require('../../inventory/stack-limit')
const { bankableAll } = require('../player-base-kit')
const { constructionKeep, RETAIN } = require('../mining/mine-carry')
const { createContainerPorts } = require('../return/container-ports')
const { createOpenStand } = require('../open-stand')
const { cargoOperations, mainSnapshot, knownChest } = require('./waterguard-cargo')
const { liveScope } = require('./waterguard-journal')
const MILESTONES = [2, 5, 10, 20, 30], NEXT_RETURN_SLOTS = 36, MAX_OBSERVE_TRIES = 3
const key = at => `${at.x},${at.y},${at.z}`
const same = (a, b) => a && b && key(a) === key(b)
const observation = rows => JSON.stringify(rows?.map(({ slot, known, name, count, metadata, stackId }) => ({ slot, known, name, count, metadata, stackId })) ?? null)
function latestMemory (memory, pair) {
  let best = null
  for (const step of pair) {
    const pos = key(step.position), rows = memory?.seen?.get(pos)
    if (!Array.isArray(rows)) continue
    const at = memory?.at?.get(pos) ?? 0
    if (!best || at > best.at) best = { at, rows }
  }
  return best
}
function expansionHold (state, { getBlock, memory } = {}) {
  // A held return wakes when a newly verified pair (or a real withdrawal)
  // supplies space. The fixed design never delegates arbitrary chest sites
  // to the old return controller.
  if (state?.origin && getBlock && memory?.seen) {
    const pairs = require('./waterguard-blueprint').chestPairs(state.origin)
    for (const at of state.verifiedPairs ?? []) {
      const pair = pairs.find(pair => same(pair[0].position, at))
      if (!pair || !pair.every(s => getBlock(s.position.x, s.position.y, s.position.z)?.name === 'minecraft:chest')) continue
      const snapshots = pair.map(s => ({ rows: memory.seen.get(key(s.position)), time: memory.at?.get(key(s.position)) ?? 0 })).sort((a, b) => b.time - a.time)
      const rows = snapshots.find(s => Array.isArray(s.rows))?.rows
      if (rows?.length === 54 && rows.every(row => row.known === true) && rows.some(row => row.count === 0 && !row.name)) return null
    }
  }
  return (state?.verifiedPairs?.length ?? 0) >= 30 ? 'WATERGUARD_STORAGE_LIMIT' : 'WATERGUARD_STORAGE_GROWTH'
}

function capacity (windows, cargo, additionalSlots = 0) {
  if (!windows.length || windows.some(rows => rows.length !== 54 || !knownChest(rows)) || !Array.isArray(cargo) || cargo.some(row => !row.fingerprint || !Number.isSafeInteger(row.count) || row.count < 0)) return { known: false }
  const slots = windows.flat().map(row => ({ ...row }))
  const used = slots.filter(row => row.count > 0).length
  const remaining = []
  for (const row of cargo) {
    let count = row.count
    const limit = stackLimit(row.name)
    // Names alone never establish merge compatibility (enchants, damage,
    // names and other NBT are all part of the received fingerprint).
    if (limit) for (const slot of slots) if (slot.count > 0 && slot.fingerprint === row.fingerprint && slot.count < limit && count) {
      const moved = Math.min(count, limit - slot.count); slot.count += moved; count -= moved
    }
    for (const slot of slots) if (!slot.count && count) {
      const moved = Math.min(count, limit ?? row.count)
      Object.assign(slot, { name: row.name, fingerprint: row.fingerprint, count: moved }); count -= moved
    }
    if (count) remaining.push({ ...row, count })
  }
  const filled = slots.filter(row => row.count > 0).length
  const extra = remaining.reduce((n, row) => n + Math.ceil(row.count / (stackLimit(row.name) ?? row.count)), 0)
  return { known: true, fits: remaining.length === 0, used, total: slots.length, occupied: filled,
    occupancy: used / slots.length, projectedSlots: filled + extra + additionalSlots, remaining }
}

function decideGrowth (state, windows, cargo, { verified = windows.length, finish = false, nextReturnSlots = NEXT_RETURN_SLOTS } = {}) {
  const storage = state.storage ??= { target: 2, active: false }
  if (finish) { storage.target = 30; storage.active = verified < 30; if (verified >= 30) storage.urgent = false; return { target: 30, urgent: false } }
  const seen = capacity(windows, cargo, nextReturnSlots)
  if (!seen.known) return { target: storage.target, known: false, urgent: storage.urgent === true }
  const need = !seen.fits || seen.occupancy >= 0.8 && seen.projectedSlots > seen.total
  if (need) {
    const target = MILESTONES.find(n => n >= Math.max(storage.target, verified) && seen.projectedSlots <= n * 54 * 0.65) ?? 30
    storage.target = Math.max(storage.target, target)
    storage.active = true
  }
  storage.urgent = !seen.fits && verified < 30
  storage.overloaded = !seen.fits && verified >= 30
  storage.observed = { used: seen.used, slots: seen.total, projectedSlots: seen.projectedSlots }
  if (storage.active && verified >= storage.target && seen.fits && (seen.projectedSlots <= seen.total * 0.65 || verified === 30)) storage.active = false
  return { target: storage.target, known: true, urgent: storage.urgent, overloaded: storage.overloaded }
}

async function storageBudget (ctx, state, prepared, sight, { reach, finish = false, finalize = true } = {}) {
  const current = prepared.chestPairs.filter(pair => state.verifiedPairs.some(at => same(at, pair[0].position)) && pair.every(step => require('./waterguard-blueprint').standing(step, ctx.getBlock)))
  const nonStorageDone = !sight.missing.some(step => step.component !== 'storage')
  if (finish || finalize && nonStorageDone) return decideGrowth(state, [], [], { verified: current.length, finish: true })
  if (!state.operational) return { target: 2, urgent: false }
  const stored = state.storage ??= { target: 2, active: false }
  if (current.length < stored.target) return { target: stored.target, urgent: stored.urgent === true }
  // All 30 blueprint chest pairs are already standing and verified: no further growth milestone exists, so do not
  // walk all 30 chests on every capacityOnly check (live 2026-12-04 17:37 JST).
  if (prepared.chestPairs.length > 0 && current.length >= prepared.chestPairs.length) return decideGrowth(state, [], [], { verified: current.length, finish: true })
  const inventory = typeof ctx.getInventory === 'function' ? ctx.getInventory() : ctx.runtime.inventory()
  const raw = mainSnapshot(ctx, inventory)
  if (!raw || !current.length) return { target: stored.target, known: false }
  const branch = ctx.memory.early?.mine?.branch
  const keep = branch?.plan ? constructionKeep(ctx, branch, branch.request?.layer ?? 'upper') : RETAIN
  const cargo = bankableAll(inventory, { worn: ctx.runtime.armor?.(), keep }).map(row => ({ ...row, fingerprint: raw[row.slot]?.fingerprint }))
  const scope = `${liveScope(ctx)}:${key(state.origin)}:${state.visit?.startedAt ?? 'bootstrap'}:${current.length}`
  let cache = ctx.shared.waterguardCapacity
  if (cache?.scope !== scope) cache = ctx.shared.waterguardCapacity = { scope, seen: new Map(), signatures: new Map(), times: new Map(), failures: new Map() }
  cache.failures ??= new Map()
  const memory = ctx.shared.playerChestMemory
  for (const pair of current) {
    const position = key(pair[0].position), latest = latestMemory(memory, pair), at = latest?.at ?? 0
    if (cache.seen.has(position) && (at > (cache.times.get(position) ?? 0) || observation(latest?.rows) !== cache.signatures.get(position))) cache.seen.delete(position)
  }
  const missing = current.find(pair => {
    const pairKey = key(pair[0].position)
    return !cache.seen.has(pairKey) && (cache.failures.get(pairKey) ?? 0) < MAX_OBSERVE_TRIES
  })
  if (missing) {
    const pairKey = key(missing[0].position)
    const recordFailure = why => {
      const tries = (cache.failures.get(pairKey) ?? 0) + 1
      cache.failures.set(pairKey, tries)
      if (tries >= MAX_OBSERVE_TRIES) ctx.log?.(`水守の倉庫: 収納 (${pairKey}) の54枠確認が ${tries} 回続けて完了しなかったため、この確認周回では見送ります (${why})`)
    }
    if (!await reach(ctx, state) || ctx.cancelled()) {
      if (!ctx.cancelled()) recordFailure('reach')
      return { target: stored.target, observing: true }
    }
    const walk = createOpenStand({ getBlock: ctx.getBlock, getFeet: ctx.getFeet, walk: ctx.hands.walk })
    const containers = createContainerPorts({ operations: cargoOperations(ctx.operations), getInventory: () => typeof ctx.getInventory === 'function' ? ctx.getInventory() : ctx.runtime.inventory(), getBlock: ctx.getBlock, getFeet: ctx.getFeet,
      disposed: ctx.cancelled, memory: ctx.shared.playerChestMemory ??= { seen: new Map() }, ...(ctx.sleep ? { sleep: ctx.sleep, now: ctx.now } : {}) })
    // Either half of a verified large chest opens the same 54-slot window: fall back to the mate when one half's
    // sightline is obstructed (e.g. dirt in front of pair[8][0], live 2026-12-04 17:37-17:57 JST).
    const halves = [
      { target: missing[0].position, mate: missing[1].position },
      { target: missing[1].position, mate: missing[0].position }
    ]
    let lastWhy = 'stand_unreached'
    for (const { target, mate } of halves) {
      if (ctx.cancelled()) return { target: stored.target, observing: true }
      if (!await walk.go(target, ctx.cancelled)) { lastWhy = 'stand_unreached'; continue }
      const receipt = await containers.inspect(target, { aborted: ctx.cancelled })
      const rows = containers.contents(target)
      if (ctx.cancelled()) return { target: stored.target, observing: true }
      if (receipt?.status === 'completed' && receipt.evidence?.slotCount === 54 && knownChest(rows) &&
        same(ctx.house.chestPair(target), mate) && same(ctx.house.chestPair(mate), target)) {
        cache.seen.set(pairKey, rows)
        cache.signatures.set(pairKey, observation(rows))
        cache.times.set(pairKey, ctx.shared.playerChestMemory?.at?.get(key(target)) ?? 0)
        cache.failures.delete(pairKey)
        return { target: stored.target, observing: true }
      }
      lastWhy = receipt?.code ?? receipt?.status ?? 'pair_unconfirmed'
    }
    recordFailure(lastWhy)
    return { target: stored.target, observing: true }
  }
  const observed = current.map(pair => cache.seen.get(key(pair[0].position)))
  if (observed.some(rows => !rows)) return { target: stored.target, known: false, urgent: stored.urgent === true }
  return decideGrowth(state, observed, cargo, { verified: current.length })
}

module.exports = { capacity, decideGrowth, storageBudget, expansionHold, MILESTONES, NEXT_RETURN_SLOTS }
