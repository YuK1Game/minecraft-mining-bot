'use strict'

// To the level the endermen stand on.
//
// The tunnel comes out where it first meets the open, and that is a ledge: live 2026-12-10 10:01-10:05 JST the Bot
// stood in its hole at (1929, 73, 1812), the endermen of the forest walked 9 and 21 blocks below it, four looks
// brought none up, and no sword was swung (「いちばん近い個体 11m・高さの差 -9」 on every line). The first hunt
// (06:19-07:19) stood on the same ledge for sixty minutes. An enderman drawn by the look runs to the Bot; it does
// not climb a wall.
//
// So where the Bot stands is judged by the endermen it sees: with every one of them GAP or more above or below the
// feet for WAIT_MS, the Bot goes to the cell the nearest one stood on, by the route that digs, stacks and lays a
// floor (place-approach.js, a hop at a time, which keeps off lava and rests by its own count), and the hole is
// chosen again from there (pearl-post.js looks from the feet). MOVES such moves a stay; a way that place-approach
// gives up rests the rule REST_MS and the hunt goes on from where the Bot is.
const { approach } = require('./place-approach')

const GAP = 4
const WAIT_MS = 60000
const SEEN_MS = 3 * 60000
const RANGE = 48
const AT_M = 4
const LEVEL_M = 8 // on its level and this near on the flat counts as there
const MOVES = 3
const REST_MS = 5 * 60000

const far = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)
const flat = (a, b) => Math.hypot(a.x - b.x, a.z - b.z)
const cellOf = p => ({ x: Math.floor(p.x), y: Math.floor(p.y + 0.05), z: Math.floor(p.z) })
const text = p => `${p.x}, ${p.y}, ${p.z}`

function endermen (ctx, feet) {
  let actors = []
  try { actors = ctx.runtime.host().entities.snapshot({ kind: 'all' }) } catch { actors = [] }
  return actors.filter(a => a.entityType === 'minecraft:enderman' && a.alive && a.position && a.dimension === 'nether' && far(a.position, feet) <= RANGE)
    .sort((a, b) => far(a.position, feet) - far(b.position, feet))
}

// → a pending result while the Bot is on its way to the endermen's level, null when the hunt goes on where it is.
// `hunt`: nether.pearlHunt (its `level` is this rule's record, `swings` the hunt's count).
async function step (ctx, n, at, hunt, { pending, now = Date.now(), alive = () => true, build = null } = {}) {
  const level = hunt.level ??= { since: now, swings: hunt.swings ?? 0 }
  const feet = ctx.getFeet()
  const mobs = endermen(ctx, feet)
  const onLevel = mobs.find(m => Math.abs(m.position.y - feet.y) < GAP) ?? null
  if (level.to) {
    const to = level.to
    const there = far(at, to) <= AT_M || Math.abs(at.y - to.y) <= 2 && flat(at, to) <= LEVEL_M || onLevel && far(onLevel.position, feet) <= 12
    if (there) {
      delete level.to
      delete level.seen
      level.since = now
      level.moves = (level.moves ?? 0) + 1
      delete n.pearlPost
      ctx.log?.(`プレイヤーモード: エンダーマンのいる高さに着きました（足 ${text(at)}）。ここで待つ横穴を選び直します`)
      return pending('エンダーマンのいる高さで待つ場所を選びます')
    }
    const hop = await approach(ctx, at, to, { name: 'エンダーマンのいる高さ', alive, now, build, upTo: AT_M })
    if (hop === null) {
      delete level.to
      delete level.seen
      level.since = now
      level.restUntil = now + REST_MS
      ctx.log?.(`プレイヤーモード: エンダーマンのいる高さ（${text(to)}）へ行く道がないため、${Math.round(REST_MS / 60000)} 分は今いる所（足 ${text(at)}）で誘います`)
      return null
    }
    return pending(`エンダーマンのいる高さ（${text(to)}）へ${to.y < at.y ? '下り' : '上り'}ます`)
  }
  // One on the Bot's level, or a swing made: the place serves.
  if (onLevel || (hunt.swings ?? 0) > (level.swings ?? 0)) {
    level.since = now
    level.swings = hunt.swings ?? 0
    delete level.seen
    return null
  }
  if (mobs[0]) level.seen = { ...cellOf(mobs[0].position), at: now }
  const seen = level.seen
  if (!seen || now - seen.at > SEEN_MS || now - level.since < WAIT_MS) return null
  if (level.restUntil > now || (level.moves ?? 0) >= MOVES) return null
  level.to = { x: seen.x, y: seen.y, z: seen.z }
  delete n.pearlPost
  ctx.log?.(`プレイヤーモード: ${Math.round((now - level.since) / 1000)} 秒のあいだ、エンダーマンが ${Math.abs(seen.y - at.y)} 段${seen.y < at.y ? '下' : '上'}の高さにしかいません（足 ${text(at)}・見えた場所 ${text(level.to)}）。見つめても登ってこないため、同じ高さへ${seen.y < at.y ? '下り' : '上り'}ます`)
  return pending(`エンダーマンのいる高さ（${text(level.to)}）へ${seen.y < at.y ? '下り' : '上り'}ます`)
}

module.exports = { step, GAP, WAIT_MS, SEEN_MS, RANGE, AT_M, LEVEL_M, MOVES, REST_MS }
