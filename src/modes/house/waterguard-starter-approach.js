'use strict'

const { accessLayout, crossWaterguard, waterguardRoom } = require('./waterguard-access')
const { standable } = require('./waterguard-placement-plan')
const near = (a, b) => !!a && Math.hypot(a.x - b.x, a.z - b.z) <= 0.45 && Math.abs(a.y - b.y) <= 0.2

// The initial roof is reached by the received exterior block staircase.
// Ordinary navigation checks its real one-block rises and lower-slab top;
// no final ladder, bucket or assumed future room is needed to build it.
function createStarterApproach (ctx, origin) {
  const cancelled = ctx.cancelled ?? (() => false), feet = ctx.getFeet, hands = ctx.hands, getBlock = ctx.getBlock
  const layout = accessLayout(origin)
  const access = { origin, getBlock, getFeet: feet, walk: at => hands.walk(at),
    useDoor: position => ctx.operations.interactions.useDoor(position), aborted: cancelled,
    ...(ctx.now ? { now: ctx.now } : {}), ...(ctx.sleep ? { sleep: ctx.sleep } : {}) }
  const doorPresent = () => getBlock(layout.outer.step.position.x, layout.outer.step.position.y, layout.outer.step.position.z)?.name?.endsWith('_door') === true
  // Out of a pit by digging and building (player-build-walk.js), and on when the plain walk finds no way: the Bot stood in
  // the stone pocket its own cobblestone gathering left at y 68, ten below the plot, and every placement answered
  // 「施工場所までの安全な経路…」 for twelve minutes (live 2026-11-30 01:01-01:13 JST). Below the floor in the planned mine
  // the mining return owns the way up.
  const inMine = () => { try { return require('../mining/mine-location').insideMine(ctx, ctx.memory?.early?.mine?.branch) } catch { return false } }
  async function buildTo (target) {
    if (cancelled() || !ctx.hands?.block) return false
    const walkBuild = require('../player-build-walk').createBuildWalk({ hands: ctx.hands, getHouse: require('./waterguard-walk-house').walkHouse(ctx, origin), log: ctx.log })
    let out = null
    try { out = await walkBuild(target, { done: at => at.x === Math.floor(target.x) && at.y === Math.floor(target.y + 0.001) && at.z === Math.floor(target.z), aborted: cancelled, limits: { rise: 16 } }) } catch { return false }
    return !!out?.ok && !cancelled() && near(feet(), target)
  }
  async function walk (target) {
    if (cancelled() || !feet()) return false
    if (feet().y < origin.y - 5) return !inMine() && buildTo(target)
    if (near(feet(), target)) return true
    const far = () => Math.hypot(feet().x - target.x, feet().z - target.z)
    if (far() > 48 && typeof ctx.travelTo === 'function') {
      await ctx.travelTo({ destination: { x: target.x, z: target.z } }, { aborted: cancelled, until: () => !!feet() && far() <= 24 })
      if (cancelled() || !feet() || far() > 48) return false
    }
    if (far() > 14 && (!hands.approach || !await hands.approach(target, 8))) return false
    if (!cancelled() && !!await hands.walk(target) && !cancelled() && near(feet(), target)) return true
    return feet() && feet().y < origin.y - 1 && !inMine() ? buildTo(target) : false
  }
  async function go (target) {
    if (cancelled() || !feet() || !standable(getBlock, target)) return false
    if (near(feet(), target)) return true
    if (doorPresent()) {
      const there = waterguardRoom(origin, target), here = waterguardRoom(origin, feet())
      if (there && !here && (!await walk(layout.outer.outside) || !await crossWaterguard({ ...access, direction: 'enter' }))) return false
      if (!there && here && !await crossWaterguard({ ...access, direction: 'leave' })) return false
    }
    return walk(target)
  }
  return { go, prepare: async () => !cancelled(), finish: async () => !cancelled(), leaveCollar: async () => true, onCollar: () => false }
}

module.exports = { createStarterApproach }
