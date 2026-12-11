'use strict'

// What cost a trip to the nether (ender pearls, eyes, blaze rods and powder) waits in a home chest, not in the bag.
//
// A death loses what is carried (owner 2026-12-11 14:56 JST: 「基本的に死んだらアイテムはロストするので、死なない
// 立ち回り、また死んでロストしても大丈夫な立ち回りにしてください」). Until then the fourteen blaze powder and the pearls
// went into every nether trip, where nothing uses them.
// - `stashed(ctx, name)`: how many the home's chests hold, as last received (nether/tunnel-pick-budget.js `banked`).
// - `stash(ctx, n, near, { pending })`: before a nether trip, each one carried goes into a home chest with room
//   (`chestFor`, the base's chest `near` when none is known); → a pending step, or
//   null when nothing is carried (or the stash was given up: STASH_MS, then SKIP_MS without it).
// - `fetch(ctx, state, { acquire })`: before the eyes are made, each one stashed is taken back (the supplies take a
//   recorded chest's stock first, dragon-stored-items.js); → a step, or null when nothing is stashed (or given up).
// The goals count both: warped-forest `pearlsHeld`, dragon-nether `eyeBudget`, dragon-barter `pearlProgress`.
const VALUABLES = ['ender_pearl', 'ender_eye', 'blaze_powder', 'blaze_rod']
const STASH_MS = 4 * 60000
const SKIP_MS = 30 * 60000
const FETCH_MS = 6 * 60000
const WALK_MS = 15 * 60000
const HOME_TRY_M = 24

const full = name => name.startsWith('minecraft:') ? name : 'minecraft:' + name
const bare = name => String(name).replace(/^minecraft:/, '')

// In the nether the chests of the overworld are not read (player-chest-index.js loads the dimension's own): the count
// last read on the overworld is kept in the expedition's record (`nether.stashSeen`) and given there. Live 2026-12-11
// 17:51 JST, after a restart in the nether, the hunt's count fell from 7/14 to 1/14.
function stashed (ctx, name) {
  const item = bare(name)
  let dimension = null
  try { dimension = ctx.runtime?.raw?.()?.dimension ?? null } catch { dimension = null }
  const record = ctx.memory?.nether ?? null
  if (record && dimension !== 'overworld') {
    const seen = record.stashSeen?.[item]
    if (Number.isFinite(seen)) return seen
    // Never read on the overworld since this rule came: the overworld's records are read from the file once.
    if (dimension === 'nether') {
      const filed = fromFile(ctx)
      if (filed) { record.stashSeen = { ...filed, ...(record.stashSeen ?? {}) }; return record.stashSeen[item] ?? 0 }
    }
  }
  let count = 0
  try { ctx.shared?.playerChestMemory?.ensure?.() } catch { /* read on the next look */ }
  try { count = require('./nether/tunnel-pick-budget').banked(ctx.shared, item, { home: true }) } catch { count = 0 }
  // Kept only once the home's chests are in the memory: live 2026-12-11 18:12:54 JST a 0 was kept before they loaded.
  if (record && dimension === 'overworld' && homeKnown(ctx.shared)) (record.stashSeen ??= {})[item] = count
  return count
}

function carried (ctx, name) {
  const inventory = ctx.runtime?.inventory?.()
  if (inventory?.known !== true) return 0
  return (inventory.items ?? []).reduce((sum, row) => sum + (row?.name === full(name) && row.count > 0 ? row.count : 0), 0)
}

function homeKnown (shared) {
  const origin = shared?.playerHouse?.origin, seen = shared?.playerChestMemory?.seen
  if (!origin || !seen) return false
  const { homeChest } = require('./dragon-stored-items')
  for (const key of seen.keys?.() ?? []) { const [x, y, z] = String(key).split(',').map(Number); if (homeChest(origin, { x, y, z })) return true }
  return false
}

// The home chests of the overworld as the chest index keeps them (player-chest-index.js, `.local/chest-index`):
// → { item: count } for VALUABLES, or null when the file or the home is not known. Live 2026-12-11 18:08 JST the Bot
// held eight pearls in the nether with six at home and counted 8/14.
function fromFile (ctx) {
  try {
    const realm = ctx.runtime?.raw?.()?.realm?.id
    const origin = ctx.shared?.playerHouse?.origin
    if (realm == null || !origin) return null
    const path = require('path'), fs = require('fs')
    const file = require('./player-chest-index').indexFile(path.join(__dirname, '..', '..'), String(realm))
    const data = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
    const { homeChest } = require('./dragon-stored-items')
    const out = Object.fromEntries(VALUABLES.map(name => [name, 0]))
    for (const chest of Object.values(data?.chests ?? {})) {
      if (chest?.dimension !== 'overworld' || !chest.position || !homeChest(origin, chest.position)) continue
      for (const name of VALUABLES) out[name] += Number(chest.items?.[full(name)]) || 0
    }
    return out
  } catch { return null }
}

// What the chest at `pos` holds of `name`, as last received (0 when never opened: the bank reads it when it opens).
function inChest (shared, pos, name) {
  const slots = shared?.playerChestMemory?.seen?.get?.(`${pos.x},${pos.y},${pos.z}`)
  return Array.isArray(slots) ? slots.reduce((sum, slot) => sum + (slot?.name === full(name) && slot.count > 0 ? slot.count : 0), 0) : 0
}

