'use strict'

const model = require('./waterguard-blueprint')
const { mainReceived } = require('../chest-pack')
const AIR = /^minecraft:(?:air|cave_air|void_air)$/
const inventory = ctx => {
  if (ctx.shared.inventoryUncertain || typeof ctx.runtime.mainSlot === 'function' && !mainReceived(slot => ctx.runtime.mainSlot(slot))) return null
  return typeof ctx.getInventory === 'function' ? ctx.getInventory() : ctx.runtime.inventory()
}
const counts = inv => Object.fromEntries((inv?.items ?? []).filter(row => row.count > 0).reduce((out, row) => out.set(row.name, (out.get(row.name) ?? 0) + row.count), new Map()))
const liveScope = ctx => {
  const raw = ctx.runtime.mineState?.() ?? ctx.runtime.raw(), life = ctx.runtime.host?.()?.getLife?.() ?? raw.lifecycle ?? raw
  return JSON.stringify([raw.profile, raw.realm?.id, raw.dimension, raw.connectionId, raw.startedAt, String(raw.runtimeEntityId), life.deathId])
}
const save = async ctx => !ctx.cancelled() && typeof ctx.saveMine === 'function' && await ctx.saveMine() === true && !ctx.cancelled()

function achieved (ctx, pending, prepared) {
  const block = ctx.getBlock(pending.position.x, pending.position.y, pending.position.z)
  if (pending.action === 'refill') return block?.known === true && !block.extra?.length && (AIR.test(block.name ?? '') || /^minecraft:(?:flowing_)?water$/.test(block.name ?? ''))
  if (pending.action === 'toggle') {
    const property = block?.name === 'minecraft:stone_button' ? 'button_pressed_bit' : 'open_bit'
    return block?.known === true && [pending.open, Number(pending.open)].includes(block.properties?.[property])
  }
  const step = prepared.byId.get(pending.stepId)
  if (pending.action === 'remove') return step?.kind === 'remove' && require('./waterguard-remove').removalReceived(step, ctx.getBlock)
  if (step) return model.standing(step, ctx.getBlock)
  return pending.action === 'place' && pending.stepId.startsWith('ground:') && block?.known === true && block.name === pending.item && !block.extra?.length
}

async function reconcile (ctx, state, prepared) {
  const pending = state.pending
  if (!pending) return true
  const inv = inventory(ctx)
  if (inv?.known !== true || inv.uncertain || ctx.cancelled()) return false
  const held = counts(inv), before = pending.inventory
  const complete = achieved(ctx, pending, prepared)
  const bucket = pending.action === 'refill' || pending.action === 'waterlog'
  const used = pending.action === 'refill' ? 'minecraft:bucket' : pending.item
  const gained = pending.action === 'refill' ? 'minecraft:water_bucket' : 'minecraft:bucket'
  const consumed = bucket ? (held[used] ?? 0) === (before[used] ?? 0) - 1 && (held[gained] ?? 0) === (before[gained] ?? 0) + 1
    : ['toggle', 'remove'].includes(pending.action) || (held[used] ?? 0) === (before[used] ?? 0) - 1
  // On the same live connection, only the requested received result plus the
  // inventory conversion reconciles a timed-out transaction. Air alone does
  // not prove a queued transaction was rejected.
  if (complete && consumed) {
    if (pending.action === 'refill') require('./waterguard-water-ready').recordWaterCheck(ctx, state, {
      status: 'completed', serverConfirmed: true, stepId: pending.stepId, action: pending.action, position: pending.position, scope: pending.scope
    })
    delete state.pending
    state.lastReceipt = { stepId: pending.stepId, action: pending.action, reconciled: true, ...(pending.action === 'place' && pending.scope === liveScope(ctx) ? { placed: true } : {}) }
    return save(ctx)
  }
  // On the same connection twenty seconds is past the 8s interaction timeout and any late server reply: the received
  // cell decides. A 90s wait tripped the 60s standstill detector on every unanswered waterlog and froze the build
  // (live 2026-12-04 04:26 JST).
  const age = (ctx.now ?? Date.now)() - Number(pending.at ?? 0)
  if (pending.scope === liveScope(ctx) && age > 20000 && pending.position && ctx.getBlock(pending.position.x, pending.position.y, pending.position.z)?.known === true) {
    delete state.pending
    // A matching cell can be left alone on the next survey, but without
    // the item delta it cannot authorize removing it as our own work.
    state.lastReceipt = { stepId: pending.stepId, action: pending.action, revalidated: true, completed: false, standing: complete }
    return save(ctx)
  }
  // A new connection/life cannot carry an old queued packet. Re-observe the
  // exact footprint and all main slots before discarding that old intention.
  if (pending.scope !== liveScope(ctx)) {
    const step = prepared.byId.get(pending.stepId), cells = step?.cells ?? [pending.position]
    if (!cells.every(p => ctx.getBlock(p.x, p.y, p.z)?.known === true)) return false
    if (complete || pending.action === 'remove' && step?.expectedCells.every(c => model.matchesCell(c, ctx.getBlock(c.position.x, c.position.y, c.position.z), { ignoreOpen: true })) || cells.every(p => { const b = ctx.getBlock(p.x, p.y, p.z); return AIR.test(b.name ?? '') && !b.extra?.length }) || bucket && ctx.getBlock(pending.position.x, pending.position.y, pending.position.z)?.known === true) {
      delete state.pending
      state.lastReceipt = { stepId: pending.stepId, action: pending.action, revalidated: true }
      return save(ctx)
    }
  }
  return false
}

function journal (ctx, state, prepared) {
  return {
    reconcile: () => reconcile(ctx, state, prepared),
    beforeAction: async info => {
      if (state.pending && !await reconcile(ctx, state, prepared)) return false
      const inv = inventory(ctx)
      if (inv?.known !== true || inv.uncertain || ctx.cancelled()) return false
      state.pending = { action: info.action, stepId: info.stepId, position: { ...info.position }, item: info.item ?? null,
        ...(typeof info.open === 'boolean' ? { open: info.open } : {}), inventory: counts(inv), scope: liveScope(ctx), at: (ctx.now ?? Date.now)() }
      return save(ctx)
    },
    afterAction: async receipt => {
      if (receipt?.status === 'completed' && receipt.serverConfirmed === true) {
        require('./waterguard-water-ready').recordWaterCheck(ctx, state, receipt)
        state.lastReceipt = { stepId: receipt.stepId, serverConfirmed: true,
          ...(state.pending?.action === 'place' && state.pending.stepId === receipt.stepId && state.pending.scope === liveScope(ctx) && !receipt.alreadyDone ? { placed: true } : {}) }
        delete state.pending
        return save(ctx)
      }
      if (receipt?.retrySafe === true) { delete state.pending; return save(ctx) }
      return !state.pending
    }
  }
}

module.exports = { journal, reconcile, achieved, counts, liveScope }
