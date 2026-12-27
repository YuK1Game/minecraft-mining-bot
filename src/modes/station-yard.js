'use strict'

// Near the house, the furnace is the house's own one.
//
// A furnace needed on the surface was put down wherever the Bot stood when no furnace was within a few blocks
// (dragon-supplies.js `station`, mining/mine-supplies.js `station`). Each later need stood somewhere else, so the
// ground between the house and the mine entrance filled with single furnaces (live 2026-11-20 to 2026-11-25: 41
// placed furnaces in .local/player-workstations.json, 13 of them later unreachable for recovery). Within YARD_M of
// the house on the overworld and on its level, the house's furnace is used instead and no portable one is placed.
// A walk there that brings the Bot no nearer is a failure for the goal's ledger; after three the house's furnace is
// left and the old way (a furnace nearby, or the held one put down) is taken again.
const YARD_M = 48, RISE_M = 16, GAIN_M = 2
const TRIAL = { stage: 'station-yard', target: 'home-furnace', code: 'HOME_FURNACE_UNREACHED' }

const flat = (a, b) => Math.hypot(a.x + 0.5 - b.x, a.z + 0.5 - b.z)

function dimensionOf (ctx) {
  try { return (ctx.runtime?.mineState?.() ?? ctx.runtime?.raw?.())?.dimension ?? null } catch { return null }
}

// Whether the Bot is within the home yard (48m horizontally, 16m vertically, overworld) with a standing house furnace.
function inHomeYard (ctx) {
  const origin = ctx.shared?.playerHouse?.origin, feet = ctx.getFeet?.()
  if (!origin || !feet || dimensionOf(ctx) !== 'overworld') return false
  if (flat(origin, feet) > YARD_M || Math.abs(feet.y - origin.y) > RISE_M) return false
  try { return require('./dragon-home-use').homeTarget(ctx, 'furnace').state === 'standing' } catch { return false }
}

// Whether a furnace need here goes to the house's furnace.
function homeFurnaceFirst (ctx) {
  if (ctx.goal?.spent?.(TRIAL) === true) return false
  return inHomeYard(ctx)
}

// To the house's furnace: { at } when it can be opened from where the Bot stands, { reason, result } while on the
// way, null when the house's furnace is not the one to use. Within 48m of the house with a standing house furnace,
// no portable furnace is placed even after three failed approaches (live 2026-12-04 14:22-14:32 JST).
// Spent within the yard, the way to the house's furnace is tried again after RETRY_MS: only the goal's third decision of
// a stall forgot it before, and the Bot stood at the outer door for twenty minutes after the button was fixed (live
// 2026-12-08 14:49-15:05 JST, (15342, 79, 11519)).
const RETRY_MS = 90000
async function homeFurnace (ctx) {
  if (ctx.goal?.spent?.(TRIAL) === true && inHomeYard(ctx) && ctx.shared && typeof ctx.goal.forget === 'function') {
    const at = (ctx.now ?? Date.now)(), since = ctx.shared.homeFurnaceSpentAt
    if (!Number.isFinite(since)) ctx.shared.homeFurnaceSpentAt = at
    else if (at - since >= RETRY_MS) { delete ctx.shared.homeFurnaceSpentAt; ctx.goal.forget(TRIAL); ctx.log?.('プレイヤーモード: 本拠点のかまどへの道をもう一度試します') }
  } else if (ctx.shared) delete ctx.shared.homeFurnaceSpentAt
  if (!homeFurnaceFirst(ctx)) {
    if (inHomeYard(ctx)) {
      const { blocked } = require('./return/return-result')
      return { reason: '本拠点48m以内のため仮設かまどは置かず、本拠点のかまどへの経路を再確認します。', result: blocked('HOME_FURNACE_UNREACHED', { kind: 'position_changed' }) }
    }
    return null
  }
  const { homeTarget } = require('./dragon-home-use')
  const target = homeTarget(ctx, 'furnace').at, before = ctx.getFeet?.()
  const home = await require('./dragon-home-iron').homeStation(ctx, 'furnace')
  if (home.at) return { at: home.at }
  const after = ctx.getFeet?.()
  if (!ctx.cancelled?.() && target && before && after && flat(target, before) - flat(target, after) < GAIN_M) {
    const noted = ctx.goal?.fail?.(TRIAL, { paceMs: 10000 })
    if (noted?.exhausted) ctx.log?.('プレイヤーモード: 本拠点のかまどへ3回近づけませんでしたが、本拠点48m以内のため仮設かまどは置かず経路を見直します')
  }
  return { reason: home.reason ?? '本拠点のかまどへ向かいます。', result: home.result ?? null }
}

// The crafting table too: within the yard the house's table is used before one is put down outside. Just outside the
// house the placement found no cell and walked between (15342, 79, 11506) and (15342, 79, 11516) for arrows, 22 times in
// half a minute, then 「移れなかったため、少し待ってから決め直します」 (live 2026-12-10 22:15-22:16 JST). Unlike the
// furnace, three walks that bring the Bot no nearer give the house's table up (TABLE_TRIAL) and a table is placed.
const TABLE_TRIAL = { stage: 'station-yard', target: 'home-table', code: 'HOME_TABLE_UNREACHED' }
function tableYard (ctx) {
  const origin = ctx.shared?.playerHouse?.origin, feet = ctx.getFeet?.()
  if (!origin || !feet || dimensionOf(ctx) !== 'overworld' || ctx.goal?.spent?.(TABLE_TRIAL) === true) return false
  if (flat(origin, feet) > YARD_M || Math.abs(feet.y - origin.y) > RISE_M) return false
  try { return require('./dragon-home-use').homeTarget(ctx, 'table').state === 'standing' } catch { return false }
}
// { at } at the house's table, { reason, result } on the way, null when no house table is to be used.
async function homeTable (ctx) {
  if (!tableYard(ctx)) return null
  const target = require('./dragon-home-use').homeTarget(ctx, 'table').at, before = ctx.getFeet?.()
  const home = await require('./dragon-home-iron').homeStation(ctx, 'table')
  if (home.at) return { at: home.at }
  const after = ctx.getFeet?.()
  if (!ctx.cancelled?.() && target && before && after && flat(target, before) - flat(target, after) < GAIN_M) {
    const noted = ctx.goal?.fail?.(TABLE_TRIAL, { paceMs: 10000 })
    if (noted?.exhausted) ctx.log?.('プレイヤーモード: 本拠点の作業台へ3回近づけなかったため、近くに作業台を置きます')
  }
  return { reason: home.reason ?? '本拠点の作業台へ向かいます。', result: home.result ?? null }
}

module.exports = { homeFurnaceFirst, homeFurnace, homeTable, inHomeYard, YARD_M, RISE_M, TRIAL, TABLE_TRIAL }
