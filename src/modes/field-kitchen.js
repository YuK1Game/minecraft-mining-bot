'use strict'

// Raw meat and fish are cooked where the Bot stands when the house is far.
//
// With a registered house the food step cooked at the house's furnace only. The nether kit's food is fished from the
// pond beside the overworld gate, 185 m from the house: every batch of six was a walk home and back, and the one of
// 20:55 JST ended in a pond for an hour (live 2026-12-09, bag 36/36, 「DIG_START_FAILED: 持ち物が満杯です。」).
// - Farther than FAR_M from the house the batch is cooked in the furnace this module set down before, when it still
//   stands within KEPT_M, else in a furnace within eight blocks, or in the one carried or made of eight cobblestone
//   and set down by the supplies' own rule (dragon-supplies.js `station`, which leaves the house's yard to the
//   house's furnace). The furnace stays standing for the next batch (shared.fieldKitchen, kept over restarts).
// - Every wait has an end: WAIT_MS of this step's own time without a furnace to open, or MISSES cooks that gained
//   nothing within REST_MS, and the way home is the way again for REST_MS.
const { createOpenStand } = require('./open-stand')

const FAR_M = 64, KEPT_M = 32, MISSES = 3, REST_MS = 10 * 60000, WAIT_MS = 3 * 60000, GAP_MS = 30000
const FURNACE = /^minecraft:(?:lit_)?furnace$/

const away = (feet, origin) => !!feet && !!origin && Math.hypot(feet.x - origin.x - 8, feet.z - origin.z - 8) > FAR_M
function open (shared, now = Date.now()) {
  const miss = shared?.fieldKitchenMiss
  return !(miss && miss.count >= MISSES && now - miss.at < REST_MS)
}

// One look: { cooked, moving, reason }. `house`: house-ports.js (smelt, why).
async function cookHere (ctx, { raw, amount, fuel, house }) {
  const shared = ctx.shared, now = (ctx.now ?? Date.now)()
  const rest = why => { shared.fieldKitchenMiss = { count: MISSES, at: now }; delete shared.fieldKitchenWait; ctx.log?.(`プレイヤーモード: 今いる場所では焼けないため（${why}）、10 分は本拠点のかまどへ運びます`); return { cooked: 0, moving: false, reason: why } }
  const missed = why => {
    const last = shared.fieldKitchenMiss, count = last && now - last.at < REST_MS ? last.count + 1 : 1
    if (count >= MISSES) return rest(why)
    shared.fieldKitchenMiss = { count, at: now }
    return { cooked: 0, moving: false, reason: why }
  }
  // This step's own time without a furnace to open (30 s a gap at most).
  const waited = () => { const w = shared.fieldKitchenWait ??= { ms: 0, last: now }; w.ms += Math.min(GAP_MS, Math.max(0, now - w.last)); w.last = now; return w.ms }
  const feet = ctx.getFeet?.()
  const isFurnace = at => { const b = at && ctx.getBlock(at.x, at.y, at.z); return b?.known === true && FURNACE.test(b.name ?? '') }
  let at = null
  const kept = shared.fieldKitchen?.at
  if (kept && feet && Math.hypot(kept.x + 0.5 - feet.x, kept.z + 0.5 - feet.z) <= KEPT_M && isFurnace(kept)) {
    const stand = createOpenStand({ getBlock: ctx.getBlock, getFeet: ctx.getFeet, walk: to => ctx.hands.walk(to) })
    if (stand.here(kept) || await stand.go(kept, ctx.cancelled)) at = kept
    if (ctx.cancelled()) return { cooked: 0, moving: true, reason: null }
  }
  if (!at) {
    at = await ctx.supplies.station('furnace')
    if (ctx.cancelled()) return { cooked: 0, moving: true, reason: null }
    if (!at) return waited() > WAIT_MS ? rest('かまどを置いて開けるまでに 3 分かかりました') : { cooked: 0, moving: true, reason: null }
    if (!kept || kept.x !== at.x || kept.y !== at.y || kept.z !== at.z) {
      shared.fieldKitchen = { at: { x: at.x, y: at.y, z: at.z } }
      ctx.log?.(`プレイヤーモード: 本拠点から離れているため、ここのかまど (${at.x}, ${at.y}, ${at.z}) で焼きます（焼くたびに家へ戻りません）`)
    }
  }
  delete shared.fieldKitchenWait
  const cooked = await house.smelt(at, raw.name, amount, fuel?.name, fuel?.count, raw.name.replace('minecraft:', 'minecraft:cooked_'))
  if (cooked > 0) { delete shared.fieldKitchenMiss; return { cooked, moving: false, reason: null } }
  return ctx.cancelled() ? { cooked: 0, moving: true, reason: null } : missed(house.why?.() ?? '焼いた肉が増えません')
}

module.exports = { away, open, cookHere, FAR_M, KEPT_M, MISSES, REST_MS, WAIT_MS }
