'use strict'

const { homeFurnaces } = require('./house-furnace-work')
const { inside } = require('./house-exit')
const { dayPhase } = require('../../travel/night-stop')
const { PROVISIONS, MEAT } = require('../dragon-early-food')
const { idleOven, queuedOven } = require('./idle-oven')

// Already inside before the bed is available. Only use a free home
// furnace and carried fuel; no hunting, repairs or supply errands here.
async function duskCook (ctx, { clock, sleepAt, approach, walk }) {
  const house = ctx.minePorts?.house, origin = ctx.shared?.playerHouse?.origin
  if (!ctx.shared?.expeditionStarterOnly || !house?.smelt || !walk || walk.cookTried ||
      !inside(origin, ctx.getFeet?.())) return null
  const free = () => {
    const phase = dayPhase(clock())
    return phase.known && phase.dayTime >= 10000 ? Math.floor((sleepAt - phase.dayTime - 320) / 200) : 0
  }
  const safe = () => {
    if (ctx.cancelled?.() || ctx.shared.inventoryUncertain || !inside(origin, ctx.getFeet?.())) return false
    const s = ctx.runtime?.raw?.(), feet = ctx.getFeet(), foes = ctx.runtime?.hostiles?.()
    return s?.dimension === 'overworld' && s.health >= 16 && Array.isArray(foes) && foes.every(a =>
      a.positionKnown === true && a.position && Math.hypot(a.position.x - feet.x, a.position.y - feet.y, a.position.z - feet.z) > 10)
  }
  const bag = () => {
    const inv = ctx.runtime.inventory?.()
    return !ctx.shared.inventoryUncertain && inv?.known && !inv.uncertain && Array.isArray(inv.items) ? inv.items : null
  }
  if (free() < 1 || !safe()) return null
  const items = bag()
  const route = ctx.memory?.nether
  const { NETHER_FOOD_ENTER, refillGoal } = require('../nether/nether-food')
  const minimum = ctx.memory?.stage === 'nether' && route?.roundTrip
    ? refillGoal(route, 32, NETHER_FOOD_ENTER) : 4
  if (!items || items.reduce((n, i) => n + (PROVISIONS.test(i.name) ? i.count : 0), 0) >= minimum) return null
  const meat = items.filter(i => MEAT.test(i.name) && i.count > 0).sort((a, b) => b.count - a.count)[0]
  const fuel = items.find(i => /^minecraft:(?:coal|charcoal)$/.test(i.name) && i.count > 0)
  if (!meat) return null
  const queued = fuel ? null : queuedOven(ctx, { amount: 1 })
  const at = fuel ? homeFurnaces(ctx).find(p => idleOven(ctx, p)) : queued?.at
  if (!at) return null
  walk.cookTried = true
  ctx.activity?.('眠れる時刻までに、手持ちの肉を本拠点のかまどで焼きます。')
  if (!await approach(ctx, at, { open: true }) || !safe() || !idleOven(ctx, at)) return null
  const count = (rows, name) => rows.reduce((n, i) => n + (i.name === name ? i.count : 0), 0)
  const before = bag()
  if (!before || (fuel && !count(before, fuel.name))) return null
  const amount = Math.min(3, free(), count(before, meat.name), queued?.capacity ?? 8)
  if (amount < 1) return null
  const output = meat.name.replace('minecraft:', 'minecraft:cooked_'), held = count(before, output)
  queued?.mark()
  const cooked = await house.smelt(at, meat.name, amount, fuel?.name ?? null, fuel ? 1 : 0, output, { queuedOnly: !fuel })
  const after = bag()
  if (!after || ctx.cancelled?.() || !(cooked > 0)) return null
  const gained = Math.min(amount, cooked, count(after, output) - held)
  return gained > 0 ? { phase: 'working', reason: `寝る前に焼いた肉を${gained}個、持ち物に受け取りました。` } : null
}

module.exports = { duskCook }
