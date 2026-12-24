'use strict'

// Up to a food source the hunt's own walk does not reach (dragon-food-reach.js `far`).
//
// The hunt (survival/foraging.js) walks only to stands within three blocks of the Bot's own height, over 12 m of
// received ground. First the ordinary hops over received ground (hands.approach: each hop toward the source's height
// as well). When the Bot is still CLIMB_M or more above or below the source after them (a cliff, a hole), the road
// that digs and stacks (player-build-walk.js) takes it to a cell beside the source on the source's own level, from
// where the hunt's own walk and strike can work.
// Live 2026-12-24 04:25-14:13 JST, the new world's base on a mountain at (220,117,120): animals stood 2 to 30 blocks
// above or below the Bot (a chicken fifteen blocks straight down a hole 0.1 m off, 11:26:49; a pig seven below 17.6 m
// off, 05:02:48). 76 hunts gained nothing and not one animal was struck.
// - The dig-and-stack road is tried only for a source within BUILD_M across and BUILD_RISE up or down, in a bounded
//   search box (LIMITS): a farther one is left to the hops and to the next look.
// - Nothing is dug or stacked inside the house's blocks (the build walk's house protection), and the road does not end
//   in the house.
const { createBuildWalk } = require('./player-build-walk')
const { inside } = require('./house/house-exit')

const STOP_M = 3, BESIDE_M = 2, LEVEL_M = 1, BUILD_M = 12, BUILD_RISE = 20
const LIMITS = Object.freeze({ pad: 4, rise: 4, maxNodes: 6000, maxMs: 800 })

const cellOf = at => ({ x: Math.floor(at.x), y: Math.floor(at.y + 0.001), z: Math.floor(at.z) })

// at: the source's received position. climb(feet): whether the Bot's feet are still too far above or below it.
// build: the dig-and-stack walk (tests); by default the player's own (player-build-walk.js).
async function approachSource (ctx, at, { stop = STOP_M, climb = () => false, build = null } = {}) {
  try { await ctx.hands.approach({ x: at.x, y: at.y, z: at.z }, stop) } catch { /* judged by where the Bot stands now */ }
  const feet = ctx.getFeet?.()
  if (ctx.cancelled() || !feet || !climb(feet)) return { built: false }
  const cell = cellOf(at)
  if (Math.hypot(cell.x + 0.5 - feet.x, cell.z + 0.5 - feet.z) > BUILD_M || Math.abs(cell.y - feet.y) > BUILD_RISE) return { built: false }
  const house = () => ctx.shared?.playerHouse?.origin
  const walk = build ?? createBuildWalk({ hands: ctx.hands, getHouse: () => ctx.shared?.playerHouse, log: ctx.log })
  const beside = c => Math.max(Math.abs(c.x - cell.x), Math.abs(c.z - cell.z)) <= BESIDE_M && Math.abs(c.y - cell.y) <= LEVEL_M &&
    !inside(house(), { x: c.x + 0.5, y: c.y, z: c.z + 0.5 })
  let out = null
  try { out = await walk(cell, { done: beside, aborted: ctx.cancelled, limits: LIMITS }) } catch (error) { out = { ok: false, code: String(error?.message ?? error).slice(0, 80) } }
  return { built: true, ok: out?.ok === true, code: out?.code ?? null }
}

module.exports = { approachSource, STOP_M, BESIDE_M, LEVEL_M, BUILD_M, BUILD_RISE, LIMITS }
