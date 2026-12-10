'use strict'

// In the nether, no pickaxe for rock and the parts in the bag: a stone pickaxe is made where the Bot stands, before
// any work goes on.
//
// The tunnel makes its own (tunnel-picks.js), but nothing else did. On the pearl hunt the full-bag discard threw the
// only stone pickaxe out with the netherrack; the diamond pickaxe is kept from rock (dig-tool.js), so for three and a
// half minutes every planned dig was refused 「適切なツルハシの装備を確認できません: netherrack」 (81 lines) with
// cobblestone 57, sticks 2, logs 6 and a crafting table in the bag (live 2026-12-10 10:21-10:24:37 JST, (1899, 112, 1810)).
// The supplies make it (dragon-supplies.js `acquire`: sticks from planks, the table beside the feet, one craft a look);
// the table is taken back after. A making that gives nothing for IDLE_LOOKS looks rests REST_MS.
const { rockUses, canMake, tableNear, stonePicks } = require('./tunnel-picks')

const IDLE_LOOKS = 6
const REST_MS = 10 * 60000

async function rockPickGuard (ctx, { dimension, now = Date.now() } = {}) {
  if (dimension !== 'nether' || typeof ctx?.supplies?.acquire !== 'function') return null
  const items = ctx.runtime?.inventory?.()?.items
  if (!Array.isArray(items) || ctx.shared?.inventoryUncertain) return null
  const state = ctx.shared ? (ctx.shared.netherRockPick ??= {}) : {}
  if (now < (state.restUntil ?? 0)) return null
  if (rockUses(items) > 0) { if (state.making) return finish(ctx, state); return null }
  if (canMake(items, { table: tableNear(ctx) }) < 1) { if (state.making) return finish(ctx, state); return null }
  const carried = stonePicks(items)
  if (!state.making) {
    Object.assign(state, { making: true, idle: 0 })
    ctx.log?.('プレイヤーモード: 岩に使えるツルハシがないため、持っている丸石と棒で石のツルハシをここで作ります')
  }
  let got = null
  try { got = await ctx.supplies.acquire('stone_pickaxe', carried + 1) } catch (error) { got = { reason: error?.message } }
  const after = ctx.runtime.inventory()?.items
  if (Array.isArray(after) && stonePicks(after) > carried) return finish(ctx, state)
  if (++state.idle >= IDLE_LOOKS) {
    state.restUntil = now + REST_MS
    delete state.making
    ctx.log?.(`プレイヤーモード: 石のツルハシを作れませんでした（${String(got?.reason ?? '理由不明').slice(0, 80)}）。${REST_MS / 60000} 分はここでは作りません`)
    return null
  }
  return { phase: 'waiting', reason: `岩に使えるツルハシがないため、石のツルハシを作っています（${String(got?.reason ?? '').slice(0, 60)}）` }
}

async function finish (ctx, state) {
  delete state.making
  let back = null
  try { back = await ctx.operations?.playerWorkstations?.recoverNearby?.({ tablesOnly: true }) } catch { back = null }
  const kept = Array.isArray(back) && back.some(result => result?.phase === 'completed')
  ctx.log?.(`プレイヤーモード: 石のツルハシを作りました${kept ? '（作業台は持ち物に戻しました）' : ''}`)
  return { phase: 'waiting', reason: '石のツルハシを作り終えました' }
}

module.exports = { rockPickGuard, IDLE_LOOKS, REST_MS }
