'use strict'

// A stone sword made in the nether from what the bag holds, before the one carried is gone.
//
// The kit asks for a fresh sword when the one carried has under twenty swings left, and waited for it on the
// overworld wherever the Bot stood: live 2026-12-10 09:31-09:40 JST in a pit under a tree by water, 110 m from the
// gate, 「作業台を置ける場所がありません」 every minute with the log, the cobblestone and the table in the bag. An
// enderman takes seven swings of a stone sword, so the sword is wanted; where it is made is not.
// The kit now goes on after SWORD_WAIT_MS of its own time when a sword is carried and the parts for another are in the
// bag (dragon-supplies.js), and the hunt makes it here, in the tunnel or at its post, as tunnel-picks.js does the
// pickaxes: the table into a side niche, taken back afterwards. Nothing is fetched for it.
const { COBBLE_KEEP } = require('./tunnel-picks')

const LOW_SWINGS = 20
const IDLE_LOOKS = 8
const REST_MS = 10 * 60000
const SWORD_WAIT_MS = 2 * 60000
const SWORD = /^minecraft:(?:stone|iron|diamond|netherite)_sword$/
const count = (items, test) => items.reduce((n, item) => n + (item?.count > 0 && test(item.name ?? '') ? item.count : 0), 0)

// Swings left in the swords carried. Infinity while a sword's wear is not received: nothing is decided on it.
function swings (items = []) {
  let left = 0
  for (const item of items) {
    if (!(item?.count > 0) || !SWORD.test(item.name ?? '')) continue
    if (item.durabilityKnown !== true || !Number.isFinite(item.durabilityRemaining)) return Infinity
    left += Math.max(0, item.durabilityRemaining)
  }
  return left
}

// The sword's wear is the count of blows that landed, whoever swung: the fight (combat mode) kills the enderman
// that walks in, and its swings are not the hunt's own count (live 2026-12-10 11:19:03 JST: eight hits and the first
// pearl, the hunt's count stood at 2). A fall in the swings left is added to `hunt.worn` and noted as `contactAt`.
function wear (hunt, items = [], now = Date.now()) {
  const left = swings(items)
  if (!Number.isFinite(left)) return
  if (left < (hunt.swordLeft ?? -Infinity)) { hunt.worn = (hunt.worn ?? 0) + hunt.swordLeft - left; hunt.contactAt = now }
  hunt.swordLeft = left
}

// The bag makes one stone sword: two cobblestone over the ones kept, a stick (two planks, half a log) and a table
// (carried, standing by, or four planks more).
function parts (items = [], { table = false } = {}) {
  let planks = count(items, name => /_planks$/.test(name)) + 4 * count(items, name => /_(?:log|stem)$/.test(name) && !/^minecraft:stripped_/.test(name))
  if (!table && count(items, name => name === 'minecraft:crafting_table') < 1) planks -= 4
  if (planks < 0) return false
  const stick = count(items, name => name === 'minecraft:stick') > 0 || planks >= 2
  return stick && count(items, name => name === 'minecraft:cobblestone') - COBBLE_KEEP >= 2
}

// → a pending result while a sword is being made, or null. `state` is kept by the caller (nether.swordMake).
async function makeSword (ctx, nether, { pending, now = Date.now(), keepOut = null, minimum = LOW_SWINGS } = {}) {
  const items = ctx.runtime?.inventory?.()?.items
  if (!nether || !Array.isArray(items) || typeof ctx.supplies?.acquire !== 'function') return null
  const state = nether.swordMake ??= {}
  if (now < (state.restUntil ?? 0)) return null
  if (swings(items) >= minimum || !parts(items)) { delete state.idle; return null }
  const carried = count(items, name => name === 'minecraft:stone_sword')
  if (!state.idle) ctx.log?.(`プレイヤーモード: 剣の残りが ${swings(items)} 回のため、持っている丸石と棒で石の剣をここで作ります`)
  let got = null
  if (keepOut) ctx.stationKeepOut = keepOut
  try { got = await ctx.supplies.acquire('stone_sword', carried + 1) } finally { if (keepOut) delete ctx.stationKeepOut }
  const after = ctx.runtime.inventory()?.items
  if (Array.isArray(after) && count(after, name => name === 'minecraft:stone_sword') > carried) {
    delete state.idle
    let back = null
    try { back = await ctx.operations?.playerWorkstations?.recoverNearby?.({ tablesOnly: true }) } catch { back = null }
    ctx.log?.(`プレイヤーモード: 石の剣を作りました${Array.isArray(back) && back.some(result => result?.phase === 'completed') ? '（作業台は持ち物に戻しました）' : ''}`)
    return pending('石の剣を作り終えました')
  }
  state.idle = (state.idle ?? 0) + 1
  if (state.idle >= IDLE_LOOKS) {
    delete state.idle
    state.restUntil = now + REST_MS
    ctx.log?.(`プレイヤーモード: 石の剣をここでは作れませんでした（${String(got?.reason ?? '理由不明').slice(0, 80)}）。${Math.round(REST_MS / 60000)} 分はここでは作りません`)
    return null
  }
  return pending(`石の剣を作っています（${String(got?.reason ?? '').slice(0, 60)}）`)
}

// A return trip through hoglins, cubes and the spawner wore out more
// than half an iron sword. Prepare a spare while still under cover.
async function fortressSword (ctx, nether, at, enemies, pending) {
  if (!ctx.shared?.expeditionStarterOnly || !nether.fortress || !nether.roundTrip || nether.returning ||
      ctx.shared.inventoryUncertain || !(ctx.runtime.raw()?.health >= 18) ||
      enemies.some(a => !(a.distance > 8))) return null
  const inv = ctx.runtime.inventory()
  if (!inv?.known || inv.uncertain || !Array.isArray(inv.items) || swings(inv.items) >= 80 ||
      !require('./fortress-tunnel').inTunnel(nether, at, ctx.getBlock)) return null
  const dug = new Set(nether.fortressTunnel.dug)
  return makeSword(ctx, nether, { pending, minimum: 80, now: (ctx.now ?? Date.now)(),
    keepOut: cell => dug.has([cell.x, cell.y, cell.z].join()) })
}

module.exports = { makeSword, fortressSword, swings, wear, parts, LOW_SWINGS, IDLE_LOOKS, REST_MS, SWORD_WAIT_MS }
