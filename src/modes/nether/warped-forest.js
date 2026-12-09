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
// there the draw and the strike of stronghold/enderman-lure.js. HUNT_MS with no pearl gained ends the hunt for
// REST_MS, and the pearls are looked for as before (the overworld's caves).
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
const HUNT_MS = 45 * 60000
const REST_MS = 3 * 60 * 60000
const PEARL = 'minecraft:ender_pearl'

const pearlsHeld = ctx => held(ctx, PEARL) + held(ctx, 'minecraft:ender_eye')
const food = ctx => (ctx.runtime.inventory()?.items ?? []).reduce((sum, i) => sum + (isSupportedFood(i.name, ctx.runtime.raw()) ? i.count : 0), 0)
const flat = (a, b) => Math.hypot(a.x - b.x, a.z - b.z)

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
  if (best && (!n.warped || best.d < n.warped.d - NEARER_M)) {
    n.warped = { ...best, at: now }
    ctx.log?.(`プレイヤーモード: 歪んだ森を受信しました（${best.x}, ${best.z}・ネザーのゲートから ${best.d}m）。エンダーパールを集める場所として記録します`)
  }
  return n.warped ?? null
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

// Whether the forest is a way to pearls now: known, and not given up within REST_MS.
const huntOpen = (n, now = Date.now()) => Boolean(n?.warped) && !(n.pearlHuntSpent && now - n.pearlHuntSpent < REST_MS)

function giveUp (ctx, n, why, now) {
  n.pearlHuntSpent = now
  n.returning = 'pearls_none'
  ctx.log?.(`プレイヤーモード: 歪んだ森でのエンダーパール集めをやめます（${why}）。${Math.round(REST_MS / 3600000)} 時間はほかの方法で集めます`)
  return pending('歪んだ森での収集をやめて地上へ戻ります')
}

async function stepPearlHunt (ctx, n, { target, now = Date.now } = {}) {
  const at = cell(ctx.getFeet()), have = pearlsHeld(ctx), hunt = n.pearlHunt ??= {}
  if (have >= target) { n.returning = 'pearls'; return pending('必要なエンダーパールを確認したため地上へ戻ります') }
  if (ctx.runtime.raw().health <= 12 || food(ctx) < NETHER_FOOD_MIN) { n.returning = 'supplies'; return pending('体力・食料から退路へ戻ります') }
  const drops = nearby(ctx, 40).filter(a => a.kind === 'item' && a.name === PEARL)
  const loot = await retrieve(ctx, n, drops)
  if (loot) return loot
  const site = n.warped
  if (!site) return giveUp(ctx, n, '場所の記録がありません', now())
  // A new trip (after a death, or back with supplies) goes the way again: the place it stood is far behind.
  if (hunt.arrived && flat(at, hunt.arrived.cell) > ARRIVED_M) {
    hunt.sinceGain = (hunt.sinceGain ?? 0) + Math.max(0, hunt.arrived.seen - hunt.arrived.at)
    delete hunt.arrived
    if (n.fortressTunnel?.goal?.x === site.x && n.fortressTunnel.goal.z === site.z) delete n.fortressTunnel.done
  }
  if (!hunt.arrived) {
    const dug = await tunnelStep(ctx, n, at, site, { pending, walk: p => live(ctx) && ctx.hands.walk(center(p)), recordStep })
    if (dug) return dug
    if (flat(at, site) > ARRIVED_M) return giveUp(ctx, n, `地下通路が森の ${Math.round(flat(at, site))}m 手前で進めません`, now())
    hunt.arrived = { at: now(), seen: now(), pearls: have, cell: at }
    ctx.log?.(`プレイヤーモード: 歪んだ森に着きました（${at.x}, ${at.y}, ${at.z}）。エンダーマンを誘って剣で倒し、パールを集めます（${have}/${target}）`)
  }
  if (have > hunt.arrived.pearls) { hunt.arrived.pearls = have; hunt.arrived.at = now(); hunt.sinceGain = 0 }
  hunt.arrived.seen = now()
  if ((hunt.sinceGain ?? 0) + now() - hunt.arrived.at > HUNT_MS) return giveUp(ctx, n, `${Math.round(HUNT_MS / 60000)} 分パールが増えません`, now())
  const { result } = await lureEnderman({ ...ctx, cancelled: () => !live(ctx) }, { dimension: 'nether', signal: ctx.signal, working: pending, openField: true })
  if (result) return result
  return pending('歪んだ森でエンダーマンが近くに現れるのを待ちます')
}

module.exports = { noteWarped, biomeReport, huntOpen, stepPearlHunt, pearlsHeld, WARPED_FOREST, HUNT_MS, REST_MS, REPORT_MS }
