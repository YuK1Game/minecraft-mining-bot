'use strict'

// Ender pearls from the endermen of the nether's warped forest.
//
// The Realm is kept at day (runtime/daylight-runtime.js), so the overworld's endermen are the few a dark cave makes:
// none was struck in 33 hours of play (2026-12-08/09), and a piglin gives pearls for about one gold ingot in fifteen
// while the mine gave one raw gold an hour. In a warped forest nothing but endermen appears.
//
// `noteWarped` runs on every nether step: the forest nearest the gate among the chunk columns the server sent
// (host/chunk-biomes.js) is kept on the record, so the place is known by the time pearls are wanted.
// `stepPearlHunt` is the nether's step while `nether.pearlGoal` is set (dragon-stronghold.js `makeEyes` sets it):
// under the ground to the forest (fortress-tunnel.js, the same tunnel rule as to the fortress), up into it, and
// there the draw and the strike of stronghold/enderman-lure.js, from a hole of the Bot's own (pearl-post.js).
//
// The first hunt, live 2026-12-10 06:19-07:19 JST: sixty minutes, no pearl, three endermen struck once or twice
// each. The place was the column nearest the gate, which is the forest's edge: the tunnel came out on a ledge six
// blocks over the forest's floor at (1932, 72, 1812), beside the nether wastes (a ghast's fire killed the Bot at
// 06:22:39) and a piglin brute; for 35 of the minutes no enderman was within forty metres, and the ones the look
// drew could not come up the ledge. After 45 minutes the hunt was closed for three hours in favour of the
// overworld's caves, where no enderman had been struck in 33 hours. So:
// - the place is the forest's middle (`cores`: a column whose neighbours hold the forest too, and no other biome),
//   up to CORES of them some way apart, taken in turn from one trip to the next;
// - HUNT_MS with no pearl ends the trip, not the hunt: the Bot goes back for food and comes again to the next
//   place. TRIPS such trips in a row close the forest for REST_MS;
// - what the hunt sees is said every TALLY_MS (endermen, how near, how much higher or lower, other enemies, swings,
//   health lost), so the next change is made from numbers.
const { cell, center, held, live, pending } = require('../dragon-nether-portal')
const { nearby, recordStep, retrieve } = require('../dragon-nether-route')
const { tunnelStep } = require('./fortress-tunnel')
const { lureEnderman } = require('../stronghold/enderman-lure')
const { isSupportedFood } = require('../../actions/food')
const { NETHER_FOOD_MIN } = require('./nether-food')

const WARPED_FOREST = 180
const LOOK_MS = 30000
const NEARER_M = 32
const ARRIVED_M = 64
const SPOTS = 6
const OPEN_HEALTH = 16 // under this the lure in the open is not given
const HOME_M = 4
const SPOT_M = 48 // a kill place this near the stay's arrival is the stay's
const HUNT_MS = 45 * 60000
const AWAY_MS = 60000 // joined again after this long away: the time is not the stay's
const QUIET_MS = 15 * 60000 // no swing for this long, and the stay's time counts
const REST_MS = 3 * 60 * 60000
const TRIPS = 4 // trips in a row that ended with no pearl gained
const CORES = 3
const CORE_APART = 3 // chunk columns between two places
const OTHER_BIOMES = [8, 178, 179, 181] // nether wastes, soul sand valley, crimson forest, basalt deltas
const TALLY_MS = 20000
const HUNT_V = 2
const PICK_CELLS = 64 // the rock a stay at the forest opens: holes, and the ways between levels
const PEARL = 'minecraft:ender_pearl'
const KEEP_BATCH = 5
const COVER_MS = 25000

// Carried and stashed at home (valuables-bank.js).
const pearlsHeld = ctx => { const { stashed } = require('../valuables-bank'); return held(ctx, PEARL) + held(ctx, 'minecraft:ender_eye') + stashed(ctx, 'ender_pearl') + stashed(ctx, 'ender_eye') }
const food = ctx => (ctx.runtime.inventory()?.items ?? []).reduce((sum, i) => sum + (isSupportedFood(i.name, ctx.runtime.raw()) ? i.count : 0), 0)
const flat = (a, b) => Math.hypot(a.x - b.x, a.z - b.z)

// A column nearer the gate may be a long way behind the Bot. Keep the final stairs and
// the current hunt, but let a rejected approach be replaced even at that distance.
function onLastApproach (ctx, n) {
  const edge = n.warped, hunt = n.pearlHunt
  if (!edge || !hunt || !n.pearlGoal || n.returning) return false
  const key = `${edge.x},${edge.z}`, site = hunt.arrived?.site
  if (hunt.shutSites?.includes(key)) return false
  if (hunt.approach?.key !== key && !(site?.x === edge.x && site?.z === edge.z)) return false
  const feet = ctx.getFeet?.()
  return !!feet && flat(feet, edge) <= ARRIVED_M
}

function noteWarped (ctx, n, now = Date.now()) {
  const shared = ctx.shared ??= {}
  if (now - (shared.warpedLookAt ?? 0) < LOOK_MS) return n.warped ?? null
  shared.warpedLookAt = now
  let columns = []
  try { columns = ctx.runtime.host().world.biomeColumns?.(WARPED_FOREST) ?? [] } catch { columns = [] }
  const from = n.gate ?? ctx.getFeet()
  if (!from) return n.warped ?? null
  let best = null
  for (const column of columns) {
    const p = { x: column.x * 16 + 8, z: column.z * 16 + 8 }, d = flat(p, from)
    if (!best || d < best.d) best = { ...p, d: Math.round(d) }
  }
  if (best && (!n.warped || (best.d < n.warped.d - NEARER_M && !onLastApproach(ctx, n)))) {
    n.warped = { ...best, at: now }
    ctx.log?.(`プレイヤーモード: 歪んだ森を受信しました（${best.x}, ${best.z}・ネザーのゲートから ${best.d}m）。エンダーパールを集める場所として記録します`)
  }
  noteCores(ctx, n, columns, from)
  return n.warped ?? null
}

