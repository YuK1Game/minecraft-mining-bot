'use strict'

// To the level the endermen stand on.
//
// The tunnel comes out where it first meets the open, and that is a ledge: live 2026-12-10 10:01-10:05 JST the Bot
// stood in its hole at (1929, 73, 1812), the endermen of the forest walked 9 and 21 blocks below it, four looks
// brought none up, and no sword was swung (「いちばん近い個体 11m・高さの差 -9」 on every line). The first hunt
// (06:19-07:19) stood on the same ledge for sixty minutes. An enderman drawn by the look runs to the Bot; it does
// not climb a wall.
//
// So where the Bot stands is judged by what the hunt does there: with no swing made and no look given to an
// enderman that can come (one on the Bot's level, or one far enough to jump to it; pearl-post.js) for the wait,
// the Bot goes to a cell one of them stood on, by the route that digs, stacks and lays a floor
// (place-approach.js, a hop at a time, which keeps off lava and rests by its own count), and the hole is chosen
// again from there (pearl-post.js looks from the feet). A way that place-approach gives up rests the rule REST_MS
// and the hunt goes on from where the Bot is.
//
// Which level: the first rule took the nearest enderman of the moment, and the Bot followed single wanderers up
// (live 10:16-10:21 JST: from Y73 to Y102, Y110 and on toward one at Y128, which is the top of the nether's roof,
// where endermen land by their own jumps and nothing is to be had; the many below, 9 to 37 under the ledge, were
// left). So every sighting is kept SEEN_MS (one an enderman each NOTE_MS, none from ROOF_Y up), and the place is
// the newest sighting of the level seen most (sightings within GAP of it), with MIN_SEEN of them at least. The
// wait grows with each move of the stay (WAIT_MS, twice, three times…), MOVES of them at most.
const { approach } = require('./place-approach')

const GAP = 4
const WAIT_MS = 60000
const SEEN_MS = 5 * 60000
const NOTE_MS = 10000
const MIN_SEEN = 3
const NEAR_SEEN = 6 // sightings of one level within WALK_M on the flat: a minute of an enderman walking there
const WALK_M = 16 // nearer than this an enderman walks to its target (pearl-post.js)
const ROOF_Y = 123 // the nether's roof is bedrock to Y127; an enderman over it stands on the roof
const RANGE = 64
const ON_M = 32 // one on the Bot's level this near is one the look can draw
const AT_M = 4
const LEVEL_M = 8 // on its level and this near on the flat counts as there
const MOVES = 6
const REST_MS = 5 * 60000
const CLIMB_FREE = 2 // levels up a move may go with the cobblestone kept for the way back
const CLIMB_BLOCKS = 32 // netherrack (or dirt) enough for a climb without cobblestone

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
// `hunt`: nether.pearlHunt (its `level` is this rule's record, `swings` and `draws` the hunt's counts).
// `home`: the cell the tunnel came out at.
const GHAST_M = 48
function ghastNear (ctx, feet) {
  try { return ctx.runtime.host().entities.snapshot({ kind: 'all' }).some(a => a?.entityType === 'minecraft:ghast' && a.alive !== false && a.position && far(a.position, feet) <= GHAST_M) } catch { return false }
}
// Hoglins hunt in herds and hit 3 a blow through a diamond chestplate: live 2026-12-11 12:58:10-12:58:18 and
// 12:59:53-13:00:03 JST two moves to new levels each met a herd (3-4 hoglins), health 19.25 → 2.63 in 9.4 s, and no
// enderman was seen there. HOGLINS or more within HOGLIN_M of the Bot or of the place hold the move.
const HOGLIN_M = 16
const HELD_SAY_MS = 2 * 60000
const LOOK_HOLD_MS = 20000
const NEAR_HOLD_M = 18
const HOLD_CAP_MS = 3 * 60000
const HOGLINS = 2
// A hole whose sword struck is kept this long after the last blow. Live 2027-01-02 04:19:27-04:19:55 JST: 28 s after an
// enderman died at the hole at (-472, 56, 1), twelve more about, the rule for those walking on another level took the
// Bot out to one 27 below; a ghast met it on the way and it burned at 04:21:10.
const SERVED_MS = 3 * 60000
function herdNear (ctx, ...places) {
  try {
    const hoglins = ctx.runtime.host().entities.snapshot({ kind: 'all' }).filter(a => /^minecraft:(?:hoglin|zoglin)$/.test(a?.entityType ?? '') && a.alive !== false && a.position)
    return places.some(p => p && hoglins.filter(a => far(a.position, p) <= HOGLIN_M).length >= HOGLINS)
  } catch { return false }
}

