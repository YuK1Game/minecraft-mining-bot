'use strict'

// A surface trip to the stronghold must not become a trip back to the mine for one occupied slot.
// Only common rubble and junk drops allowed by BOTH discard policies can go.
const { occupied } = require('../mining/mine-carry')
const { spare } = require('../nether/trip-room')
const { throwable, leftovers, discardJunk } = require('../player-discard')
const { count } = require('../dragon-supply-kit')
const { air, floor, cell } = require('../dragon-stronghold-navigation')
const { wet } = require('../player-water')
const { terrainHazard } = require('../../common/terrain-hazards')
const { observedScope } = require('../../movement/server-position-verifier')
const { receipt, dryVolume } = require('./stand-receipt')
const RUBBLE = /^minecraft:(?:leaf_litter|andesite|diorite|granite|tuff|calcite|cobbled_deepslate|deepslate|stone|cobblestone|dirt|netherrack|basalt|smooth_basalt|blackstone)$/

function onSurfaceTrip (record, feet) {
  const s = record?.stronghold
  if (record?.stage !== 'stronghold' || !s?.departed || record.recovery || record.lootRecovery || s.portal) return false
  if (s.surface) return !!s.resumeSurface && !!feet && Math.hypot(feet.x - s.surface.x, feet.z - s.surface.z) > 24
  return true
}

// Receiving the frames switches the objective to a local descent. The
// home store is still thousands of blocks away. Keep pending returns and
// recovery separate, and use the same field pack limits near the portal.
function atSite (record, feet, home) {
  const s = record?.stronghold, p = s?.portal
  const visit = record?.stage === 'stronghold' && !s?.prepared || record?.stage === 'end' && s?.prepared && s.spawnAt && !record.end?.returnAttempt
  return !!visit && !!s?.departed && !!s.kitReady && !record.recovery &&
    !record.lootRecovery && !!feet && !!home && !!p && [p.x, p.y, p.z].every(Number.isSafeInteger) &&
    Math.hypot(feet.x - p.x, feet.z - p.z) <= 128 && Math.hypot(feet.x - home.x, feet.z - home.z) > 160
}

// The already packed expedition spent meals crossing the ocean. Check
// the field minimum at the activated gate, with the outpost actually set.
// No surface supply run belongs to this check inside the portal room.
function outpost (ctx) {
  const s = ctx.memory?.stronghold, feet = ctx.getFeet?.()
  if (!s?.spawnAt || !s.bed || !s.portal || !atSite(ctx.memory, feet, ctx.shared.playerHouse?.origin) ||
      ctx.runtime.raw()?.dimension !== 'overworld' || Math.hypot(feet.x - s.portal.x, feet.y - s.portal.y, feet.z - s.portal.z) > 10 ||
      !ctx.getBlock || !(ctx.operations.food?.snapshot?.()?.hunger >= 18)) return false
  const bed = ctx.getBlock(s.bed.x, s.bed.y, s.bed.z)
  return bed?.known === true && bed.name === 'minecraft:bed' && require('../dragon-stronghold-navigation').active(ctx.getBlock, s.portal)
}

function candidates (ctx, inventory) {
  const need = (occupied(inventory) ?? 0) - 34
  if (need <= 0) return []
  const slots = new Set(throwable(inventory).map(stack => stack.slot))
  const permitted = spare(ctx, inventory)
  const normal = permitted.filter(row => (RUBBLE.test(row.name) || /^minecraft:(?:rotten_flesh|spider_eye)$/.test(row.name)) && slots.has(row.slot)).slice(0, need)
  if (normal.length || need !== 2) return normal
  // At 36 slots even mining a single gravel is refused. Use the normal
  // full-bag fallback on the expedition's surplus, once, away from storage.
  const feet = ctx.getFeet()
  if (!feet || ctx.storage?.canMakeChest?.() || count('chest', inventory.items) ||
      count('planks', inventory.items) + 4 * count('log', inventory.items) >= 16 ||
      require('../player-storage').chestsNear(ctx.getBlock, feet, 5).length) return []
  return leftovers({ ...inventory, items: permitted.filter(row => !/_wool$|:arrow$/.test(row.name)) })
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
  let proof = null
  const owner = observedScope(ctx.runtime.mineState?.())
  const safeFeet = () => {
    if (ctx.cancelled() || threatened()) return null
    if (owner && observedScope(ctx.runtime.mineState()) !== owner) return null
    if (proof?.valid() && dryVolume(proof.feet, secure, ctx.getBlock)) return proof.feet
    const raw = ctx.runtime.raw()
    if (raw?.dimension !== 'overworld' || !raw.position || !raw.positionSource || raw.positionSource === 'client_prediction' ||
        raw.dead || raw.isDead || raw.spawnPending) return null
    const received = { ...raw.position, y: raw.position.y - 1.62 }
    const working = ctx.getFeet()
    if (!secure(received) || !secure(working)) return null
    const a = cell(received), b = cell(working)
    return a.x === b.x && a.y === b.y && a.z === b.z ? received : null
  }
  const checkStand = async () => {
    proof = null
    const here = safeFeet()
    if (here || ctx.cancelled() || threatened() || !owner || ctx.runtime.raw()?.dimension !== 'overworld' ||
        !dryVolume(ctx.getFeet(), secure, ctx.getBlock)) return here
    proof = await receipt(ctx, owner, { radius: 0.12, operationId: 'stronghold_pack' })
    return safeFeet()
  }
  const start = await checkStand()
  const startMargin = proof ? 0.12 : 0
  if (!ctx.walk || !ctx.cells || !ctx.operations?.inventory?.discard || !start) return skip('安全な陸上での整理を見送りました')
  if (!candidates(ctx, inventory()).length) return skip('予約品と装備を除くと捨てられる不要品がありません')
  const site = require('./stair-room')
  const count = await discardJunk({
    shared: ctx.shared, now, getFeet: safeFeet, getInventory: inventory, pick: bag => safeFeet() ? candidates(ctx, bag) : [],
    walk: async target => {
      if (!safeFeet() || !secure(target) || !await ctx.walk(target)) return false
      return !!await checkStand()
    }, cells: () => site.localCells(ctx, start),
    dig: site.sideDig(ctx, start, owner, threatened, safeFeet, checkStand),
    drop: async (slot, amount) => {
      const at = safeFeet()
      if (!at || Math.hypot(at.x - start.x, at.z - start.z) < 3 + startMargin + (proof ? 0.12 : 0)) return null
      // Use the owner-guarded operation once: storage retries could throw a
      // replacement stack after cancellation or an inventory change.
      const result = await ctx.operations.inventory.discard(slot, amount)
      return result?.serverConfirmed === true ? result : null
    }
  })
  if (!count) return skip('安全な場所での整理を確認できません')
  return { phase: 'waiting', reason: '要塞への出発前に、不要品を ' + count + ' 枠整理しました。' }
}

module.exports = { onSurfaceTrip, atSite, outpost, makeRoom }
