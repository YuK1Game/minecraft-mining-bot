'use strict'

// On the forest's floor with a ghast about and no hole of its own: under a lid where the Bot stands, not up a pillar.
//
// Live 2027-01-01 17:24:04-17:24:44 JST: down at (-400, 84, 72) for the endermen with no hole found there, a ghast in
// sight sent the Bot back to the stay's arrival (-392, 112, 56), 28 above. It climbed by pillars in the open, five
// fireballs took the health from 19.6 to 8.5, the last one threw it off the pillar and the fall killed it. The death
// of 14:34 JST the same day had the same shape.
// - The pit: three blocks down with walls and floor received solid (travel/night-stop.js `planPit`) where the Bot
//   stands or within NEAR cells, dug by the spawner pit's own descent (blaze-post.js `down`), then a lid.
// - Under it the Bot eats and waits until no ghast was received within hunt-level's GHAST_M for QUIET_MS and, while
//   something feeds the wait, the health is back at OUT_AT. At most CAP_MS, then none is dug for REST_MS.
// - Out: the lid mined, and the pillar step to the rim (it fills the pit). The hunt goes on from there.
// The record `nether.ghastPit` is the top cell (the feet before the dig): a restart under the lid finds the way out.
const { planPit } = require('../../travel/night-stop')
const { placeCover } = require('../cover-place')
const { ghastNear } = require('./hunt-level')
const blazePost = require('./blaze-post')

const NEAR = 3
const DEPTH = 3
const QUIET_MS = 10000
const OUT_AT = 16
const CAP_MS = 10 * 60000
const REST_MS = 5 * 60000
const RETRY_MS = 10000
const YIELD_MS = 6000
const TRIES = 3
const REGEN = 18
const SEALS = new Set(['cobblestone', 'cobbled_deepslate', 'netherrack', 'dirt', 'stone', 'blackstone', 'basalt'].map(name => 'minecraft:' + name))

const AIR = /^minecraft:(?:air|cave_air|void_air)$/
const airAt = (getBlock, p) => { const b = getBlock(p.x, p.y, p.z); return b?.known === true && AIR.test(b.name ?? '') && !b.extra?.length }
const solidAt = (getBlock, p) => { const b = getBlock(p.x, p.y, p.z); return b?.known === true && b.boundingBox === 'block' }
const cellOf = feet => ({ x: Math.floor(feet.x), y: Math.floor(feet.y + 0.05), z: Math.floor(feet.z) })
const mid = p => ({ x: p.x + 0.5, y: p.y, z: p.z + 0.5 })
const lidOf = pit => ({ x: pit.x, y: pit.y - 1, z: pit.z })
const inColumn = (pit, at) => Boolean(pit && at) && at.x === pit.x && at.z === pit.z && at.y < pit.y && at.y >= pit.y - DEPTH
const states = ctx => (ctx.shared ??= {}).netherGhastPit ??= {}
const text = p => `${p.x}, ${p.y}, ${p.z}`
const inside = (ctx, n) => { const feet = ctx.getFeet?.(); return Boolean(n?.ghastPit && feet) && inColumn(n.ghastPit, cellOf(feet)) }

function fed (ctx) {
  try {
    const food = ctx.operations?.food
    return food?.preview?.()?.ready === true || Number(food?.snapshot?.()?.hunger) >= REGEN
  } catch { return false }
}

// The top cell of the nearest pit here, or null.
function site (getBlock, at) {
  const found = []
  for (let dx = -NEAR; dx <= NEAR; dx++) for (let dz = -NEAR; dz <= NEAR; dz++) for (let dy = -1; dy <= 1; dy++) {
    const p = { x: at.x + dx, y: at.y + dy, z: at.z + dz }
    if (airAt(getBlock, p) && airAt(getBlock, { ...p, y: p.y + 1 }) && planPit(getBlock, mid(p)).ready) found.push({ p, d: Math.hypot(dx, dy, dz) })
  }
  return found.sort((a, b) => a.d - b.d)[0]?.p ?? null
}

function sealable (ctx) {
  const bag = ctx.runtime?.inventory?.()
  return bag?.known === true && !bag.uncertain && ctx.shared?.inventoryUncertain !== true &&
    (bag.items ?? []).some(i => i.count > 0 && SEALS.has(i.name))
}

// Down to the bottom and the lid on. true once at the bottom.
async function sink (ctx, n, now) {
  const pit = n.ghastPit, state = states(ctx)
  let reason = null
  for (let y = Math.min(cellOf(ctx.getFeet()).y, pit.y) - 1; y >= pit.y - DEPTH && !reason; y--) {
    if (ctx.cancelled?.() === true) return false
    require('./fight-yield').give(ctx.shared, YIELD_MS) // the pickaxe stays in the hand
    const cell = { x: pit.x, y, z: pit.z }
    if (!airAt(ctx.getBlock, cell)) try { await ctx.hands.pick?.(cell) } catch { /* the dig says why */ }
    reason = await blazePost.down(ctx, {}, cell)
  }
  if (cellOf(ctx.getFeet()).y === pit.y - DEPTH && inside(ctx, n)) {
    const laid = await placeCover(ctx.hands, lidOf(pit))
    Object.assign(state, { since: now, ghastAt: now, tries: 0 })
    ctx.log?.(`プレイヤーモード: ガストがいるため、森の床（${text(pit)}）に深さ ${DEPTH} の穴を掘って入りました${laid ? '（ふたあり）' : '（ふたは置けていません）'}。いなくなるまで待ちます`)
    return true
  }
  state.why = reason
  return false
}

