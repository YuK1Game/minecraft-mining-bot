'use strict'

// A surface trip to the stronghold must not become a trip back to the mine for one occupied slot.
// Only common rubble allowed by BOTH the normal discard policy and the stage/supply reserves can go.
const { occupied } = require('../mining/mine-carry')
const { spare } = require('../nether/trip-room')
const { throwable, discardJunk } = require('../player-discard')
const { air, floor, cell } = require('../dragon-stronghold-navigation')
const { wet } = require('../player-water')
const { terrainHazard } = require('../../common/terrain-hazards')
const RUBBLE = /^minecraft:(?:leaf_litter|andesite|diorite|granite|tuff|calcite|cobbled_deepslate|deepslate|stone|cobblestone|dirt|netherrack|basalt|smooth_basalt|blackstone)$/

function onSurfaceTrip (record, feet) {
  const s = record?.stronghold
  if (record?.stage !== 'stronghold' || !s?.departed || record.recovery || record.lootRecovery || s.portal) return false
  if (s.surface) return !!s.resumeSurface && !!feet && Math.hypot(feet.x - s.surface.x, feet.z - s.surface.z) > 24
  return true
}

function candidates (ctx, inventory) {
  const need = (occupied(inventory) ?? 0) - 34
  if (need <= 0) return []
  const slots = new Set(throwable(inventory).map(stack => stack.slot))
  return spare(ctx, inventory).filter(row => RUBBLE.test(row.name) && slots.has(row.slot)).slice(0, need)
}

async function makeRoom (ctx, threatened) {
  const inventory = () => ctx.shared.inventoryUncertain ? null : ctx.runtime.inventory()
  const now = ctx.now ?? Date.now
  if ((occupied(inventory()) ?? 0) <= 34 || now() < (ctx.shared.strongholdRoomAt ?? 0)) return null
  const skip = reason => {
    ctx.log?.('要塞遠征: ' + reason + '。持ち物を残して現地で続けます。')
    ctx.shared.strongholdRoomAt = now() + 60000
    return null
  }
  const secure = p => {
    if (!p || ![p.x, p.y, p.z].every(Number.isFinite) || wet(ctx.getBlock, p)) return false
    const { x, y, z } = cell(p)
    const below = ctx.getBlock(x, y - 1, z)
    return floor(below) && !terrainHazard(below, { dripstone: 'pointed' }) && air(ctx.getBlock(x, y, z)) && air(ctx.getBlock(x, y + 1, z))
  }
  // getFeet() is the working pose and may only be a predicted walk. Require
  // safe terrain at the received feet and agreement about the standing cell.
  const safeFeet = () => {
    if (ctx.cancelled() || threatened()) return null
    const raw = ctx.runtime.raw()
    if (raw?.dimension !== 'overworld' || !raw.position || !raw.positionSource || raw.positionSource === 'client_prediction' ||
        raw.dead || raw.isDead || raw.spawnPending) return null
    const received = { ...raw.position, y: raw.position.y - 1.62 }
    const working = ctx.getFeet()
    if (!secure(received) || !secure(working)) return null
    const a = cell(received), b = cell(working)
    return a.x === b.x && a.y === b.y && a.z === b.z ? received : null
  }
  const start = safeFeet()
  if (!ctx.walk || !ctx.cells || !ctx.operations?.inventory?.discard || !start) return skip('安全な陸上での整理を見送りました')
  if (!candidates(ctx, inventory()).length) return skip('予約品と装備を除くと捨てられる不要品がありません')
  const count = await discardJunk({
    shared: ctx.shared, now, getFeet: safeFeet, getInventory: inventory, pick: bag => safeFeet() ? candidates(ctx, bag) : [],
    walk: target => !!safeFeet() && secure(target) && ctx.walk(target), cells: ctx.cells,
    drop: async (slot, amount) => {
      const at = safeFeet()
      if (!at || Math.hypot(at.x - start.x, at.z - start.z) < 3) return null
      // Use the owner-guarded operation once: storage retries could throw a
      // replacement stack after cancellation or an inventory change.
      const result = await ctx.operations.inventory.discard(slot, amount)
      return result?.serverConfirmed === true ? result : null
    }
  })
  if (!count) return skip('安全な場所での整理を確認できません')
  return { phase: 'waiting', reason: '要塞への出発前に、不要品を ' + count + ' 枠整理しました。' }
}

module.exports = { onSurfaceTrip, makeRoom }
