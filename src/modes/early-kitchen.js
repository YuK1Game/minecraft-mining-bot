'use strict'

// The furnaces of the base while it is still being built.
//
// Food is cooked "at home", and home was the registered house: until the starter base is finished there was none.
// With its walls, roof, door and three furnaces standing (229 of 233 placements) the Bot at health 11 hunted one
// animal at a time, ate each piece raw where it stood (raw meat is eaten as it is with no house, and below health
// 12 in any case), never reached the hunger at which health comes back, and built nothing for twenty-eight minutes
// (live 2026-11-30 06:39-07:09 JST; user: 「かまどは拠点内のを使えば良いのでは？」).
//
// Here the unfinished base is a kitchen as soon as one of its planned furnaces stands:
// - raw meat is carried to it and cooked there, in the closed base, and the cooked meat is what is eaten;
// - while that kitchen is within NEAR_M, raw meat is kept for it even when the Bot is hurt (raw-meat-keep.js reads
//   `shared.earlyKitchen`), as long as it is not starving;
// - a kitchen the Bot could not get into MISSES times in a row is left for REST_MS: the meat is eaten raw as before.
const starter = require('./house/waterguard-starter-blueprint')
const { createOpenStand } = require('./open-stand')
const { createHousePorts } = require('./house/house-ports')

const NEAR_M = 96, FRESH_MS = 60000, MISSES = 3, REST_MS = 5 * 60000
const FURNACE = /^minecraft:(?:lit_)?furnace$/
const MEAT = /^minecraft:(beef|porkchop|chicken|rabbit|mutton|salmon|cod)$/

// The kitchen of a Bot with no registered house: { origin, state, furnaces } or null.
function earlyKitchen (ctx) {
  if (ctx.shared?.playerHouse?.origin) return null
  const state = ctx.memory?.early?.waterguard, origin = state?.origin
  if (!origin || !starter.isStarter(origin)) return null
  let steps = []
  try { steps = starter.plan(origin).placements.filter(step => /furnace$/.test(step.nativeItem ?? '')) } catch { return null }
  const furnaces = steps.map(step => step.position).filter(at => { const b = ctx.getBlock(at.x, at.y, at.z); return b?.known === true && FURNACE.test(b.name ?? '') })
  return furnaces.length ? { origin, state, furnaces } : null
}

const far = (feet, origin) => Math.hypot(feet.x - origin.x - 8, feet.z - origin.z - 8)

// Said on every look of the food step: whether raw meat is kept for this kitchen now (raw-meat-keep.js). `kitchen` is
// the base being built, or `{ origin }` of the registered house, whose own way home and cook the food step keeps.
function noteKitchen (ctx, kitchen, { now = ctx.now ?? Date.now } = {}) {
  const feet = ctx.getFeet?.(), miss = ctx.shared.earlyKitchenMiss
  const resting = miss && miss.count >= MISSES && now() - miss.at < REST_MS
  if (!kitchen || !feet || resting || far(feet, kitchen.origin) > NEAR_M) { delete ctx.shared.earlyKitchen; return false }
  ctx.shared.earlyKitchen = { at: now(), origin: { x: kitchen.origin.x, y: kitchen.origin.y, z: kitchen.origin.z } }
  return true
}
const kitchenKeeps = (shared, now = Date.now) => !!shared?.earlyKitchen && now() - Number(shared.earlyKitchen.at) < FRESH_MS

// One look: into the base, to a furnace, and one batch cooked. { cooked, moving, reason }.
async function cookAtKitchen (ctx, kitchen, { raw, amount, fuel, now = ctx.now ?? Date.now }) {
  const missed = why => { const last = ctx.shared.earlyKitchenMiss; ctx.shared.earlyKitchenMiss = { count: last && now() - last.at < REST_MS ? last.count + 1 : 1, at: now() }; return { cooked: 0, moving: false, reason: why } }
  const before = ctx.getFeet()
  const moved = () => { const at = ctx.getFeet(); return !!at && !!before && Math.hypot(at.x - before.x, at.z - before.z) >= 3 }
  let inside = false
  try { inside = await require('./house/waterguard-home').reachWaterguard(ctx, kitchen.state) } catch { inside = false }
  if (ctx.cancelled()) return { cooked: 0, moving: true, reason: null }
  if (!inside) return moved() ? { cooked: 0, moving: true, reason: null } : missed('建設中の拠点の中へ入れません')
  const feet = ctx.getFeet()
  const at = [...kitchen.furnaces].sort((a, b) => Math.hypot(a.x - feet.x, a.z - feet.z) - Math.hypot(b.x - feet.x, b.z - feet.z))[0]
  const stand = createOpenStand({ getBlock: ctx.getBlock, getFeet: ctx.getFeet, walk: to => ctx.hands.walk(to) })
  if (!stand.here(at) && !(await stand.go(at, ctx.cancelled) && !ctx.cancelled())) return ctx.cancelled() ? { cooked: 0, moving: true, reason: null } : missed('拠点のかまどを開けられる足場へ行けません')
  const inventory = () => { const inv = ctx.runtime.inventory(); return inv?.known === true && !inv.uncertain && !ctx.shared?.inventoryUncertain ? inv : null }
  const house = createHousePorts({ operations: ctx.operations, getBlock: ctx.getBlock, getInventory: inventory, disposed: ctx.cancelled, ...(ctx.sleep ? { sleep: ctx.sleep, now: ctx.now } : {}) })
  const cooked = await house.smelt(at, raw.name, amount, fuel?.name, fuel?.count, raw.name.replace('minecraft:', 'minecraft:cooked_'))
  if (cooked > 0) { delete ctx.shared.earlyKitchenMiss; return { cooked, moving: false, reason: null } }
  return ctx.cancelled() ? { cooked: 0, moving: true, reason: null } : missed(house.why?.() ?? '焼いた肉が増えません')
}

module.exports = { earlyKitchen, noteKitchen, kitchenKeeps, cookAtKitchen, MEAT, NEAR_M, MISSES, REST_MS }