// The forest's middle among the columns received: a column counts one for itself and each neighbour that holds the
// forest, and one more for each of those that holds no other biome. The best CORES of them, CORE_APART columns from
// one another, nearest the gate first among equals. Kept on the record; replaced when a better middle is received.
function cores (columns, others, from) {
  const has = new Set(columns.map(c => `${c.x},${c.z}`))
  const mixed = new Set(others.map(c => `${c.x},${c.z}`))
  const scored = columns.map(c => {
    let score = 0
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) { const k = `${c.x + dx},${c.z + dz}`; if (has.has(k)) score += mixed.has(k) ? 1 : 2 }
    const p = { x: c.x * 16 + 8, z: c.z * 16 + 8 }
    return { ...p, cx: c.x, cz: c.z, score, d: Math.round(flat(p, from)) }
  }).sort((a, b) => b.score - a.score || a.d - b.d)
  const out = []
  for (const c of scored) {
    if (out.some(o => Math.max(Math.abs(o.cx - c.cx), Math.abs(o.cz - c.cz)) < CORE_APART)) continue
    out.push(c)
    if (out.length >= CORES) break
  }
  return out.map(({ x, z, score, d }) => ({ x, z, score, d }))
}

function noteCores (ctx, n, columns, from) {
  if (!columns.length) return
  let others = []
  try { const world = ctx.runtime.host().world; others = OTHER_BIOMES.flatMap(id => world.biomeColumns?.(id) ?? []) } catch { others = [] }
  const found = cores(columns, others, from)
  const best = found[0], old = n.warpedCores?.[0]
  if (!best || old && best.score <= old.score) return
  n.warpedCores = found
  ctx.log?.(`プレイヤーモード: 歪んだ森の奥を記録します（${found.map(c => `${c.x}, ${c.z}・まわりの森の列 ${c.score}/18・ゲートから ${c.d}m`).join(' ／ ')}・森のある列 ${columns.length}）`)
}

// The place of this trip: the middles in turn, the edge nearest the gate when no middle is on record.
// The edge is first: the tunnel is known to come out there, on a floor (the ledge of the first hunt). A middle is a
// place by its columns alone: the stairs to the best one, (1960, 1832), went down from Y114 to Y77 inside rock, met
// the wall of a bastion at (1969, 78, 1840) and had a floorless cavern below (「床なし 4962・溶岩 709」), and the one
// pickaxe was gone 14 m short (live 2026-12-10 09:47-09:49 JST).
function huntSite (n) {
  const cores = Array.isArray(n?.warpedCores) ? n.warpedCores : []
  const shut = new Set(n?.pearlHunt?.shutSites ?? [])
  const all = [...(n?.warped ? [n.warped] : []), ...cores.filter(c => !n?.warped || c.x !== n.warped.x || c.z !== n.warped.z)]
  const list = all.filter(c => !shut.has(`${c.x},${c.z}`))
  // The place a pearl last came in at, while it gives (`goodSite`, let go by a stay there with nothing struck).
  const good = n?.pearlHunt?.goodSite && list.find(c => `${c.x},${c.z}` === n.pearlHunt.goodSite)
  if (good) return good
  return list.length ? list[(n.pearlHunt?.turn ?? 0) % list.length] : all[0] ?? null
}

// A place the tunnel does not bring the Bot nearer to is shut for this hunt. Live 2026-12-10 13:22:50-13:26 JST the
// way to (1960, 1832) went back and forth every 2.5 s between 6-9 m and 11-16 m short at a bastion's wall of polished
// blackstone bricks (no pickaxe takes them), the same wall as at 09:49; moving all the while, it was no standstill.
// No new nearest by APPROACH_NEARER_M within APPROACH_MS: the place is left out (`shutSites`) and the next one is gone to.
const APPROACH_NEARER_M = 4
const APPROACH_MS = 5 * 60000
const APPROACH_GAP_MS = 2 * 60000

// The first block of natural air may only be a pocket at the foot of the stairs.
// A ghast on another floor can hold both the walk out and the lure here indefinitely.
function leaveBlindLanding (ctx, n, at, hunt, now) {
  const a = hunt.arrived, state = ctx.shared?.netherPearlPost
  if (!a?.site || a.gained || hunt.goodSite || hunt.bare || n.pearlPost || state?.ground || hunt.level?.to ||
      flat(at, a.cell) > HOME_M || Math.abs(at.y - a.cell.y) > HOME_M ||
      now - Math.max(a.entered ?? a.at, hunt.lookAt ?? 0, hunt.contactAt ?? 0, hunt.struckAt ?? 0) < 90000) return false
  const key = `${a.site.x},${a.site.z}`
  const shutSites = [...new Set([...(hunt.shutSites ?? []), key])]
  const next = huntSite({ ...n, pearlHunt: { ...hunt, shutSites } })
  if (!next || shutSites.includes(`${next.x},${next.z}`)) return false
  const { floorOk } = require('./tunnel-cells')
  const directions = [[1, 0], [-1, 0], [0, 1], [0, -1]]
  const walls = directions.filter(([dx, dz]) =>
    [0, 1].every(dy => floorOk(ctx.getBlock(at.x + dx, at.y + dy, at.z + dz))))
  // A stair can leave two open neighbours, both facing rock one step
  // beyond. Require received obstructions, never infer them from missing air.
  const pocket = walls.length === 2 && directions.every(([dx, dz]) =>
    [1, 2].some(d => floorOk(ctx.getBlock(at.x + dx * d, at.y + 1, at.z + dz * d))))
  if ((!pocket && walls.length < 3) || require('./pearl-post').openRays(ctx.getBlock, at) > 0) return false
  hunt.shutSites = shutSites
  hunt.sinceGain = (hunt.sinceGain ?? 0) + Math.max(0, a.seen - a.at)
  delete hunt.arrived
  delete hunt.level
  delete ctx.shared.netherPearlPost
  ctx.log?.(`プレイヤーモード: 階段の先が岩に囲まれ、エンダーマンを見通せないため、地下通路から別の森の地点（${next.x}, ${next.z}）へ移ります`)
  return true
}

