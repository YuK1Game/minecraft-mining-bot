'use strict'

const { accessLayout, waterguardInside, waterguardRoom, roofAccess, crossWaterguard } = require('./waterguard-access')
const { openDoor } = require('./house-door')
const { toEntrance } = require('./house-entry')
const { createOpenStand } = require('../open-stand')
const { createBuildWalk } = require('../player-build-walk')
const { underCover } = require('../player-surface')
const { routingOrigin } = require('./waterguard-home-access')
const { inPorch } = require('./house-exit')

// The new house has a separate entrance, storage aisles and a guarded roof
// ladder. A legacy 7x7 shortcut must not mine through its protected shell.
async function approachWaterguardHome (ctx, destination, { open = false } = {}) {
  const { shared, getBlock, getFeet, hands, cancelled, operations } = ctx
  let origin = routingOrigin(ctx)
  if (!getFeet() || cancelled()) return false
  const accessOf = origin => ({ origin, getBlock, getFeet, walk: (at, options) => options ? hands.walk(at, options) : hands.walk(at), useDoor: position => operations.interactions?.useDoor(position), useBlock: options => (ctx.house?.useBlock ?? hands.useBlock)?.(options), aborted: cancelled, ladderMove: request => ctx.runtime.mineLadderMove(request, { signal: ctx.signal }), log: ctx.log, ...(ctx.now ? { now: ctx.now } : {}), ...(ctx.sleep ? { sleep: ctx.sleep } : {}) })
  // In the porch between the iron doors while the home is still routed as the starter: the inner door leads into the
  // room (live 2026-12-02 14:17 JST: 「集めた材料を本拠点で調理します」 with NO_BUILD_ROUTE every 2 s from the porch, the
  // outer door's porch button not yet placed, so the routing kept the starter's wooden doorway).
  if (inPorch(origin, getFeet(), getBlock)) {
    const final = { ...origin }; delete final.constructionStage
    if (!await crossWaterguard({ ...accessOf(final), direction: 'enter' }) || cancelled()) return false
    origin = final
  }
  const layout = accessLayout(origin), near = (at, distance) => !!getFeet() && Math.hypot(getFeet().x - at.x, getFeet().y - at.y, getFeet().z - at.z) <= distance
  const build = createBuildWalk({ hands, getHouse: () => shared.playerHouse, log: ctx.log })
  if (!waterguardInside(origin, getFeet()) && !near(layout.approach, 24)) {
    if (ctx.climbUp && getFeet().y < origin.y - 5 && underCover(getBlock, ctx.where())) {
      const up = await ctx.climbUp(cancelled)
      if (!up?.code || up.rose || up.code === 'STILL_COVERED' || cancelled()) return false
    }
    if (operations.quarry.travelStatus().busy) return false
    const from = { ...getFeet() }, stop = { x: layout.approach.x, y: layout.approach.y, z: layout.approach.z }
    await ctx.travelTo({ destination: stop }, { aborted: cancelled, until: () => near(layout.approach, 20) })
    if (cancelled() || operations.quarry.travelStatus().busy) return false
    const feet = getFeet()
    if (!feet || !near(layout.approach, 48) || !near(layout.approach, 24) && Math.hypot(feet.x - from.x, feet.z - from.z) >= 4) return false
  }
  const access = accessOf(origin)
  // Overflow chests can be just outside the starter wall. The indoor
  // service rule below requires a room stand and cannot open them.
  if (open && !waterguardInside(origin, destination) && Math.abs(destination.y - origin.y) <= 3) {
    const target = getBlock(destination.x, destination.y, destination.z)
    if (target?.known && target.name === 'minecraft:chest') {
      const clear = () => {
        const clock = require('../../runtime/world-clock').overworldClock(shared, 'overworld')
        const day = require('../../travel/night-stop').dayPhase(clock)
        return !cancelled() && day.known && !day.shelter && Array.isArray(ctx.runtime.hostiles?.()) &&
          !require('../work-danger').hostileWithin(ctx, 8)
      }
      if (!clear()) return false
      if (waterguardInside(origin, getFeet()) && !await crossWaterguard({ ...access, direction: 'leave' })) return false
      const stands = createOpenStand({ getBlock, getFeet, walk: at => hands.walk(at) })
      return clear() && await stands.go(destination, () => !clear()) && clear() && !waterguardInside(origin, getFeet())
    }
  }
  if (!waterguardInside(origin, getFeet())) {
    if (!near(layout.outer.outside, 6)) await hands.approach(layout.outer.outside, 2, ctx.lightOnWay ? { onHop: ctx.lightOnWay } : undefined)
    const reached = await toEntrance({ origin, getBlock, getFeet, hands, build, aborted: cancelled })
    if (!reached.ok || cancelled()) return false
  }
  const roofDestination = destination.y >= origin.y + 6, alreadyOnRoof = waterguardInside(origin, getFeet()) && getFeet().y >= origin.y + 6
  if (!(roofDestination && alreadyOnRoof)) {
    if (!await openDoor(access) || cancelled()) return false
    if (roofDestination && !await roofAccess({ ...access, direction: 'up' })) return false
  }
  const stands = createOpenStand({ getBlock, getFeet, walk: at => hands.walk(at) })
  const there = () => near({ ...destination, x: destination.x + 0.5, z: destination.z + 0.5 }, 4) && (roofDestination || waterguardRoom(origin, getFeet()))
  if (!there()) await hands.approach(destination, 3)
  // A partial approach in a storage aisle need not send the cook back out.
  // Use the same received face test as the open click at both ends of the walk.
  if (open && !roofDestination && !cancelled() && !there() && waterguardRoom(origin, getFeet())) {
    const block = getBlock(destination.x, destination.y, destination.z)
    if (block?.known !== true || block.boundingBox !== 'block') return false
    for (const at of stands.stands(destination)) {
      if (cancelled() || !waterguardRoom(origin, getFeet())) return false
      if (!waterguardRoom(origin, at)) continue
      try { await hands.walk(at) } catch {}
      if (there() && stands.here(destination)) break
    }
  }
  if (cancelled() || !there()) return false
  return !open || await stands.go(destination, cancelled) && !cancelled() && there()
}

module.exports = { approachWaterguardHome }