// A single enderman can linger on a wart block above the lava sea.
// Prefer a compact group standing on received ground when our ledge
// offers no cover. Count distinct live actors, not repeated sightings.
function forestGroup (ctx, mobs, at) {
  const { floorOk, isAir, cellIssue } = require('./tunnel-cells')
  const get = ctx.getBlock
  if (typeof get !== 'function' || mobs.length < 3) return null
  const ground = p => {
    const under = get(p.x, p.y - 1, p.z)
    if (p.y <= 32 || p.y >= ROOF_Y || !floorOk(under) || !/^minecraft:(?:warped_nylium|netherrack)$/.test(under.name)) return false
    const foot = get(p.x, p.y, p.z)
    return (isAir(foot) || (foot?.known && !foot.extra?.length && /^minecraft:(?:nether_sprouts|warped_roots|warped_fungus)$/.test(foot.name))) &&
      isAir(get(p.x, p.y + 1, p.z)) && isAir(get(p.x, p.y + 2, p.z)) && !cellIssue(get, p)
  }
  const live = new Map()
  for (const mob of mobs) if (mob.runtimeId != null && mob.positionKnown !== false && ground(cellOf(mob.position))) live.set(mob.runtimeId, cellOf(mob.position))
  const group = [...live.values()].map(p => ({ p, count: [...live.values()].filter(q => flat(p, q) <= 12 && Math.abs(p.y - q.y) <= 2).length, d: far(p, at) }))
    .filter(g => g.count >= 3 && g.d <= 48).sort((a, b) => b.count - a.count || a.d - b.d)[0]
  if (!group || group.d < 10 || herdNear(ctx, group.p) || ghastNear(ctx, group.p)) return null
  if (group.p.y > at.y + CLIMB_FREE) {
    const bag = ctx.runtime.inventory?.()
    if (!bag?.known || bag.uncertain || ctx.shared.inventoryUncertain) return null
    const count = name => bag.items.filter(i => i.name === 'minecraft:' + name).reduce((sum, i) => sum + i.count, 0)
    if (count('netherrack') + count('dirt') + count('cobbled_deepslate') < CLIMB_BLOCKS &&
        count('cobblestone') < require('./tunnel-picks').COBBLE_KEEP + group.p.y - at.y) return null
  }
  return group
}

