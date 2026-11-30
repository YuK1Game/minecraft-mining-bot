'use strict'

const model = require('./waterguard-blueprint')
const { liveScope } = require('./waterguard-journal')
const { renewableWaterSource } = require('./waterguard-place')
const { accessLayout, doorState, waterguardRoom } = require('./waterguard-access')
const { standable } = require('./waterguard-placement-plan')
const same = (a, b) => !!a && !!b && ['x', 'y', 'z'].every(axis => a[axis] === b[axis])
const valid = p => p && ['x', 'y', 'z'].every(axis => Number.isSafeInteger(p[axis]))
const inventory = ctx => ctx.shared?.inventoryUncertain ? null : typeof ctx.getInventory === 'function' ? ctx.getInventory() : ctx.runtime?.inventory?.()
const known = inv => inv?.known === true && inv.uncertain !== true && Array.isArray(inv.items)
const held = (inv, name) => (inv?.items ?? []).filter(row => row.name === `minecraft:${name}` && row.slot >= 0 && row.slot < 36 && row.count > 0).reduce((sum, row) => sum + row.count, 0)
const wait = (code, reason) => ({ done: false, code, reason })

function recordWaterCheck (ctx, state, out) {
  const upgrade = state.starter?.upgrade, source = upgrade?.waterSource
  const refill = out?.stepId === 'upgrade:refill' && out.action === 'refill'
  const carried = out?.stepId === 'upgrade:water-source' && out.action === 'source-check'
  const inv = inventory(ctx)
  if (!upgrade || !(refill || carried) || out.status !== 'completed' || out.serverConfirmed !== true || out.alreadyDone ||
      out.scope !== liveScope(ctx) || !valid(source) || !same(source, out.position) || !known(inv) || held(inv, 'water_bucket') < 1) return false
  if (carried && (out.positionConfirmed !== true || !renewableWaterSource(ctx.getBlock, source))) return false
  upgrade.waterProof = { version: 1, scope: out.scope, source: { ...source }, kind: refill ? 'refill' : 'carried_source_trip', at: (ctx.now ?? Date.now)() }
  return true
}

// No partition opens on a distant source in the terrain cache. First go
// there through the real starter door, fill the carried bucket, and get
// back inside the still-closed starter. Reconnects require a fresh trip.
function planWaterCheck (ctx, state, phase) {
  const upgrade = state.starter?.upgrade, source = upgrade?.waterSource, inv = inventory(ctx)
  if (!known(inv)) return wait('WATERGUARD_WATER_INVENTORY_UNKNOWN', '補水前のバケツの受信済み所持数を確認しています。')
  const feet = ctx.getFeet?.()
  if (!feet || !['x', 'y', 'z'].every(axis => Number.isFinite(feet[axis]))) return wait('WATERGUARD_WATER_POSITION_UNKNOWN', '水源へ向かう現在位置の受信を確認しています。')
  // A source too far to be received from here is gone to, not waited for: the refill below travels to it and reads it
  // there (waterguard-place.js useAt). Waiting at the base for the terrain of a place 64 m off held the expansion on
  // 「補水後も再利用できる水源の受信状態を確認しています」 (live 2026-12-01 05:57-06:02 JST).
  const unreceived = valid(source) && ctx.getBlock(source.x, source.y, source.z)?.known !== true
  if (!valid(source) || !unreceived && !renewableWaterSource(ctx.getBlock, source)) return wait('WATERGUARD_WATER_SOURCE_UNCONFIRMED', '補水後も再利用できる水源の受信状態を確認しています。')
  const proof = upgrade.waterProof
  if (proof?.version === 1 && ['refill', 'carried_source_trip'].includes(proof.kind) && proof.scope === liveScope(ctx) && same(proof.source, source) && held(inv, 'water_bucket') > 0) {
    const door = accessLayout(state.origin).outer.step
    if (waterguardRoom(state.origin, feet) && standable(ctx.getBlock, feet) && doorState(ctx.getBlock, door) === 'closed') return { done: true }
    return { ...wait('WATERGUARD_WATER_RETURN', '水源を確認したバケツを持って、閉じた仮拠点へ戻っています。'), returnHome: true }
  }
  const probe = (kind, id) => ({ id, kind, item: 'bucket', nativeItem: 'minecraft:bucket', position: { ...source }, cells: [{ ...source }], expectedCells: [], dependencies: [], origin: state.origin })
  if (held(inv, 'bucket') > 0) return { done: false, probeStep: probe('refill', 'upgrade:refill') }
  if (held(inv, 'water_bucket') < 1) return wait('WATERGUARD_BUCKET_MISSING', '拡張用のバケツの受信を確認しています。')
  const full = phase.full
  const outside = step => step.local.x < 1 || step.local.x > 12 || step.local.z < 7 || step.local.z > 11
  const floor = full.waterlogging.filter(step => step.group === 'floor_and_bridge' && outside(step) && !model.standing(step, ctx.getBlock) &&
    step.expectedCells.every(cell => cell.shape === 'slab' && cell.state.half === 'upper' && model.waterState(ctx.getBlock(cell.position.x, cell.position.y, cell.position.z)) === 'dry'))
    .sort((a, b) => Math.hypot(a.position.x - feet.x, a.position.z - feet.z) - Math.hypot(b.position.x - feet.x, b.position.z - feet.z))
    .find(step => model.ready(step, ctx.getBlock, { prepared: full }))
  if (floor) return { done: false, probeStep: floor }
  // If previous trips already waterlogged every safe outside floor cell,
  // do not spill water or require a second iron bucket. The existing full
  // bucket plus a fresh, server-confirmed walk to this renewable source
  // and home establishes the supply route without another conversion.
  return { done: false, probeStep: probe('source-check', 'upgrade:water-source') }
}

module.exports = { planWaterCheck, recordWaterCheck }
