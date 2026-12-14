'use strict'

// Keep the normal home/proven order except for the first emergency food
// attempt on a surface expedition. This is a preference, not a walk permit:
// approach, live cast checks and actual inventory receipts still apply.
const { isFishableWater, isSafeStand, hasCastSight, sureThrow } = require('./fishing-spot')
const { usableRod } = require('./fishing-ready')
const { BATCH } = require('./fishing-batch')
const { SLICE_MS } = require('./fishing-search')
const { driftPath } = require('../player-climb-side')
const { NEAR_M, ARCHER_M } = require('../work-danger')
const { digTool } = require('../dig-tool')
const { occupied } = require('../mining/mine-carry')
const { observedDryStand } = require('../../movement/water-ledges')
const { stationSites, fitsStation } = require('../station-room')
const { placementTopVisible } = require('../../actions/action-access')
const field = require('../field-kitchen')
const { cookFuel } = require('../cook-fuel')
const same = (a, b) => a && b && a.x === b.x && a.y === b.y && a.z === b.z
const MAX_ITEMS = 256
const MAX_READS = 160
const MAX_STEPS = 14
const CLEARANCE = Math.max(NEAR_M, ARCHER_M) + MAX_STEPS
const RECEIVED = new Set(['move_player', 'correct_player_move_prediction', 'server_post_move', 'respawn'])

function fieldWitness (ctx, bag, now, stand = null) {
  // Require a carried furnace, a batch of fuel, room for the catch, and
  // the ordinary means of recovering our own empty furnace afterwards.
  // Leave a use in reserve rather than sending the last tool away for food.
  const { furnace, interactions, playerWorkstations } = ctx.operations
  if (!Array.isArray(bag?.items) || bag.items.length > 36 || bag.items.some(i => !i) ||
      !['snapshot', 'putInput', 'putFuel', 'waitOutput', 'takeOutput'].every(k => typeof furnace?.[k] === 'function') ||
      !interactions?.openFurnace || !interactions?.placeBlock || !playerWorkstations?.recoverAt ||
      !ctx.operations.inventory?.equip || !ctx.supplies?.station) return null
  const slots = occupied(bag)
  if (slots == null || slots > 34) return null
  const held = bag.items.filter(i => Number.isInteger(i.slot) && i.slot >= 0 && i.slot < 36 && i.count > 0)
  if (held.length !== slots || !held.some(usableRod) || !cookFuel(held, BATCH) || !(digTool(held)?.remaining > 0) ||
      !held.some(i => i?.name === 'minecraft:furnace' && i.count > 0)) return null
  const raw = ctx.runtime.raw(), feet = ctx.getFeet(), age = now - Date.parse(raw?.positionUpdatedAt)
  if (!feet || !raw?.position || !RECEIVED.has(raw.positionSource) || raw.positionServerConfirmed === false || raw.onGround === false ||
      raw.phase !== 'spawned' || raw.dimension !== 'overworld' || raw.spawnPending || raw.dead || raw.isDead || raw.lifecycle?.dead || !(raw.health > 12) ||
      !(age >= 0 && age <= 10000) || !(Math.hypot(feet.x - raw.position.x, feet.y + 1.62 - raw.position.y, feet.z - raw.position.z) < 0.3)) return null
  // Never run the regular work-danger sight queries for another site:
  // keep the normal order if any threat could come within its range here
  // or anywhere along the short approach. Keep the regular damage guard.
  const entities = ctx.runtime.hostiles?.()
  if (!Array.isArray(entities) || entities.length > MAX_ITEMS || entities.some(e => {
    const p = e?.position
    return !p || ![p.x, p.y, p.z].every(Number.isFinite) ||
      Math.hypot(p.x - feet.x, p.y - (feet.y + 1.62), p.z - feet.z) <= CLEARANCE
  }) || ctx.fieldFishingSafe?.() !== true) return null
  const received = { ...raw.position, y: raw.position.y - 1.62 }
  const start = { x: Math.floor(feet.x), y: Math.floor(feet.y + 0.001), z: Math.floor(feet.z) }
  // The short path is only a witness for level, single-cell footprints.
  const inside = p => Math.abs(p.y - start.y) <= 0.01 &&
    Math.abs(p.x - start.x - 0.5) <= 0.2 && Math.abs(p.z - start.z - 0.5) <= 0.2
  return (!stand || same(stand, start)) && inside(feet) && inside(received) ? { start, feet, received, entities } : null
}

// Each check gets a fresh map. The survey and both use-time checks spend a
// single read allowance; individual synchronous reads are not pre-emptible.
function view (ctx, clock, quota) {
  const until = clock() + SLICE_MS, cells = new Map()
  let uncertain = false
  const ok = () => !uncertain && clock() < until
  const read = (x, y, z) => {
    if (!ok()) { uncertain = true; return null }
    const key = x + ',' + y + ',' + z
    if (cells.has(key)) return cells.get(key)
    if (quota.left <= 0) { uncertain = true; return null }
    quota.left--
    const b = ctx.getBlock(x, y, z)
    if (b?.known !== true) uncertain = true
    cells.set(key, b)
    return b
  }
  return { read, ok }
}

