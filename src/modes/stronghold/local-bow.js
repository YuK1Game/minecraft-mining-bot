'use strict'

// During an outpost supply trip a skeleton drop may replace a broken bow.
// Return to the surveyed stairs; only inventory and chest receipts count.
const { observedScope } = require('../../movement/server-position-verifier')
const { center, distance } = require('../dragon-stronghold-navigation')
const { createBuildWalk } = require('../player-build-walk')
const { stairPoint } = require('./portal-stairs')
const { reserveCounts } = require('../dragon-reserve-seen')

const exhausted = new WeakMap()
const validOutpost = s => s?.kitReady && s.departed && s.stair?.entered && s.bed && s.spawnAt && s.outpostChest && !s.reserve
const onSite = (at, plan) => !!at && Math.abs(at.y - plan.top) <= 10 && Math.hypot(at.x - plan.x, at.z - plan.z) <= 32
const missing = (ctx, bag) => bag?.known === true && !bag.uncertain && !ctx.shared.inventoryUncertain &&
  bag.items.filter(i => i.name === 'minecraft:bow' && i.count > 0).length === 1 &&
  !reserveCounts(ctx.shared)?.bow && bag.items.filter(i => i.count > 0).length < 36

function nearby (ctx, scope) {
  try {
    const feet = ctx.getFeet()
    return ctx.runtime.host().entities.snapshot({ kind: 'all' })
      .filter(i => i.runtimeId != null && exhausted.get(ctx.shared) !== scope + ':' + i.runtimeId && i.kind === 'item' && i.alive !== false && i.name === 'minecraft:bow' && i.count > 0 &&
        i.positionKnown !== false && i.position && Math.abs(i.position.y - feet.y) <= 6 && distance(i.position, feet) <= 20)
      .sort((a, b) => distance(a.position, feet) - distance(b.position, feet))[0]
  } catch { return null }
}

// A mine fetch owns the whole walk, including the exit from the shaft.
// Ask that same owner to yield on an actual local drop seen during it.
function bowStop (ctx, previous) {
  const s = ctx.memory?.stronghold, job = ctx.shared?.mineFetch
  if (ctx.memory?.stage !== 'stronghold' || !validOutpost(s) || job?.name !== 'bow' || job.target !== 2) return previous
  const scope = observedScope(ctx.runtime.mineState?.())
  if (!scope) return previous
  return () => {
    if (previous?.() === true) return true
    if (ctx.cancelled() || ctx.shared.mineFetch !== job || ctx.shared.travelNight?.cover ||
        ctx.runtime.combatOwns?.() || scope !== observedScope(ctx.runtime.mineState?.()) ||
        !(ctx.runtime.raw()?.health >= 14) || !onSite(ctx.getFeet(), s.stair)) return false
    return missing(ctx, ctx.runtime.inventory()) && !!nearby(ctx, scope)
  }
}

async function localBow (ctx, s, bag) {
  const plan = s.stair
  if (!validOutpost(s) ||
      !ctx.hands?.block || !ctx.hands.feet || ctx.cancelled() || bag?.known !== true || bag.uncertain) return null
  const at = ctx.getFeet()
  if (!at || !s.localBowTrip && !onSite(at, plan)) return null
  const scope = observedScope(ctx.runtime.mineState?.())
  if (!scope) return null
  const stop = () => ctx.cancelled() || ctx.shared.inventoryUncertain || ctx.runtime.combatOwns?.() ||
    ctx.runtime.raw()?.dimension !== 'overworld' || observedScope(ctx.runtime.mineState()) !== scope || !(ctx.runtime.raw()?.health >= 14)
  const drop = !s.localBowTrip?.returning && missing(ctx, bag) &&
    (s.localBowTrip?.attempts ?? 0) < 3 && nearby(ctx, scope)
  if (!s.localBowTrip && !drop) return null
  const trip = s.localBowTrip ??= { attempts: 0 }
  if (stop()) return '要塞の予備の弓を回収する前に周囲を確認します。'
  const goal = drop ? { x: Math.floor(drop.position.x), y: Math.floor(drop.position.y), z: Math.floor(drop.position.z) }
    : stairPoint(plan, plan.top)
  const arrived = p => drop ? distance(center(p), drop.position) < 0.95 : p.x === goal.x && p.z === goal.z && p.y === goal.y
  if (!drop) {
    trip.returning = true
    if (trip.attempts >= 3 && trip.actor) exhausted.set(ctx.shared, trip.actor)
    const job = ctx.shared.mineFetch
    if (job?.name === 'bow' && job.target === 2 && bag.items.filter(i => i.name === 'minecraft:bow' && i.count === 1).length >= 2) {
      delete ctx.shared.mineFetch
    }
  }
  if (!drop && distance(at, center(goal)) < 0.75) {
    delete s.localBowTrip
    return null
  }
  if (drop) { trip.attempts++; trip.actor = scope + ':' + drop.runtimeId }
  const reason = drop ? '近くに落ちた予備の弓を回収し、持ち物を確認します。' : '要塞の補給を終えるため、掘った階段の入口へ戻ります。'
  ctx.activity?.(reason)
  const walk = createBuildWalk({ hands: ctx.hands, getHouse: () => ctx.shared.playerHouse, log: ctx.log })
  const low = Math.floor(Math.min(at.y, goal.y)) - 1
  await walk(goal, { done: arrived, aborted: stop,
    limits: { allowShaft: false, allowBridge: true, pad: 5, rise: 5, greed: 2, maxNodes: 10000,
      canStep: (from, to) => to.y >= low && (!(to.x >= plan.x && to.x <= plan.x + 1 && to.z >= plan.z && to.z <= plan.z + 1) ||
        to.y >= plan.top || to.y > from.y || to.y === from.y && Math.abs(from.x - plan.x) <= 1 && Math.abs(from.z - plan.z) <= 1) } })
  return reason
}

module.exports = { localBow, bowStop }