// The home chest to stash in: a large one of the home (dragon-stored-items.js `homeChest`) that already holds some
// and has a free slot, else the one with the most free slots (at least FREE_MIN), nearest `near`; else `near`. The
// base's own chest was full (live 2026-12-11 15:10 JST: 54 of 54 slots, rubble and raw copper).
const FREE_MIN = 4
function chestFor (shared, near) {
  const origin = shared?.playerHouse?.origin ?? null
  const seen = shared?.playerChestMemory?.seen
  if (!origin || !seen) return near ?? null
  const { homeChest } = require('./dragon-stored-items')
  const ours = new Set(VALUABLES.map(full))
  let best = null
  for (const [key, slots] of seen) {
    if (!Array.isArray(slots) || slots.length !== 54) continue
    const [x, y, z] = String(key).split(',').map(Number)
    const pos = { x, y, z }
    if (![x, y, z].every(Number.isFinite) || !homeChest(origin, pos)) continue
    const free = slots.filter(slot => !slot?.name || !(slot.count > 0)).length
    const holds = slots.some(slot => ours.has(slot?.name) && slot.count > 0)
    if (!(holds ? free >= 1 : free >= FREE_MIN)) continue
    const away = near ? Math.hypot(x - near.x, y - near.y, z - near.z) : 0
    const rank = [holds ? 0 : 1, -free, away]
    if (!best || rank[0] < best.rank[0] || (rank[0] === best.rank[0] && (rank[1] < best.rank[1] || (rank[1] === best.rank[1] && rank[2] < best.rank[2])))) best = { pos, rank }
  }
  return best?.pos ?? near ?? null
}

async function stash (ctx, n, near, { pending, now = Date.now(), approach = null } = {}) {
  const name = VALUABLES.find(item => carried(ctx, item) > 0)
  if (!name) { delete n.stash; delete n.stashHomeTried; return null }
  if (typeof ctx.supplies?.store !== 'function') return null
  // In the skip, one more try when the Bot is at home anyway (once until a stash empties the bag): live 2026-12-11 16:48 JST it left home
  // with the powder in the skip and turned back from the gate for it when the skip ended at 16:49.
  if ((n.stashSkipUntil ?? 0) > now) {
    const feet = ctx.getFeet?.(), chest = n.stash?.chest ?? chestFor(ctx.shared, near)
    const home = feet && chest && Math.hypot(feet.x - chest.x, feet.z - chest.z) <= HOME_TRY_M
    if (!home || n.stashHomeTried) return null
    n.stashHomeTried = true
    delete n.stashSkipUntil
  }
  const state = n.stash ??= { walkSince: now, said: [], chest: chestFor(ctx.shared, near) }
  const chest = state.chest ?? near
  if (!chest) return null
  // The walk home has its own box; the stash's is counted from the chest. Live 2026-12-11 16:19:00 JST the pearls went
  // in and the blaze powder was given up the same second: the four minutes had gone on the walk from the gate.
  const over = state.since != null ? now - state.since > STASH_MS && `${STASH_MS / 60000} 分` : now - (state.walkSince ?? now) > WALK_MS && `${WALK_MS / 60000} 分歩いても`
  if (over) {
    delete n.stash
    n.stashSkipUntil = now + SKIP_MS
    ctx.log?.(`プレイヤーモード: ${name} などを本拠点のチェストへ ${over}預けられなかったため、持ったまま進みます`)
    return null
  }
  const reach = approach ?? require('./dragon-early-home').approachHome
  if (!await reach(ctx, chest)) return pending('ネザーで失わないよう、パールとブレイズの品を本拠点のチェストへ預けに戻ります')
  state.since ??= now
  if (!state.said.includes(name)) {
    state.said.push(name)
    ctx.log?.(`プレイヤーモード: ネザーへ出る前に、${name} ${carried(ctx, name)} 個を本拠点のチェスト（${chest.x}, ${chest.y}, ${chest.z}）へ預けます`)
  }
  const out = await ctx.supplies.store(chest, name, inChest(ctx.shared, chest, name) + carried(ctx, name))
  return pending(out?.reason ?? `${name} を本拠点のチェストへ預けます`)
}

// `state`: a saved object for the time box (FETCH_MS, then SKIP_MS without a fetch).
async function fetch (ctx, state, { acquire, now = Date.now() }) {
  const name = VALUABLES.find(item => stashed(ctx, item) > 0)
  if (!name) { delete state.fetch; return null }
  if ((state.fetchSkipUntil ?? 0) > now) return null
  const box = state.fetch ??= { since: now }
  if (now - box.since > FETCH_MS) {
    delete state.fetch
    state.fetchSkipUntil = now + SKIP_MS
    ctx.log?.(`プレイヤーモード: 本拠点のチェストに預けた ${name} などを ${FETCH_MS / 60000} 分取り出せなかったため、手持ちの分で進みます`)
    return null
  }
  const out = await acquire(full(name), carried(ctx, name) + stashed(ctx, name))
  return out?.done ? { done: false, phase: 'working', reason: `${name} を本拠点のチェストから取り出しました` } : out
}

module.exports = { VALUABLES, STASH_MS, SKIP_MS, FETCH_MS, WALK_MS, stashed, stash, fetch, inChest, chestFor }