async function step (ctx, n, at, hunt, { pending, now = Date.now(), alive = () => true, build = null, home = null } = {}) {
  const level = hunt.level ??= { since: now, movedAt: now, swings: hunt.swings ?? 0, draws: hunt.draws ?? 0 }
  const feet = ctx.getFeet()
  const ignored = ctx.shared?.netherPearlPost?.missedDraws ?? []
  const mobs = endermen(ctx, feet).filter(m => !ignored.some(t => t.id === m.runtimeId && far(t.position, m.position) < 2))
  const onLevel = mobs.find(m => Math.abs(m.position.y - feet.y) < GAP && far(m.position, feet) <= ON_M) ?? null
  // Every sighting counts, whatever the Bot does next.
  const list = level.seen = (Array.isArray(level.seen) ? level.seen : []).filter(o =>
    now - o.at <= SEEN_MS && !ignored.some(t => t.id === o.id && far(t.position, o) < 2))
  for (const m of mobs) {
    if (m.position.y >= ROOF_Y || list.some(o => o.id === m.runtimeId && now - o.at < NOTE_MS)) continue
    list.push({ ...cellOf(m.position), id: m.runtimeId, at: now })
  }
  if (list.length > 90) list.splice(0, list.length - 90)
  // A place of the older rule on the roof is no place.
  if (level.to?.y >= ROOF_Y) { delete level.to; level.since = now }
  if (level.to) {
    const to = level.to
    const covered = require('./pearl-shelter').required(ctx) && typeof ctx.getBlock === 'function'
    const open = !covered || require('./pearl-post').openRays(ctx.getBlock, at, 4) >= 2
    const there = (open || far(at, to) < 1) && (far(at, to) <= AT_M ||
      Math.abs(at.y - to.y) <= 2 && flat(at, to) <= LEVEL_M ||
      !level.group && onLevel && far(onLevel.position, feet) <= 12)
    if (there) {
      delete level.to
      level.since = level.movedAt = level.arrivedAt = now
      level.moves = (level.moves ?? 0) + 1
      delete level.group
      if (ctx.shared?.netherPearlPost) delete ctx.shared.netherPearlPost.restUntil
      require('./pearl-post').leave(n)
      ctx.log?.(`プレイヤーモード: エンダーマンのいる高さに着きました（足 ${text(at)}）。ここで待つ横穴を選び直します`)
      return pending('エンダーマンのいる高さで待つ場所を選びます')
    }
    // A herd come to the place on the way: the move is let go (it is chosen again when the herd is gone).
    if (herdNear(ctx, to) && !(to.x === home?.x && to.y === home?.y && to.z === home?.z)) {
      delete level.to
      level.since = now
      ctx.log?.(`プレイヤーモード: 向かっていた高さ（${text(to)}）にホグリンの群れがいるため、移るのをやめて今いる所（足 ${text(at)}）で誘います`)
      return null
    }
    // A ghast come on the way: under a lid here (ghast-pit.js), and the move goes on once it is gone. The move is not
    // begun with one about; begun before, it went on in its sight (the same death, two ghasts within 30 m).
    const lidded = ghastNear(ctx, feet) ? await require('./ghast-pit').enter(ctx, n, { now }) : null
    if (lidded) return pending(lidded)
    const hop = await approach(ctx, at, to, { name: 'エンダーマンのいる高さ', alive, now, build, upTo: open ? AT_M : 0.8 })
    // Three hops that came no nearer are enough for a move that is only a try: live 2026-12-11 15:24-15:34 JST the
    // climb to (1957, 106, 1836) failed six plans, rested 60 s and planned the same again, cobblestone 23 → 3.
    const resting = hop === false && ctx.shared?.netherApproach?.restUntil > now
    if (hop === null || resting) {
      delete level.to
      level.since = now
      level.restUntil = now + REST_MS
      ctx.log?.(`プレイヤーモード: エンダーマンのいる高さ（${text(to)}）へ行く道がないため、${Math.round(REST_MS / 60000)} 分は今いる所（足 ${text(at)}）で誘います`)
      return null
    }
    return pending(`エンダーマンのいる高さ（${text(to)}）へ${to.y < at.y ? '下り' : '上り'}ます`)
  }
  // The hunt's own place moves under it: on the way to open ground (pearl-post.js `ground`), and with a new hole made
  // ready, the quiet is counted from there. Live 2026-12-11 03:04:50 JST, on the way to open ground 21 m off, 「733 秒
  // …1 体も見えません」 turned the Bot back to the tunnel's exit for 11 s, and the walk to the ground began again.
  if (ctx.shared?.netherPearlPost?.ground) { level.since = now; return null }
  delete level.group
  if (ctx.shared && hunt.arrived && !hunt.arrived.revisited && !level.to && !(level.restUntil > now) &&
      now - Math.max(hunt.lookAt ?? 0, hunt.contactAt ?? 0, hunt.struckAt ?? 0, level.arrivedAt ?? 0) >= WAIT_MS) {
    const posts = require('./pearl-post'), next = posts.provenHole(ctx, n, hunt, at, mobs)
    if (next) {
      hunt.arrived.revisited = next.key
      const state = ctx.shared.netherPearlPost ??= {}
      posts.leave(n)
      state.inside = false
      state.ground = { ...next.mouth }
      delete state.groundTries
      delete state.restUntil
      return pending(`複数回パールを拾った横穴（${text(next.mouth)}）の近くにエンダーマンが集まったため、そこへ戻ります`)
    }
  }
  if (!n.pearlPost && !hunt.bare && !level.to && !(level.restUntil > now) && (level.moves ?? 0) < MOVES &&
      now - Math.max(level.movedAt ?? level.since, hunt.lookAt ?? 0, hunt.contactAt ?? 0, hunt.struckAt ?? 0) >= WAIT_MS &&
      require('./pearl-shelter').required(ctx) && ctx.runtime.raw?.()?.health >= 16 &&
      !ghastNear(ctx, feet) && !herdNear(ctx, feet)) {
    const group = forestGroup(ctx, mobs, at)
    if (group) {
      level.to = group.p
      level.group = true
      level.movedAt = now
      const reason = `横穴を作れないため、エンダーマン${group.count}体の足場を確認した森の床（${text(group.p)}）へ移ります`
      ctx.log?.('プレイヤーモード: ' + reason)
      return pending(reason)
    }
  }
  const hole = n.pearlPost?.ready ? JSON.stringify(n.pearlPost.cells?.[0] ?? n.pearlPost.mouth ?? null) : null
  if (hole && level.hole !== hole) { level.hole = hole; level.since = now }
  // No new place is gone to while a ghast is about: the hole there is yet to be dug, and the walk and the dig are in
  // its sight. Live 2026-12-11 03:10:19 JST the Bot went down to a new level with two ghasts about (one 18.5 m off),
  // began a hole at 03:10:33, and died to their fireballs and the fire at 03:10:51. The hole it has is its cover.
  // A look given a moment ago, or one on the Bot's level near enough to come on foot: the place serves now. Live
  // 2026-12-11 14:47:32 JST a move up four levels came 0.12 s after a look, an enderman 16-18 m off on the Bot's level.
  // The hold has an end (HOLD_CAP_MS): one that cannot come (across a gap, out of sight) would hold the level for good.
  if (now - (hunt.lookAt ?? -Infinity) < LOOK_HOLD_MS || mobs.some(m => Math.abs(m.position.y - feet.y) <= GAP && far(m.position, feet) <= NEAR_HOLD_M)) {
    level.heldSince ??= now
    if (now - level.heldSince <= HOLD_CAP_MS) { level.since = now; return null }
  } else delete level.heldSince
  const held = ghastNear(ctx, feet) ? 'ガスト' : herdNear(ctx, feet) ? 'ホグリンの群れ' : null
  if (held) {
    if (now - (level.heldSaid ?? -Infinity) >= HELD_SAY_MS) { level.heldSaid = now; ctx.log?.(`プレイヤーモード: 近くに${held}がいるため、エンダーマンを待つ高さは移らずにここ（足 ${text(at)}）で待ちます`) }
    return null
  }
  const blow = Math.max(hunt.struckAt ?? 0, hunt.contactAt ?? 0)
  if (hole && blow > (level.arrivedAt ?? 0) && now - blow < SERVED_MS) { level.since = now; return null }
  const moves = level.moves ?? 0
  const free = !(level.restUntil > now) && moves < MOVES
  // A climb is stacked on cobblestone: the cobblestone the way back needs (tunnel-picks.js COBBLE_KEEP) is not spent
  // on it. Live 2026-12-11 15:24-15:38 JST the climbs took cobblestone 23 → 0, and at 15:40 the tunnel home stood
  // with no pickaxe and nothing to make one of.
  // Netherrack is put down first (player-scaffold-ports.js PUT_FIRST): with enough of it the climb spends none.
  const bag = ctx.runtime?.inventory?.()?.items ?? []
  const carried = test => bag.reduce((sum, row) => sum + (test.test(row?.name ?? '') && row.count > 0 ? row.count : 0), 0)
  const cobble = carried(/^minecraft:cobblestone$/), rack = carried(/^minecraft:(?:netherrack|dirt|cobbled_deepslate)$/)
  const climbs = to => to.y <= at.y + CLIMB_FREE || rack >= CLIMB_BLOCKS || cobble >= require('./tunnel-picks').COBBLE_KEEP
  // Endermen that walk within WALK_M of the Bot on another level cannot come to it, however often they are looked
  // at (they walk to their target from there, and do not climb): live 10:41-10:46 JST, 「いちばん近い個体 10m・
  // 高さの差 -9」 on thirteen lines running, eight looks, none came. With NEAR_SEEN sightings of one such level the
  // Bot goes to it, whatever else the place gives: there both kinds come, the near ones on foot and the far ones
  // by their jump.
  // With no armour but gold (`hunt.bare`, warped-forest.js) the Bot stays where a hole is or can be dug: live
  // 2026-12-11 11:29:14 JST, golden boots only, this rule took it down to Y40 where no wall was within 10 m.
  if (free && !hunt.bare && now - (level.movedAt ?? level.since) >= WAIT_MS * (moves + 1)) {
    const floor = best(list.filter(o => flat(o, at) <= WALK_M), at, NEAR_SEEN)
    if (floor && !herdNear(ctx, floor) && climbs(floor)) {
      level.to = { x: floor.x, y: floor.y, z: floor.z }
      level.movedAt = now
      require('./pearl-post').leave(n)
      ctx.log?.(`プレイヤーモード: すぐ近く（${WALK_M}m 以内）の ${Math.abs(floor.y - at.y)} 段${floor.y < at.y ? '下' : '上'}をエンダーマンが歩いています（この ${Math.round(SEEN_MS / 60000)} 分で ${floor.count} 回見えました・足 ${text(at)}）。そこからは登って来られないため、同じ高さ（${text(level.to)}）へ${floor.y < at.y ? '下り' : '上り'}ます（この場所で ${moves + 1}/${MOVES} 回目）`)
      return pending(`エンダーマンのいる高さ（${text(level.to)}）へ${floor.y < at.y ? '下り' : '上り'}ます`)
    }
  }
  // A swing made, or a look given to one that can come (pearl-post.js `draws`: one on the Bot's level, or one far
  // enough to jump to it): the place serves.
  if ((hunt.swings ?? 0) > (level.swings ?? 0) || (hunt.draws ?? 0) > (level.draws ?? 0)) {
    level.since = now
    level.swings = hunt.swings ?? 0
    level.draws = hunt.draws ?? 0
    return null
  }
  // The way back to the stay's home is no move of the stay's count: at the count's end it is still made. Live
  // 2026-12-11 13:43-13:52 JST the Bot stood at (1904, 69, 1813) with six moves made, one enderman seen in nine minutes,
  // no wall for a hole and the stay's end twenty minutes off.
  if (now - level.since < WAIT_MS * (Math.min(moves, MOVES) + 1) || level.restUntil > now) return null
  // The moves spent and the wait at home over with nothing struck: a new round of moves. Live 2026-12-11 13:59-14:11
  // JST the Bot stood at the home's hole with seven moves made and one enderman seen in thirty tallies.
  if (moves >= MOVES && home && far(at, home) <= LEVEL_M) {
    level.moves = 0
    level.since = now
    ctx.log?.(`プレイヤーモード: エンダーマンを待つ高さを ${moves} 回移り、戻った所（足 ${text(at)}）でも来ないため、高さを移るのを初めからやり直します`)
    return null
  }
  const seen = best(list, at)
  if (!seen) {
    // Nothing seen from here (live 10:30-10:33 JST: a hole in the caves at Y112, ten lines of 「エンダーマン 0 体」):
    // back to where the tunnel came out, the open place the endermen were seen from. A single sighting or two make
    // no level to go to, and keep the Bot no more than none.
    if (!home || far(at, home) <= LEVEL_M) return null
    level.to = { x: home.x, y: home.y, z: home.z }
    require('./pearl-post').leave(n)
    const where = hunt.homeIsKill ? 'エンダーマンを最後に倒した所' : '森を見渡せた地下通路の出口'
    ctx.log?.(`プレイヤーモード: ${Math.round((now - level.since) / 1000)} 秒のあいだ、ここ（足 ${text(at)}）からは${list.length ? `エンダーマンが ${list.length} 回しか見えません` : 'エンダーマンが 1 体も見えません'}。${where}（${text(level.to)}）へ戻ります（この場所で ${moves + 1} 回目）`)
    return pending(`${where}（${text(level.to)}）へ戻ります`)
  }
  if (!free || hunt.bare || herdNear(ctx, seen) || !climbs(seen)) return null
  level.to = { x: seen.x, y: seen.y, z: seen.z }
  require('./pearl-post').leave(n)
  ctx.log?.(`プレイヤーモード: ${Math.round((now - level.since) / 1000)} 秒のあいだ、同じ高さにエンダーマンが来ません（足 ${text(at)}）。この ${Math.round(SEEN_MS / 60000)} 分でいちばん多く見えた高さ（${text(level.to)}・${Math.abs(seen.y - at.y)} 段${seen.y < at.y ? '下' : '上'}・見えた回数 ${seen.count}/${list.length}）へ${seen.y < at.y ? '下り' : '上り'}ます（この場所で ${moves + 1}/${MOVES} 回目）`)
  return pending(`エンダーマンのいる高さ（${text(level.to)}）へ${seen.y < at.y ? '下り' : '上り'}ます`)
}

// The newest sighting of the level seen most among those off the Bot's own level, or null with fewer than MIN_SEEN.
function best (list, at, min = MIN_SEEN) {
  let out = null
  for (const s of list) {
    if (Math.abs(s.y - at.y) < GAP) continue
    const count = list.filter(o => Math.abs(o.y - s.y) < GAP).length
    if (count >= min && (!out || count > out.count || count === out.count && s.at > out.at)) out = { ...s, count }
  }
  return out
}

module.exports = { step, best, herdNear, ghastNear, GHAST_M, NEAR_SEEN, WALK_M, GAP, WAIT_MS, SEEN_MS, NOTE_MS, MIN_SEEN, ROOF_Y, RANGE, AT_M, LEVEL_M, MOVES, REST_MS }