function approachStalled (ctx, hunt, site, at, now) {
  const key = `${site.x},${site.z}`, d = flat(at, site)
  const a = hunt.approach
  // A gap in the approach (a stay, a trip for supplies, a fight) begins it again.
  if (!a || a.key !== key || now - (a.last ?? a.since) > APPROACH_GAP_MS) { hunt.approach = { key, best: d, low: at.y, since: now, last: now }; return false }
  a.last = now
  // Stairs down to the forest's floor are a way nearer too.
  if (d <= a.best - APPROACH_NEARER_M || at.y <= (a.low ?? at.y) - APPROACH_NEARER_M) { a.best = Math.min(a.best, d); a.low = Math.min(a.low ?? at.y, at.y); a.since = now; return false }
  if (now - a.since < APPROACH_MS) return false
  hunt.shutSites = [...new Set([...(hunt.shutSites ?? []), key])]
  delete hunt.approach
  ctx.log?.(`プレイヤーモード: 歪んだ森の（${site.x}, ${site.z}）へは地下通路が ${APPROACH_MS / 60000} 分近づかない（いちばん近くて ${Math.round(a.best)}m）ため、この場所は使わず次の場所へ移ります`)
  return true
}

// A place behind a wall no pickaxe takes is left out too: live 2026-12-11 10:53-10:59 JST the way to (2008, 1864)
// turned 169 times at a bastion's polished blackstone bricks (x 2001-2010, z 1835-1842) until the pickaxes ran out,
// coming 4 m nearer now and then, so approachStalled did not fire. TURNS_SHUT turns of the tunnel within its window
// (fortress-tunnel.js `turned`) shut the place.
const TURNS_SHUT = 40
const TURNS_NEARER_MS = 2 * 60000
function turnsOnly (ctx, n, hunt, site, now) {
  const plan = n.fortressTunnel
  if (!plan || plan.goal?.x !== site.x || plan.goal?.z !== site.z) return false
  const turned = (plan.turned ?? []).filter(t => now - t < 5 * 60000)
  if (turned.length < TURNS_SHUT) return false
  // Turns made while the way still comes nearer (out of a bastion's wall the Bot stood in, live 2026-12-11 11:14:30
  // JST) are the way's, not the place's.
  if (hunt.approach?.key === `${site.x},${site.z}` && now - hunt.approach.since < TURNS_NEARER_MS) return false
  const key = `${site.x},${site.z}`
  hunt.shutSites = [...new Set([...(hunt.shutSites ?? []), key])]
  delete plan.turned
  delete hunt.approach
  ctx.log?.(`プレイヤーモード: 歪んだ森の（${site.x}, ${site.z}）へは地下通路が掘れない壁で ${turned.length} 回向きを変えたため、この場所は使わず次の場所へ移ります`)
  return true
}

// Armour points the home's chests and the mines' rooms would give the empty slots (armor-at-hand.js).
const BARE_QUIET_MS = 10 * 60000
const BOOTS_LOW = 8 // golden boots' uses left at which the stay ends
const BARE_POINTS = 3
function armourAtHome (ctx) {
  try {
    const origin = ctx.shared?.playerHouse?.origin
    if (!origin) return 0
    const worn = ctx.runtime.armor?.()?.worn ?? []
    const carried = ctx.runtime.inventory?.()?.items ?? []
    const mining = require('../mining/mine-controller')
    const near = { x: origin.x + 3.5, y: origin.y + 1, z: origin.z + 3.5 }
    return require('./armor-at-hand').pieces(ctx.shared, near, worn, carried, { mined: m => mining.storedInMines?.(ctx, m) ?? 0 }).reduce((sum, p) => sum + p.points, 0)
  } catch { return 0 }
}

// The last pearl item seen on the ground, for the place a pearl came in (`shared.netherPearlSeen`).
const DROP_MS = 3 * 60000
function seenPearl (ctx, drops, now) {
  const d = (drops ?? []).find(a => a?.position)
  if (d && ctx.shared) ctx.shared.netherPearlSeen = { cell: { x: Math.floor(d.position.x), y: Math.floor(d.position.y + 0.05), z: Math.floor(d.position.z) }, at: now }
}

