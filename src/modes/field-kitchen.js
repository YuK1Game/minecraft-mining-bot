'use strict'

// Raw meat and fish are cooked where the Bot stands when the house is far.
//
// With a registered house the food step cooked at the house's furnace only. The nether kit's food is fished from the
// pond beside the overworld gate, 185 m from the house: every batch of six was a walk home and back, and the one of
// 20:55 JST ended in a pond for an hour (live 2026-12-09, bag 36/36, 「DIG_START_FAILED: 持ち物が満杯です。」).
// - Farther than FAR_M from the house the batch is cooked in the furnace this module set down before, when it still
//   stands within KEPT_M, else in a furnace within eight blocks, or in the one carried or made of eight cobblestone
//   and set down by the supplies' own rule (dragon-supplies.js `station`, which leaves the house's yard to the
//   house's furnace). While raw food is left in the bag the furnace stays for the next batch (shared.fieldKitchen,
//   kept over restarts); after the batch that uses it up the furnace is taken back into the bag (`takeBack`).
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

// The furnace of a finished batch is taken back (player-workstations: an empty furnace of the Bot's own comes off
// with a pickaxe). Left standing "for the next batch" it was not come back to: the next fish was caught and the next
// cow struck twenty metres on, a walk to the kept one was refused, and another was made of eight cobblestone. Live
// 2026-12-10 10:49-10:55 JST three furnaces in six minutes, at (15464, 73, 11654), (15448, 66, 11657) and
// (15432, 63, 11641), five standing in all; the cobblestone went 57 → 31 and the kit sent the Bot to the mine for more.
async function takeBack (ctx, at) {
  let out = null
  try { out = await ctx.operations?.playerWorkstations?.recoverAt?.(at) } catch { out = null }
  if (out?.phase !== 'completed') return false
  delete ctx.shared.fieldKitchen
  ctx.log?.(`プレイヤーモード: 焼き終えたため、かまど (${at.x}, ${at.y}, ${at.z}) を持ち物に戻しました（次は焼く場所で置き直します）`)
  return true
}

// A field cook should not leave for a distant mine while a smaller batch can be cooked here.
// Keep the existing first-stack rule, including the mixed-log craft before asking for more wood.
function planBatch (ctx, items, amount) {
  const { cookFuel, fuelWanted } = require('./cook-fuel')
  const fuel = cookFuel(items, amount)
  if (fuel) return { amount, fuel }
  const lack = fuelWanted(items, amount, ctx)
  if (lack.name !== 'planks') {
    for (let n = amount - 1; n > 0; n--) {
      const some = cookFuel(items, n)
      if (some) return { amount: n, fuel: some }
    }
  }
  return { amount, lack }
}

// A normal, nearby chest still comes before a tree. Use the gathering's received, exposed,
// unprotected and non-resting logs, not the presence of an ore somewhere under the ground.
// 2026-12-14 22:31 JST: after one field cook, food 0/6 ← coal 0/3 meant a 2.7 km walk.
function fieldSupply (ctx, lack) {
  if (lack.name === 'planks') return lack
  const feet = ctx.getFeet(), now = (ctx.now ?? Date.now)()
  const { nextStored } = require('./dragon-stored-items')
  const homeShut = require('./house/door-button-need').behindShutDoor(ctx)
  const nearby = name => nextStored(ctx.shared, name, feet, 1, { now, homeShut })
  if (nearby('coal')) return lack
  for (const name of ['charcoal', 'planks', 'log']) {
    if (nearby(name)) return { name, count: 1 }
  }
  if (lack.name === 'coal' && feet && ctx.getBlock && !require('./gather-spent-place').knownSpent(ctx.shared, 'log', feet, now)) {
    const { isFluid } = require('../actions/obsidian-mining-safety')
    const dry = ({ x, y, z }) => {
      const log = ctx.getBlock(x, y, z)
      if (log?.known !== true || log.extra?.length || !/_log$/.test(log.name) || y < Math.floor(feet.y) - 1) return false
      return [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]].every(([dx, dy, dz]) => {
        const next = ctx.getBlock(x + dx, y + dy, z + dz)
        return next?.known === true && !isFluid(next)
      })
    }
    // The gathering itself attempts at most its six closest logs and still owns every action check.
    if (require('./dragon-supply-gather').inView(ctx, 'log').slice(0, 6).some(dry)) return { name: 'log', count: 1 }
  }
  return lack
}

// One look: { cooked, moving, reason }. With no fuel, only check a lit furnace already in reach;
// null means there was no confirmed heat to use, so the caller should get fuel as usual.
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
  if (!fuel) {
    const block = kept && ctx.getBlock?.(kept.x, kept.y, kept.z)
    if (block?.known !== true || block.name !== 'minecraft:lit_furnace' || block.extra?.length || !ctx.operations?.furnace?.snapshot ||
        !createOpenStand({ getBlock: ctx.getBlock, getFeet: ctx.getFeet }).here(kept)) return null
    at = kept
  } else if (kept && feet && Math.hypot(kept.x + 0.5 - feet.x, kept.z + 0.5 - feet.z) <= KEPT_M && isFurnace(kept)) {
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
  const cooked = await house.smelt(at, raw.name, amount, fuel?.name, fuel?.count, raw.name.replace('minecraft:', 'minecraft:cooked_'), { heatOnly: !fuel })
  if (!fuel && !cooked && !house.smeltNeed()) return null
  delete shared.fieldKitchenWait
  if (cooked > 0) {
    delete shared.fieldKitchenMiss
    // The batch that leaves no raw food in the bag is the last here: the furnace comes back into the bag.
    if ((raw.count ?? Infinity) - cooked <= 0) await takeBack(ctx, at)
    return { cooked, moving: false, reason: null }
  }
  return ctx.cancelled() ? { cooked: 0, moving: true, reason: null } : missed(house.why?.() ?? '焼いた肉が増えません')
}

module.exports = { away, open, planBatch, fieldSupply, cookHere, FAR_M, KEPT_M, MISSES, REST_MS, WAIT_MS }
