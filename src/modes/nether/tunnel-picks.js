'use strict'

// Stone pickaxes made inside the tunnel, from what the bag holds, before the last one is gone.
//
// Pickaxes do not stack: ten of them are ten slots and 1,310 uses, and the tunnel to the fortress took a few more
// (gold ore beside the way, turns round lava). Live 2026-12-09 23:29:51 JST the last one broke 32 m short of the
// fortress, 「岩に使えるツルハシがなくなったため、地上へ戻って用意します」, and the Bot walked 600 m back to the gate and
// out, with a crafting table, 73 cobblestone, 2 sticks and 3 planks in the bag: three pickaxes, made in half a minute
// where it stood. On the overworld the kit, the gate in a tree's crown and the walk back cost 25 minutes and more.
// The parts are slots the bag has anyway; the pickaxes they make are carried only when they are needed.
//
// When the uses left for rock fall to LOW_USES (one pickaxe still digs the niche a table may need), and the bag
// holds the parts, the supplies make stone pickaxes here (dragon-supplies.js `acquire`: sticks from planks, the
// table set down beside the feet, one craft a look) until the cells left are covered, the parts are used up or
// MAKE_MAX are made. The tunnel's own cells are kept free (`ctx.stationKeepOut`): a table is not dug by the hands, and
// one standing in the one-wide tunnel would close the way back, so it goes into a niche opened in the side wall
// (station-room.js). It is taken back afterwards (player-workstation-runtime.js `recoverNearby`) for the next time.
// Nothing is fetched for it: with a part missing this answers null and the tunnel goes on as before (the diamond
// pickaxe's leave near the end, dig-tool.js `finishWith`, or the way back to the gate).
const { PREMIUM_KEEP } = require('../dig-tool')

const LOW_USES = 12
const COBBLE_KEEP = 24 // left for a shelter and a bridge (dragon-nether.js asks for 24)
const MAKE_MAX = 6
const SPARE = 32
const IDLE_LOOKS = 8 // looks in a row with no pickaxe more: the sticks, the table, its place and the craft are four
const REST_MS = 10 * 60000
const PREMIUM = /^minecraft:(?:diamond|netherite)_pickaxe$/
const count = (items, test) => items.reduce((n, item) => n + (item?.count > 0 && test(item.name ?? '') ? item.count : 0), 0)
const stonePicks = (items, kind = 'stone_pickaxe') => count(items, name => name === 'minecraft:' + kind)

// The uses the hands have for rock (dig-tool.js): every pickaxe's, a diamond or netherite one's above its kept ones.
// Infinity while a pickaxe's wear is not received: nothing is decided on it.
function rockUses (items) {
  let uses = 0
  for (const item of items) {
    if (!(item?.count > 0) || !/_pickaxe$/.test(item.name ?? '')) continue
    if (item.durabilityKnown !== true || !Number.isFinite(item.durabilityRemaining)) return Infinity
    uses += Math.max(0, item.durabilityRemaining - (PREMIUM.test(item.name) ? PREMIUM_KEEP : 0))
  }
  return uses
}

// How many stone pickaxes the bag's parts make: three cobblestone and two sticks each, four sticks from two planks,
// four planks from a log, and four planks for a table when none is carried.
// Logs count: back from the gate with eight oak logs of the tree felled there for one pickaxe, the Bot carried the
// wood of sixty more and the tunnel counted the two sticks left over (live 2026-12-10 03:17 JST).
function canMake (items, { table = false } = {}) {
  const planks = plankCount(items, table)
  if (planks < 0) return 0
  const sticks = count(items, name => name === 'minecraft:stick') + Math.floor(planks / 2) * 4
  const cobble = count(items, name => name === 'minecraft:cobblestone') - COBBLE_KEEP
  return Math.max(0, Math.min(Math.floor(cobble / 3), Math.floor(sticks / 2), MAKE_MAX))
}
function plankCount (items, table) {
  let planks = count(items, name => /_planks$/.test(name)) + 4 * count(items, name => /_(?:log|stem)$/.test(name) && !/^minecraft:stripped_/.test(name))
  if (!table && count(items, name => name === 'minecraft:crafting_table') < 1) planks -= 4
  return planks
}

// With no cobblestone to spare, wooden pickaxes (59 uses; a pickaxe of any kind digs netherrack): three planks and
// two sticks each. Live 2026-12-11 15:40:54 JST the last stone pickaxe broke in the tunnel home with cobblestone 0,
// six logs, three planks and two tables in the bag, and every dig was refused.
function canMakeWood (items, { table = false } = {}) {
  let planks = plankCount(items, table)
  let sticks = count(items, name => name === 'minecraft:stick'), made = 0
  while (made < MAKE_MAX) {
    if (sticks < 2) { if (planks < 2) break; planks -= 2; sticks += 4 }
    if (planks < 3) break
    planks -= 3; sticks -= 2; made++
  }
  return made
}

