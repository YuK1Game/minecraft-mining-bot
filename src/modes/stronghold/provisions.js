'use strict'

const { fieldTarget } = require('./stronghold-seed')

const { count, endLight } = require('../dragon-supply-kit')
const { flat, distance } = require('../dragon-stronghold-navigation')
const { onSurfaceTrip } = require('./trip-room')
const { open, away } = require('../field-kitchen')
const { cookFuel } = require('../cook-fuel')
const { observedDryStand } = require('../../movement/water-ledges')
const { observedScope } = require('../../movement/server-position-verifier')
const { occupied } = require('../mining/mine-carry')
const { waterguardKeep } = require('../house/waterguard-carry')
const { createStoragePorts } = require('../player-storage-ports')

const MEALS = Math.ceil(endLight.find(([name]) => name === 'food')[1] / 2)
const visits = new WeakMap()
const preparing = new WeakMap()

// Use the last surface stop for provisions spent on the walk. A missing
// opportunity here is not a reason to stop the search or assume the kit
// is complete. Normal preparation is still required at the portal.
async function provisions (ctx, s, bag) {
  const feet = ctx.getFeet?.()
  const goal = fieldTarget(s)
  if (!s?.kitReady || !goal || s.ironOven ||
      ctx.shared?.dragonSurfaceTrip !== true || ctx.shared.mineFetch || !onSurfaceTrip(ctx.memory, feet) ||
      !feet || !(flat(feet, goal) <= 80) || !away(feet, ctx.shared.playerHouse?.origin) ||
      !ctx.supplies?.acquire || !ctx.operations?.foraging?.preview || ctx.cancelled() ||
      ctx.shared.inventoryUncertain || ctx.runtime.combatOwns?.() || !occupied(bag)) return null
  const scope = observedScope(ctx.runtime.mineState?.())
  const live = ctx.runtime.raw(), nearby = ctx.runtime.hostiles?.()
  if (!scope || live?.dimension !== 'overworld' || !(live.health >= 14) ||
      !observedDryStand(ctx.getBlock, feet) || !Array.isArray(nearby) ||
      !nearby.every(e => e.alive === false || e.positionKnown !== false && e.position && distance(feet, e.position) > 12) ||
      !open(ctx.shared, (ctx.now ?? Date.now)())) return null
  const rows = bag.items, meals = count('food', rows)
  const at = ctx.shared.fieldKitchen?.at
  const oven = at && ctx.getBlock(at.x, at.y, at.z)
  const here = oven?.known === true && /^minecraft:(?:lit_)?furnace$/.test(oven.name) && distance(at, feet) < 20
  const target = require('./outpost-supplies').tripStock(ctx, 'food')?.required ?? MEALS
  if (meals >= target || !here && !count('furnace', rows) || count('wheat', rows) >= 3) return null
  const key = [scope, goal.x, goal.z].join(':')
  let visit = visits.get(ctx.shared)
  if (visit?.key !== key) {
    visit = { key, attempts: 0 }
    visits.set(ctx.shared, visit)
  }
  if (visit.attempts >= 16) return null
  const wanted = Math.min(target - meals, 8)
  const log = rows.find(i => i.count > 0 && /_log$/.test(i.name))
  if (!cookFuel(rows, wanted) && log && !ctx.cancelled()) {
    const keep = waterguardKeep(ctx.memory?.early?.waterguard)
    if (!keep.log && !keep[log.name.slice(10)] && ctx.operations.crafting?.craft) {
      const bench = createStoragePorts({ ...ctx, getInventory: () => ctx.shared.inventoryUncertain ? null : ctx.runtime.inventory(), disposed: ctx.cancelled })
      visit.attempts++
      if (await bench.craftPlanks(log.name, 1)) return { reason: '要塞の手前で調理に使う板材を用意しました。' }
      return null
    }
  }
  if (!cookFuel(rows, 1) && !here) {
    const { inView, collect } = require('../dragon-supply-gather')
    if (occupied(bag) >= 36 || !inView(ctx, 'log').length) return null
    visit.attempts++
    await collect(ctx, 'log', { localOnly: true })
    return { reason: '要塞の手前で調理用の木を集めています。' }
  }
  if (occupied(bag) >= 36 && !count('raw_food', rows)) return null
  visit.attempts++
  preparing.set(ctx, target)
  try { return await ctx.supplies.acquire('food', target) } finally { preparing.delete(ctx) }
}

const campOrder = (ctx, wanted) => wanted > 0 && preparing.get(ctx) === wanted
module.exports = { provisions, campOrder }
