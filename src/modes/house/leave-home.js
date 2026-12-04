'use strict'

// Out of the enclosed home by its door, for a step of the expedition whose target lies outside: the walk from inside
// ends behind the wall, and the dig-and-build walk finds no way through a house it may not dig (48 cells looked at,
// NO_BUILD_ROUTE). First used for trees in view from indoors (dragon-supply-gather.js); the walk back to the drops of
// a death begins at the bed, indoors, too (dragon-recovery.js).
const { inside, leaveHouse } = require('./house-exit')
const { openDoor } = require('./house-door')
const { enclosedHome } = require('./house-outdoors')

// house: the enclosed home (default: the one the Bot has). True when the Bot is not inside it, or has left it.
async function leaveHome (ctx, house = enclosedHome(ctx)) {
  if (!house?.origin || !inside(house.origin, ctx.getFeet())) return true
  const { getBlock, getFeet, hands, log, cancelled } = ctx
  const walk = (target, options) => !cancelled() && (options ? hands.walk(target, options) : hands.walk(target))
  const build = require('../player-build-walk').createBuildWalk({ hands, getHouse: () => house, log })
  const left = await leaveHouse({
    house, getBlock, getFeet, walk, why: () => hands.why?.(), log,
    door: options => openDoor({ origin: house.origin, getBlock, getFeet, walk, useDoor: at => !cancelled() && ctx.operations.interactions.useDoor(at), useBlock: options => hands.useBlock?.(options), ladderMove: request => ctx.runtime.mineLadderMove(request, { signal: ctx.signal }), aborted: cancelled, ...options, log, now: ctx.now, sleep: ctx.sleep }),
    build: (target, done) => build(target, { done, aborted: cancelled })
  })
  return !!left && !cancelled()
}

module.exports = { leaveHome }