function visible (ctx, read, feet, target) {
  const eye = { ...feet, y: feet.y + 1.62 }
  return ctx.supplies?.stationReserved?.(target) === false &&
    !!placementTopVisible({ state: { position: eye }, target, getBlock: p => read(p.x, p.y, p.z) })
}

// The ordinary ranking puts the current stand first after walking. Only
// recheck a declined field seat while still there on the very same trip.
// Do not mark a bad fishing spot or alter a previous catch for a lost stove.
const declined = new WeakMap()

function fieldSpot (ctx, spots, state, surveyed, inventory, now, clock = () => performance.now()) {
  const home = spots[0], shared = ctx.shared, trip = shared.dragonFoodTripSince
  const origin = shared.playerHouse?.origin && { ...shared.playerHouse.origin }, prior = declined.get(state)
  const proven = same(home?.stand, state.caughtFrom?.stand) && same(home?.water, state.caughtFrom?.water)
  const retry = prior && ctx.fieldFishingSafe && shared.dragonFoodTrip === true && prior.trip === trip &&
    home?.here && same(home.stand, prior.stand) && same(origin, prior.origin) && !proven && prior.connection === ctx.runtime.raw()?.connectionId
  if (prior && !retry) declined.delete(state)
  // Only an original remote home seat can replace a still-blocked local
  // stove. Do not walk around that same pond to cast on the opposite bank.
  const original = { spot: retry ? spots.slice(0, MAX_ITEMS).find(s => s.nearBase && s.feetDist > 22) : home }
  if (!origin || !surveyed || !ctx.fieldFishingSafe || !Number.isFinite(trip) || !field.away(surveyed, origin) ||
      spots.length > MAX_ITEMS || !retry && (!home?.nearBase || !(home.feetDist > 22) || state.failCount > 0 || proven)) return original
  const active = at => {
    const hunger = ctx.operations.food?.snapshot?.()?.hunger
    return shared.dragonFoodTrip === true && shared.dragonFoodTripSince === trip && same(shared.playerHouse?.origin, origin) &&
      field.open(shared, at) && !shared.fieldKitchenWait && !shared.fieldKitchen?.at &&
      Number.isFinite(hunger) && hunger <= require('../dragon-heal').HUNGRY
  }
  if (!active(now)) return original
  const quota = { left: MAX_READS }, { read, ok } = view(ctx, clock, quota)
  let near = retry ? home : null
  for (const spot of retry ? [] : spots) {
    if (!ok()) return original
    if (spot.sure && spot.area >= home.area && spot.feetDist <= MAX_STEPS && (!near || spot.feetDist < near.feetDist)) near = spot
  }
  if (!near?.sure) return original
  const witness = fieldWitness(ctx, inventory(), now)
  if (!witness || !same(witness.feet, surveyed)) return original
  const { start, feet, received, entities } = witness, { stand, water } = near
  if (![start.x, start.y, start.z, stand.x, stand.y, stand.z].every(Number.isSafeInteger) || start.y !== stand.y ||
      Math.abs(start.x - stand.x) + Math.abs(start.z - stand.z) > MAX_STEPS) return original
  const here = { x: stand.x + 0.5, y: stand.y, z: stand.z + 0.5 }
  if (!field.away(here, origin)) return original
  if (!observedDryStand(read, received) || !observedDryStand(read, feet) || !observedDryStand(read, here) ||
      ![start, ...driftPath(start, stand, false)].every(({ x, z }) => isSafeStand(read, x, stand.y, z, entities))) return original
  const wet = (x, y, z) => isFishableWater(read, x, y, z)
  if (!wet(water.x, water.y, water.z) || !sureThrow(wet, stand, water) || !hasCastSight(read, stand, water)) return original
  for (const target of stationSites(read, here)) {
    if (!ok()) break
    if (!visible(ctx, read, here, target)) continue
    if (!ok() || quota.left < 24) break
    const connection = ctx.runtime.raw()?.connectionId
    // Recheck this exact cell (not a different site), from the received
    // position. A changed plan must yield the next choice to normal order.
    const ready = at => {
      const fresh = view(ctx, clock, quota)
      const live = active(at) && fieldWitness(ctx, inventory(), at, stand)
      if (ctx.cancelled?.() || shared.playerFishing !== state || ctx.runtime.raw()?.connectionId !== connection) return false
      const valid = !!live && field.away(live.received, origin) && fitsStation(fresh.read, target) &&
        visible(ctx, fresh.read, live.received, target) && fresh.ok()
      if (valid) declined.delete(state)
      else if (shared.dragonFoodTripSince === trip) declined.set(state, { trip, stand, connection, origin })
      return valid
    }
    return { spot: near, ready }
  }
  return original
}

module.exports = { fieldSpot, fieldWitness }