// Where it stands, or a few cells off. null: no pit can be had now.
async function enter (ctx, n, { now = Date.now() } = {}) {
  const state = states(ctx), feet = ctx.getFeet?.()
  if (!feet || typeof ctx.getBlock !== 'function' || !ctx.hands || now < (state.restUntil ?? 0) || inside(ctx, n)) return null
  if (!ghastNear(ctx, feet) || !sealable(ctx)) return null
  const at = cellOf(feet), found = site(ctx.getBlock, at)
  const miss = why => {
    state.restUntil = now + RETRY_MS
    ctx.log?.(`プレイヤーモード: ガストを避ける穴を作れませんでした（足 ${text(at)}・${String(why ?? '理由不明').slice(0, 80)}）`)
    require('./fight-yield').back(ctx.shared)
    return null
  }
  if (!found) return miss('近くに掘れる床がありません')
  const centred = [feet.x, feet.z].every(v => Math.abs(v - Math.floor(v) - 0.5) <= 0.2)
  if (!centred || text(found) !== text(at)) {
    let walked = false
    try { walked = Boolean(await require('./fight-yield').toCover(ctx, mid(found), YIELD_MS)) } catch { walked = false }
    if (ctx.cancelled?.() === true) return null
    if (!walked || text(cellOf(ctx.getFeet())) !== text(found)) return miss('そこまで歩けません')
  }
  n.ghastPit = found
  if (!await sink(ctx, n, now) && !inside(ctx, n)) { delete n.ghastPit; return miss(state.why) }
  return 'ガストがいなくなるまで、森の床に掘った穴で待ちます'
}

// The lid mined and up by the pillar step. After TRIES the record goes: the ordinary ways out of a hole take over.
async function leave (ctx, n, now) {
  const pit = n.ghastPit, lid = lidOf(pit), state = states(ctx)
  const failed = why => {
    state.tries = (state.tries ?? 0) + 1
    ctx.log?.(`プレイヤーモード: ガストを避けた穴から上がれませんでした（${String(why ?? '理由不明').slice(0, 80)}）`)
    if (state.tries >= TRIES) { delete n.ghastPit; state.tries = 0; state.restUntil = now + REST_MS }
    return false
  }
  if (solidAt(ctx.getBlock, lid)) {
    try { await ctx.hands.pick?.(lid) } catch { /* the dig says why */ }
    let opened = false
    try { opened = Boolean(await ctx.hands.mine(lid) || await ctx.hands.dig?.(lid)) } catch { opened = false }
    if (!opened) return failed(ctx.hands.why?.())
  }
  for (let y = cellOf(ctx.getFeet()).y; y < pit.y; y++) {
    if (ctx.cancelled?.() === true) return false
    let step = null
    try { step = await ctx.hands.pillar({ x: pit.x, z: pit.z }, y, { any: true }) } catch (error) { step = { ok: false, reason: error?.message ?? error } }
    if (step?.ok !== true) return failed(step?.reason)
  }
  delete n.ghastPit
  state.tries = 0
  ctx.log?.('プレイヤーモード: ガストを避けた穴から出ました')
  return true
}

// One look from inside the pit. null: not in one.
async function stay (ctx, n, { now = Date.now() } = {}) {
  if (!n?.ghastPit) return null
  if (!inside(ctx, n)) { delete n.ghastPit; return null }
  const state = states(ctx), feet = ctx.getFeet(), pit = n.ghastPit
  state.inside = { at: now }
  state.since ??= now
  if (ghastNear(ctx, feet)) state.ghastAt = now
  const capped = now - state.since >= CAP_MS
  const hurt = Number(ctx.runtime?.raw?.()?.health) < OUT_AT && fed(ctx)
  if (!capped && (now - (state.ghastAt ?? -Infinity) < QUIET_MS || hurt)) {
    if (cellOf(feet).y > pit.y - DEPTH) {
      if (!await sink(ctx, n, now) && (state.tries = (state.tries ?? 0) + 1) >= TRIES) await leave(ctx, n, now)
      return 'ガストを避ける穴を掘っています'
    }
    if (!solidAt(ctx.getBlock, lidOf(pit))) await placeCover(ctx.hands, lidOf(pit))
    try { if (ctx.operations?.food?.preview?.()?.ready === true) await ctx.operations.food.eat() } catch { /* the wait goes on */ }
    state.inside = { at: now }
    return 'ガストがいなくなるまで、ふたをした穴の中で待ちます'
  }
  if (capped) state.restUntil = now + REST_MS
  if (await leave(ctx, n, now)) { state.since = null; state.inside = null }
  return 'ガストを避けた穴から出ます'
}

// The wait for health (dragon-heal.js): in the pit, or a new one on the pearl hunt's ground.
async function heal (ctx, n, { now = Date.now(), dig = false } = {}) {
  let reason = await stay(ctx, n, { now })
  if (!reason && dig && n?.pearlGoal && n.pearlHunt?.arrived && fed(ctx)) reason = await enter(ctx, n, { now })
  if (!reason) return null
  if (n.returning === 'supplies') n.returning = null
  return { phase: 'recovering', reason: reason + '。' }
}

module.exports = { site, enter, stay, heal, inside, DEPTH, QUIET_MS, CAP_MS, REST_MS, OUT_AT }