// What the biome reader took in, said once an hour. The reader was written without a captured packet
// (host/chunk-biomes.js) and the pearl hunt stands on it: with this line its work is seen before the pearls are
// wanted, in the overworld too (the pond by the house lies in a swamp).
const REPORT_MS = 60 * 60000
const KNOWN = { 1: '平原', 4: '森', 6: '沼地', 7: '川', 8: 'ネザーの荒地', 178: 'ソウルサンドの谷', 179: '真紅の森', 180: '歪んだ森', 181: '玄武岩の三角州' }
function biomeReport (ctx, now = Date.now()) {
  const shared = ctx.shared ??= {}
  // An hour for each dimension: the overworld's line (22:53 JST, 「117 列…沼地 99」) kept the nether's back until the
  // tunnel was done.
  let dim = '?'
  try { dim = ctx.runtime.raw?.()?.dimension ?? '?' } catch { dim = '?' }
  const said = shared.biomeReportAt && typeof shared.biomeReportAt === 'object' ? shared.biomeReportAt : shared.biomeReportAt = {}
  if (now - (said[dim] ?? -Infinity) < REPORT_MS) return null
  let world = null, stats = null
  try { world = ctx.runtime.host().world; stats = world.stats?.() } catch { return null }
  if (!stats || !Number.isFinite(stats.biomeColumns) || !Number.isFinite(stats.biomeErrors)) return null
  // A dimension just entered has few columns yet.
  if (stats.biomeColumns + stats.biomeErrors < 16) return null
  said[dim] = now
  const seen = Object.entries(KNOWN).map(([id, name]) => { let n = 0; try { n = world.biomeColumns?.(Number(id))?.length ?? 0 } catch { n = 0 } return [name, n] }).filter(([, n]) => n > 0).map(([name, n]) => `${name} ${n}`)
  // One column holds several biomes, so the counts add up to more than the columns (541 columns: 541, 108, 43 and 139).
  const text = `受信したチャンクのバイオームを ${stats.biomeColumns} 列読みました（読めなかった列 ${stats.biomeErrors}・そのバイオームがある列の数は ${seen.length ? seen.join('、') : '名前を知っているものなし'}）`
  ctx.log?.(`プレイヤーモード: ${text}`)
  return text
}

// Whether the forest is a way to pearls now: known, and not closed within REST_MS. A close of the older rule (one
// trip of 45 minutes at the forest's edge) does not count.
const huntOpen = (n, now = Date.now()) => Boolean(n?.warped) && !(n.pearlHuntSpent && n.pearlHuntClosed === HUNT_V && now - n.pearlHuntSpent < REST_MS)

// The trip ends with no pearl gained. The next one goes to the next place; TRIPS of them in a row and the forest is
// closed for REST_MS (`closes`: at once, when there is no place to go to).
function giveUp (ctx, n, why, now, { closes = false } = {}) {
  const hunt = n.pearlHunt ??= {}
  hunt.trips = (hunt.trips ?? 0) + 1
  hunt.barren = (hunt.barren ?? 0) + 1
  // The next place in turn only when this one gave the sword nothing to strike: a place where endermen came to
  // the sword is come back to (`turn` chooses the place, huntSite).
  const gave = hunt.arrived && ((hunt.swings ?? 0) > (hunt.arrived.swings ?? 0) || (hunt.worn ?? 0) > (hunt.arrived.worn ?? 0) || hunt.arrived.gained)
  const turnBefore = hunt.turn ?? 0
  if (!gave) hunt.turn = turnBefore + 1
  if (!gave && hunt.arrived?.site && hunt.goodSite === `${hunt.arrived.site.x},${hunt.arrived.site.z}`) delete hunt.goodSite
  hunt.sinceGain = 0
  // Kept for resumeHunt: a stay let go on goes on where it stood, not by the tunnel's way in again.
  hunt.left = hunt.arrived ? { ...hunt.arrived, at: now, seen: now, turn: turnBefore } : null
  delete hunt.arrived
  delete n.pearlPost
  n.returning = 'pearls_none'
  if (closes || hunt.barren >= TRIPS) {
    n.pearlHuntSpent = now
    n.pearlHuntClosed = HUNT_V
    hunt.barren = 0
    ctx.log?.(`プレイヤーモード: 歪んだ森でのエンダーパール集めをやめます（${why}）。${Math.round(REST_MS / 3600000)} 時間はほかの方法で集めます`)
    return pending('歪んだ森での収集をやめて地上へ戻ります')
  }
  const next = huntSite(n)
  ctx.log?.(`プレイヤーモード: 歪んだ森のこの場所でのエンダーパール集めを切り上げます（${why}）。補給に戻り、次は森の（${next ? `${next.x}, ${next.z}` : '未定'}）で集めます（パールなしの往復 ${hunt.barren}/${TRIPS} 回）`)
  return pending('歪んだ森のこの場所を切り上げて補給に戻ります')
}

// A walk back for supplies begun with no pearl is let go once when swings were made since the last time it was let
// go, the sword was at work within QUIET_MS, and the Bot can stay (health, food, some armour worn): the trip home and
// back is half an hour, and the place has begun to give. Live 2026-12-10 12:08:38 JST the stay ended 「この 15 分は剣も
// 振れていません」 and was let go 0.4 s later on the total of the stay's swings (16): the two rules read different
// clocks, and the Bot stayed 45 more minutes for one kill, lost its last armour and came out at 11 health.
// → true when the hunt goes on.
function resumeHunt (ctx, n, now = Date.now()) {
  const hunt = n?.pearlHunt
  if (n?.returning !== 'pearls_none' || !n.pearlGoal || !hunt || !huntOpen(n)) return false
  if (!((hunt.swings ?? 0) > (hunt.resumed ?? 0))) return false
  if (!(now - Math.max(hunt.struckAt ?? 0, hunt.contactAt ?? 0) <= QUIET_MS)) return false
  if (!wornArmour(ctx)) return false
  if (!(ctx.runtime.raw().health > 12) || food(ctx) < NETHER_FOOD_MIN) return false
  hunt.resumed = hunt.swings
  // Live 2026-12-10 13:21:56-13:25 JST the stay let go on had lost its arrival: the tunnel's step took the Bot back
  // to dig stairs toward the place, 10 to 15 m off, for minutes.
  // The place it stood on stays its place (13:21:56 the next place in turn, the bastion's, was kept).
  if (hunt.left) { const { turn, ...left } = hunt.left; hunt.arrived = left; hunt.turn = turn }
  delete hunt.left
  hunt.barren = Math.max(0, (hunt.barren ?? 0) - 1)
  n.returning = null
  ctx.log?.(`プレイヤーモード: 剣がエンダーマンに当たり始めているため（${hunt.swings} 回）、補給には戻らず歪んだ森での狩りを続けます`)
  return true
}

