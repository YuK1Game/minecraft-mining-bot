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
const { openSpots } = require('../station-room')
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

function fieldSpot (ctx, spots, state, surveyed, inventory, now, clock = () => performance.now()) {
  const until = clock() + SLICE_MS
  const home = spots[0], origin = ctx.shared.playerHouse?.origin
  if (!home?.nearBase || !(home.feetDist > 22) || !origin || !surveyed || ctx.shared.dragonFoodTrip !== true ||
      !ctx.fieldFishingSafe || !field.away(surveyed, origin) || !field.open(ctx.shared, now) ||
      state.failCount > 0 || ctx.shared.fieldKitchenWait || ctx.shared.fieldKitchen?.at || spots.length > MAX_ITEMS ||
      (same(home.stand, state.caughtFrom?.stand) && same(home.water, state.caughtFrom?.water))) return home
  const hunger = ctx.operations.food?.snapshot?.()?.hunger
  if (!Number.isFinite(hunger) || hunger > require('../dragon-heal').HUNGRY) return home
  let near = null
  for (const spot of spots) {
    if (clock() >= until) return home
    if (spot.sure && spot.area >= home.area && spot.feetDist <= MAX_STEPS && (!near || spot.feetDist < near.feetDist)) near = spot
  }
  if (!near) return home
  const witness = fieldWitness(ctx, inventory(), now)
  if (!witness || !same(witness.feet, surveyed)) return home
  const { start, feet, received, entities } = witness, { stand, water } = near
  if (![start.x, start.y, start.z, stand.x, stand.y, stand.z].every(Number.isSafeInteger) || start.y !== stand.y ||
      Math.abs(start.x - stand.x) + Math.abs(start.z - stand.z) > MAX_STEPS) return home
  const here = { x: stand.x + 0.5, y: stand.y, z: stand.z + 0.5 }
  if (!field.away(here, origin)) return home
  // One short level approach, not another survey or route search. Missing
  // blocks and a spent budget both keep the original ordering.
  const cells = new Map()
  let uncertain = false
  const read = (x, y, z) => {
    if (uncertain || clock() >= until) { uncertain = true; return null }
    const key = x + ',' + y + ',' + z
    if (cells.has(key)) return cells.get(key)
    if (cells.size >= MAX_READS) { uncertain = true; return null }
    const b = ctx.getBlock(x, y, z)
    if (b?.known !== true) uncertain = true
    cells.set(key, b)
    return b
  }
  if (!observedDryStand(read, received) || !observedDryStand(read, feet) || !observedDryStand(read, here) ||
      ![start, ...driftPath(start, stand, false)].every(({ x, z }) => isSafeStand(read, x, stand.y, z, entities))) return home
  const wet = (x, y, z) => isFishableWater(read, x, y, z)
  if (!wet(water.x, water.y, water.z) || !sureThrow(wet, stand, water) || !hasCastSight(read, stand, water)) return home
  const eye = { ...here, y: here.y + 1.62 }
  const ready = openSpots(read, here).some(target => !uncertain && clock() < until &&
    ctx.supplies?.stationReserved?.(target) === false &&
    placementTopVisible({ state: { position: eye }, target, getBlock: p => read(p.x, p.y, p.z) }))
  return ready && !uncertain && clock() < until ? near : home
}

module.exports = { fieldSpot, fieldWitness }