// A crafting table standing within three cells of the feet (the one this making put down).
function tableNear (ctx) {
  const feet = ctx.getFeet?.()
  if (!feet || typeof ctx.getBlock !== 'function') return false
  const at = { x: Math.floor(feet.x), y: Math.floor(feet.y + 0.05), z: Math.floor(feet.z) }
  for (let dx = -3; dx <= 3; dx++) for (let dz = -3; dz <= 3; dz++) for (let dy = -1; dy <= 1; dy++) if (ctx.getBlock(at.x + dx, at.y + dy, at.z + dz)?.name === 'minecraft:crafting_table') return true
  return false
}

async function finish (ctx, state, pending) {
  const made = state.made ?? 0, label = state.kind === 'wooden_pickaxe' ? '木' : '石'
  delete state.making; delete state.idle; delete state.kind
  let back = null
  try { back = await ctx.operations?.playerWorkstations?.recoverNearby?.({ tablesOnly: true }) } catch { back = null }
  const kept = Array.isArray(back) && back.some(result => result?.phase === 'completed')
  ctx.log?.(`プレイヤーモード: 地下通路の中で${label}のツルハシを ${made} 本作りました${kept ? '（作業台は持ち物に戻しました）' : ''}`)
  return pending(`${label}のツルハシを作り終えたため、地下通路へ戻ります`)
}

// plan: the tunnel's plan (its `pickMake` keeps the state). toOpen: the cells the tunnel still has to open.
// → a pending result while pickaxes are being made, or null (nothing to make, or the parts are not carried).
async function makePicks (ctx, plan, { toOpen = 0, pending, now = Date.now() } = {}) {
  const items = ctx.runtime?.inventory?.()?.items
  if (!plan || !Array.isArray(items) || typeof ctx.supplies?.acquire !== 'function') return null
  const state = plan.pickMake ??= {}
  if (now < (state.restUntil ?? 0)) return null
  const table = tableNear(ctx), stone = canMake(items, { table })
  const kind = state.making ? state.kind ?? 'stone_pickaxe' : stone >= 1 ? 'stone_pickaxe' : 'wooden_pickaxe'
  const uses = rockUses(items), can = kind === 'stone_pickaxe' ? stone : canMakeWood(items, { table }), carried = stonePicks(items, kind)
  if (!state.making) {
    if (uses > LOW_USES || can < 1) return null
    Object.assign(state, { making: true, made: 0, idle: 0, kind })
    ctx.log?.(kind === 'stone_pickaxe'
      ? `プレイヤーモード: 岩に使えるツルハシの残りが ${uses} 回のため、持っている丸石と棒で石のツルハシをここで作ります（${can} 本まで・地下通路の残り約 ${Math.round(toOpen)} マス）`
      : `プレイヤーモード: 岩に使えるツルハシの残りが ${uses} 回で丸石が足りないため、持っている木で木のツルハシをここで作ります（${can} 本まで・地下通路の残り約 ${Math.round(toOpen)} マス）`)
  }
  if (uses >= toOpen + SPARE || can < 1 || state.made >= MAKE_MAX) return finish(ctx, state, pending)
  const dug = new Set(Array.isArray(plan.dug) ? plan.dug : [])
  let got = null
  ctx.stationKeepOut = cell => dug.has(`${cell.x},${cell.y},${cell.z}`)
  try { got = await ctx.supplies.acquire(kind, carried + 1) } finally { delete ctx.stationKeepOut }
  const after = ctx.runtime.inventory()?.items
  if (Array.isArray(after) && stonePicks(after, kind) > carried) { state.made++; state.idle = 0 } else if (++state.idle >= IDLE_LOOKS) {
    state.restUntil = now + REST_MS
    ctx.log?.(`プレイヤーモード: 地下通路の中で${kind === 'wooden_pickaxe' ? '木' : '石'}のツルハシを作れませんでした（${String(got?.reason ?? '理由不明').slice(0, 80)}）。${Math.round(REST_MS / 60000)} 分はここでは作りません`)
    await finish(ctx, state, pending)
    return null
  }
  return pending(`地下通路の中で${kind === 'wooden_pickaxe' ? '木' : '石'}のツルハシを作っています（${state.made} 本・${String(got?.reason ?? '').slice(0, 60)}）`)
}

module.exports = { makePicks, rockUses, canMake, canMakeWood, tableNear, stonePicks, LOW_USES, COBBLE_KEEP, MAKE_MAX, SPARE, IDLE_LOOKS, REST_MS }