// Pieces of armour worn (the received armour slots), or true while they are not received.
function wornArmour (ctx) {
  let worn = null
  try { worn = ctx.runtime.armor?.()?.worn ?? null } catch { worn = null }
  if (!Array.isArray(worn)) return true
  return worn.some(piece => /_(?:helmet|chestplate|leggings|boots)$/.test(piece?.name ?? ''))
}

// What the hunt sees, every TALLY_MS: the next change to it is made from these numbers.
function tally (ctx, n, hunt, at, have, target, t) {
  const health = ctx.runtime.raw()?.health
  if (Number.isFinite(health)) { if (Number.isFinite(hunt.health) && health < hunt.health) hunt.hurt = (hunt.hurt ?? 0) + hunt.health - health; hunt.health = health }
  if (t - (hunt.talliedAt ?? 0) < TALLY_MS) return
  hunt.talliedAt = t
  let actors = []
  try { actors = ctx.runtime.host().entities.snapshot({ kind: 'all' }).filter(a => a.alive && a.position && a.dimension === 'nether') } catch { actors = [] }
  const feet = ctx.getFeet()
  const far = a => Math.hypot(a.position.x - feet.x, a.position.y - feet.y, a.position.z - feet.z)
  const endermen = actors.filter(a => a.entityType === 'minecraft:enderman').sort((a, b) => far(a) - far(b))
  const others = {}
  for (const a of actors) if (a.kind !== 'item' && a.entityType && a.entityType !== 'minecraft:enderman' && !/player|item|xp_orb|arrow|fireball/.test(a.entityType) && far(a) <= 48) others[a.entityType.replace(/^minecraft:/, '')] = (others[a.entityType.replace(/^minecraft:/, '')] ?? 0) + 1
  const near = endermen[0]
  const post = n.pearlPost?.ready ? `あり（${n.pearlPost.cells.at(-1).x}, ${n.pearlPost.cells.at(-1).y}, ${n.pearlPost.cells.at(-1).z}）` : 'なし'
  ctx.log?.(`プレイヤーモード: 歪んだ森の様子（足 ${at.x}, ${at.y}, ${at.z}・着いてから ${Math.round(((hunt.sinceGain ?? 0) + t - hunt.arrived.at) / 60000)} 分）: エンダーマン ${endermen.length} 体${near ? `（いちばん近い個体 ${Math.round(far(near))}m・高さの差 ${Math.round(near.position.y - feet.y)}）` : ''}、ほかの敵 ${Object.entries(others).map(([name, count]) => `${name} ${count}`).join('・') || 'なし'}、剣を振った回数 ${hunt.swings ?? 0}${hunt.misses ? `（振れなかった ${hunt.misses} 回・${hunt.missWhy}）` : ''}、剣の減り ${hunt.worn ?? 0}${hunt.dropsSeen ? `、落ちたパールを見た数 ${hunt.dropsSeen}` : ''}、見つめた回数 ${hunt.looks ?? 0}（来られる相手へ ${hunt.draws ?? 0}）、減った体力 ${Math.round((hunt.hurt ?? 0) * 10) / 10}、待つ横穴 ${post}、パール ${have}/${target}`)
}

async function stepPearlHunt (ctx, n, { target, now = Date.now } = {}) {
  const at = cell(ctx.getFeet()), have = pearlsHeld(ctx), hunt = n.pearlHunt ??= {}
  // A hunt of the older rule begins again: its minutes were counted toward a three-hour close.
  if (hunt.v !== HUNT_V) { for (const k of Object.keys(hunt)) delete hunt[k]; hunt.v = HUNT_V; delete n.pearlPost }
  // Under the lid dug for a ghast (ghast-pit.js): its wait and its way out before any other step.
  const pitted = await require('./ghast-pit').stay(ctx, n, { now: now() })
  if (pitted) return pending(pitted)
  if (have >= target) { n.returning = 'pearls'; return pending('必要なエンダーパールを確認したため地上へ戻ります') }
  // Food alone does not take the Bot out among the endermen it has just drawn: their anger passes first. Live 2027-01-01
  // 21:35:26 JST the meal that left seven sent it out of the shelter at once, with four about, and it died in six seconds.
  if (ctx.runtime.raw().health > 12 && food(ctx) < NETHER_FOOD_MIN && n.pearlPost?.ready && n.pearlPost.cells.some(c => at.y === c.y && flat(at, c) === 0) &&
      now() - Math.max(hunt.lookAt ?? -Infinity, hunt.contactAt ?? -Infinity) < COVER_MS) return pending('食料が少ないため、誘った相手が落ち着いてから横穴を出て戻ります')
  if (ctx.runtime.raw().health <= 12 || food(ctx) < NETHER_FOOD_MIN) { n.returning = 'supplies'; return pending('体力・食料から退路へ戻ります') }
  // Golden boots about to break, with no other pair carried: piglins turn on the Bot, the tunnel home too. Live
  // 2026-12-11 18:03 JST they stood at 4/91 (one use an enderman's blow), eleven pearls got.
  const boots = (ctx.runtime.armor?.()?.worn ?? []).find(p => p?.name === 'minecraft:golden_boots')
  if (boots?.durabilityKnown === true && boots.durabilityRemaining <= BOOTS_LOW && held(ctx, 'minecraft:golden_boots') < 1) {
    n.returning = 'supplies'
    ctx.log?.(`プレイヤーモード: 金のブーツの残りが ${boots.durabilityRemaining} 回で、壊れるとピグリンに襲われるため、地上へ戻ります（パール ${have}/${target}）`)
    return pending('金のブーツが壊れる前に地上へ戻ります')
  }
  const drops = nearby(ctx, 40).filter(a => a.kind === 'item' && a.name === PEARL)
  seenPearl(ctx, drops, now())
  const loot = await retrieve(ctx, n, drops)
  if (loot) return loot
  // One that no walk leads to (pearl-drop.js): said once, and gone to by the route that digs and stacks.
  const fetched = await require('./pearl-drop').step(ctx, at, drops, hunt, { pending, now: now(), alive: () => live(ctx) })
  if (fetched) return fetched
  const site = huntSite(n)
  if (!site) {
    if (n.forestSearch && !n.returning) {
      const threats = nearby(ctx, 10).filter(a => a.kind !== 'item' && a.hostile)
      const spare = await require('./hunt-sword').fortressSword(ctx, n, at, threats, pending)
      if (spare) return spare
    }
    const scout = await require('./warped-scout').search(ctx, n, at, { now: now() })
    if (scout) return scout
    return giveUp(ctx, n, '場所の記録がありません', now(), { closes: true })
  }
  // A sword about to break is made again where the Bot stands, from the bag (hunt-sword.js); the tunnel's own cells
  // are kept free of the table.
  const dugCells = new Set(Array.isArray(n.fortressTunnel?.dug) ? n.fortressTunnel.dug : [])
  const sword = await require('./hunt-sword').makeSword(ctx, n, { pending, now: now(), keepOut: c => dugCells.has(`${c.x},${c.y},${c.z}`) })
  if (sword) return sword
  // Gold for the boots from the ore near the feet while none is worn (hunt-gold.js): piglins leave a gold-shod Bot alone.
  const gold = await require('./hunt-gold').step(ctx, at, hunt, { pending, now: now(), alive: () => live(ctx), keepOut: c => dugCells.has(`${c.x},${c.y},${c.z}`) })
  if (gold) return gold
  // A new trip (after a death, or back with supplies) goes the way again: the place it stood is far behind.
  if (hunt.arrived && flat(at, hunt.arrived.cell) > ARRIVED_M) {
    hunt.sinceGain = (hunt.sinceGain ?? 0) + Math.max(0, hunt.arrived.seen - hunt.arrived.at)
    delete hunt.arrived
    if (n.fortressTunnel?.goal?.x === site.x && n.fortressTunnel.goal.z === site.z) delete n.fortressTunnel.done
  }
  // A better middle received since (the columns come in as the Bot nears the forest): the hunt goes on to it.
  const stood = hunt.arrived?.site
  if (stood && (stood.x !== site.x || stood.z !== site.z) && flat(at, site) > ARRIVED_M) {
    hunt.sinceGain = (hunt.sinceGain ?? 0) + Math.max(0, hunt.arrived.seen - hunt.arrived.at)
    delete hunt.arrived
    delete n.pearlPost
    ctx.log?.(`プレイヤーモード: 歪んだ森のもっと奥（${site.x}, ${site.z}）を受信したため、そこへ移ります（足 ${at.x}, ${at.y}, ${at.z}・あと ${Math.round(flat(at, site))}m）`)
  }
  if (!hunt.arrived && approachStalled(ctx, hunt, site, at, now())) return pending('地下通路が近づかない場所をやめ、次の場所へ移ります')
  if (!hunt.arrived && turnsOnly(ctx, n, hunt, site, now())) return pending('掘れない壁で向きを変えてばかりの場所をやめ、次の場所へ移ります')
  // The tunnel's end of an earlier stay is no end now: far from the place with no stay begun, the way is taken up
  // again. Live 2026-12-11 10:47:48 JST, four seconds into the nether, the plan for (1912, 1848) still said done from
  // the stay before, the step answered nothing, and the place was given up 「地下通路が森の 391m 手前で進めません」.
  const plan = n.fortressTunnel
  if (!hunt.arrived && plan?.done && !plan.walled && plan.goal?.x === site.x && plan.goal?.z === site.z && flat(at, site) > ARRIVED_M) { delete plan.done; delete plan.path }
  if (!hunt.arrived) {
    const dug = await tunnelStep(ctx, n, at, site, { pending, walk: p => live(ctx) && ctx.hands.walk(center(p)), recordStep, to: '歪んだ森' })
    if (dug) return dug
    if (flat(at, site) > ARRIVED_M) return giveUp(ctx, n, `地下通路が森の ${Math.round(flat(at, site))}m 手前で進めません`, now())
    delete hunt.approach
    hunt.arrived = { at: now(), seen: now(), entered: now(), pearls: have, carriedIn: held(ctx, PEARL), cell: at, site: { x: site.x, z: site.z }, swings: hunt.swings ?? 0, worn: hunt.worn ?? 0 }
    delete n.pearlPost
    delete hunt.level
    ctx.log?.(`プレイヤーモード: 歪んだ森に着きました（${at.x}, ${at.y}, ${at.z}・目当ての場所 ${site.x}, ${site.z} まで ${Math.round(flat(at, site))}m）。エンダーマンを誘って剣で倒し、パールを集めます（${have}/${target}）`)
  }
  if (have > hunt.arrived.pearls) {
    hunt.arrived.pearls = have; hunt.arrived.at = now(); hunt.sinceGain = 0; hunt.barren = 0; hunt.arrived.gained = true
    // Where a pearl came in is where hunt-level goes back to when nothing is seen, before the tunnel's exit: live
    // 2026-12-11 02:52 JST it went back to the exit (1915, 60, 1850), shut in by rock, from which no hole and no open
    // floor within 24 m was found, while the kill of 02:46:55 had been made from (1932, 64, 1820).
    // The place is where the pearl lay (seen within DROP_MS), else the feet: live 13:28:44 JST the kill was by (1936,
    // 67, 1844) and the gain was first counted at 13:29:44 after the heal, in the tunnel at (1927, 77, 1839).
    const drop = ctx.shared?.netherPearlSeen
    const where = drop && now() - drop.at <= DROP_MS ? drop.cell : at
    hunt.spots = [...(hunt.spots ?? []), { x: where.x, y: where.y, z: where.z }].slice(-SPOTS)
    // A new pearl begins the level rule's count again (hunt-level.js MOVES).
    delete hunt.level
    if (hunt.arrived.site) hunt.goodSite = `${hunt.arrived.site.x},${hunt.arrived.site.z}`
  }
  // A meal may be eaten well after a pickup. Raw drops can keep the Bot alive
  // but do not replenish the cooked reserve for the return journey.
  const gained = held(ctx, PEARL) - hunt.arrived.carriedIn
  if (gained > 0 && require('./pearl-shelter').required(ctx) && n.roundTrip && n.gate &&
      ctx.shared?.playerBase && typeof ctx.supplies?.store === 'function' && !(n.stashSkipUntil > now())) {
    const bag = ctx.runtime.inventory()
    if (bag?.known && !bag.uncertain && !ctx.shared.inventoryUncertain) {
      const cooked = require('../dragon-supply-kit').count('food', bag.items)
      if (cooked < NETHER_FOOD_MIN || (gained >= KEEP_BATCH && target - have >= 3)) {
        const inside = n.pearlPost?.ready && n.pearlPost.cells.some(c => at.y === c.y && flat(at, c) === 0)
        if (inside && now() - Math.max(hunt.lookAt ?? -Infinity, hunt.contactAt ?? -Infinity) < COVER_MS) {
          return pending('回収したパールを持ち帰る前に、誘った相手を横穴の中で警戒します')
        }
        n.returning = 'secure_pearls'
        const reason = cooked < NETHER_FOOD_MIN ? `調理済みの食料が残り${cooked}食のため` : `エンダーパールを${gained}個回収したため`
        return pending(`${reason}、パールを拠点のチェストへ運びます（合計${have}/${target}個）`)
      }
    }
  }
  // Time the hunt's step did not run for long (the PC down, the Bot not connected) is not the stay's: live 2026-12-11
  // 10:34:25 JST, back after seven hours offline, the stay ended at once 「45 分パールが増えず…」.
  // Told by the connection: a new one since the last step (the Bot joined again) and a gap of over AWAY_MS.
  const conn = ctx.runtime.raw?.()?.connectionId ?? null
  const away = now() - (hunt.arrived.seen ?? now())
  const rejoined = conn && hunt.arrived.conn && conn !== hunt.arrived.conn
  if (conn) hunt.arrived.conn = conn
  if (rejoined && away > AWAY_MS) {
    hunt.arrived.at += away
    hunt.arrived.entered = (hunt.arrived.entered ?? hunt.arrived.at) + away
    ctx.log?.(`プレイヤーモード: 歪んだ森での狩りが ${Math.round(away / 60000)} 分止まっていたため、その時間は滞在の時間に数えません`)
  }
  hunt.arrived.seen = now()
  // The stay ends after HUNT_MS with no pearl, but not while the sword is at work: an enderman takes seven swings
  // and jumps away between them (live 2026-12-10 10:41-10:44 JST: the first four hits of the day came in the 41st
  // to 43rd minute of the stay, and the older rule ended it at the 45th).
  if ((hunt.swings ?? 0) > (hunt.swingsSeen ?? 0)) { hunt.swingsSeen = hunt.swings; hunt.struckAt = now() }
  // The fight's own blows are read from the sword's wear (hunt-sword `wear`: `hunt.worn`, `contactAt`).
  require('./hunt-sword').wear(hunt, ctx.runtime?.inventory?.()?.items ?? [], now())
  // The quiet is counted from the arrival too: back from supplies with the stay's earlier minutes counted, the stay
  // ended 51 s after the Bot came out of the tunnel (live 2026-12-10 13:21:04-13:21:56 JST, 「着いてから 44 分」).
  if ((hunt.sinceGain ?? 0) + now() - hunt.arrived.at > HUNT_MS && now() - Math.max(hunt.struckAt ?? 0, hunt.contactAt ?? 0, hunt.arrived.entered ?? 0) > QUIET_MS) return giveUp(ctx, n, `${Math.round(HUNT_MS / 60000)} 分パールが増えず、この ${Math.round(QUIET_MS / 60000)} 分は剣も振れていません`, now())
  tally(ctx, n, hunt, at, have, target, now())
  // With the pigmen holding the area's room and no enderman in sight: away along the tunnel for a minute, and back
  // (pigman-flush.js, which judges itself after a few tries).
  const flushed = await require('./pigman-flush').step(ctx, n, at, hunt, site, { pending, now: now(), walk: p => live(ctx) && ctx.hands.walk(center(p)), recordStep, alive: () => live(ctx) })
  if (flushed) return flushed
  // The hole and the way to the endermen's level are dug: with the uses for rock nearly gone a stone pickaxe is made
  // here from the bag, as the tunnel does on its way (tunnel-picks.js). Live 2026-12-10 10:20:58 JST the bag's last
  // stone pickaxe was gone at the forest, the dig was refused six times, cobblestone 57 and sticks 2 were carried.
  const picks = await require('./tunnel-picks').makePicks(ctx, n.fortressTunnel, { toOpen: PICK_CELLS, pending, now: now() })
  if (picks) return picks
  // Endermen seen only above or below the feet: to their level first (hunt-level.js).
  const spot = (hunt.spots ?? []).filter(p => flat(p, hunt.arrived.cell) <= SPOT_M).at(-1) ?? null
  hunt.homeIsKill = !!spot
  // No armour worn but gold, or low health: no change of level, and no lure in the open (below).
  const armour = ctx.runtime.armor?.()
  hunt.bare = armour?.known === true && !(armour.worn ?? []).some(p => /_(?:helmet|chestplate|leggings|boots)$/.test(p?.name ?? '') && !/golden_/.test(p?.name ?? ''))
  // A ghast about holds the lure in the open as well (hunt-level holds its moves for it).
  const ghast = require('./hunt-level').ghastNear(ctx, ctx.getFeet())
  const frail = hunt.bare || Number(ctx.runtime.raw?.()?.health) < OPEN_HEALTH || ghast
  const moved = await require('./hunt-level').step(ctx, n, at, hunt, { pending, now: now(), alive: () => live(ctx), home: spot ?? hunt.arrived.cell })
  if (moved) return moved
  // Bare, nothing struck for BARE_QUIET_MS and armour to be had at home or in the mines: back for it now, not at
  // the stay's end (live 2026-12-11 11:30-11:39 JST, golden boots only, nine minutes in a hole with the one enderman
  // in sight 33-38 m off and 13-23 below).
  // Counted from the hunt's own swings at endermen only: the sword's wear (`contactAt`) is any fight's, and hoglins
  // fought at the hole held the clock back (live 11:42 and 11:44:59 JST).
  if (hunt.bare && now() - Math.max(hunt.struckAt ?? 0, hunt.arrived.entered ?? 0) > BARE_QUIET_MS && armourAtHome(ctx) >= BARE_POINTS) {
    n.returning = 'supplies'
    ctx.log?.(`プレイヤーモード: 防具が金のブーツだけで ${Math.round(BARE_QUIET_MS / 60000)} 分剣を振れていないため、家と採掘場の材料で防具を作りに戻ります（パール ${have}/${target}）`)
    return pending('防具を作りに地上へ戻ります')
  }
  // From a hole of its own, two cells deep and two high, where an enderman does not follow (pearl-post.js).
  const posted = await require('./pearl-post').step(ctx, n, at, { pending, hunt, now: now() })
  if (posted) return posted
  if (leaveBlindLanding(ctx, n, at, hunt, now())) return pending('横穴を作れない行き止まりを離れ、森の別の地点へ向かいます')
  // No hole here and no armour but gold: not in the open (live 2026-12-11 11:16:14 JST, an enderman's five blows of
  // 4.46 in 6.6 s, dead 25 s after arriving). Back to where a hole served, else wait for the fight to come to the Bot.
  if (frail) {
    const home = spot ?? hunt.arrived.cell
    const why = hunt.bare ? '防具が少ないため' : ghast ? 'ガストがいるため' : `体力が ${Math.round(Number(ctx.runtime.raw?.()?.health) * 10) / 10} と少ないため`
    if (Math.hypot(at.x - home.x, at.y - home.y, at.z - home.z) > HOME_M) {
      // With a ghast about, under a lid here; and never up to it by pillars in the ghast's sight (ghast-pit.js).
      const dug = ghast ? await require('./ghast-pit').enter(ctx, n, { now: now() }) : null
      if (dug) return pending(dug)
      if (ghast && home.y - at.y > HOME_M) return pending(`${why}、上の横穴を掘れる所（${home.x}, ${home.y}, ${home.z}）へは柱で登らず、いなくなるのを待ちます`)
      const hop = await require('./place-approach').approach(ctx, at, home, { name: '横穴を掘れる所', alive: () => live(ctx), now: now(), upTo: 2 })
      if (hop !== null) return pending(`${why}開けた所では誘わず、横穴を掘れる所（${home.x}, ${home.y}, ${home.z}）へ戻ります`)
    }
    return pending(`${why}開けた所では誘わず、エンダーマンが近くに来るのを待ちます`)
  }
  if (require('./pearl-shelter').required(ctx)) return pending('エンダーマンを安全に誘えるよう、森の床と横穴を作れる場所を探します')
  // In the open, as before. The swing is refused while the fight itself holds the sword, or at ten health and under.
  let lured = null
  try { lured = await lureEnderman({ ...ctx, cancelled: () => !live(ctx) }, { dimension: 'nether', signal: ctx.signal, working: pending, openField: true }) } catch (error) {
    hunt.misses = (hunt.misses ?? 0) + 1
    hunt.missWhy = String(error?.message ?? error).slice(0, 40)
    return pending('エンダーマンを剣で狙い直します')
  }
  if (lured.result) { count(hunt, ctx, lured.mob); return lured.result }
  return pending('歪んだ森でエンダーマンが近くに現れるのを待ちます')
}

// A swing when the enderman was in the sword's reach, a look otherwise (enderman-lure.js).
function count (hunt, ctx, mob) {
  const feet = ctx.getFeet()
  if (!mob?.position || !feet) return
  if (Math.hypot(mob.position.x - feet.x, mob.position.y - feet.y, mob.position.z - feet.z) <= 2.9) hunt.swings = (hunt.swings ?? 0) + 1
  else hunt.looks = (hunt.looks ?? 0) + 1
}

module.exports = { seenPearl, noteWarped, biomeReport, huntOpen, huntSite, cores, stepPearlHunt, resumeHunt, pearlsHeld, QUIET_MS, WARPED_FOREST, HUNT_MS, REST_MS, REPORT_MS, TRIPS, TALLY_MS, HUNT_V }
