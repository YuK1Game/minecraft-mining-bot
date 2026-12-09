'use strict'

// Into the nether without gold boots, when no gold is at hand and a death loses nothing.
//
// The nether kit asks for gold boots (piglins leave a gold-shod Bot alone). A pair is four gold ingots, and the
// overworld's mine gave none: on 2026-12-09 the kit stood on 「golden_boots 0/1 ← gold_ingot 0/4 ← raw_gold 0/4」
// from 05:22 to 13:27 JST, eight hours with the nether gate waiting. The nether itself holds the gold: its tunnel
// passes gold ore (tunnel-gold.js) and nine nuggets are an ingot (../gold-nuggets.js).
//
// While the keepInventory rule is on, and the gold carried and banked (ingots, raw gold, nuggets) is less than a
// pair of boots, the boots are waited for WAIT_MS and then the Bot goes in without them. Piglins then attack on
// sight and are fought as any attacker. TRIPS entries without boots inside TRIPS_MS mean the trips end at once
// (deaths at the gate): the boots are asked for again for REST_MS, from the mine as before.
const { keepInventoryRule } = require('../keep-inventory')
const { banked } = require('./tunnel-pick-budget')

const WAIT_MS = 5 * 60000
const TRIPS = 3, TRIPS_MS = 60 * 60000
const REST_MS = 2 * 60 * 60000
const INGOTS = 4
const BOOTS = 'minecraft:golden_boots'

const carried = (ctx, name) => (ctx.runtime?.inventory?.()?.items ?? []).reduce((sum, item) => sum + (item?.name === 'minecraft:' + name ? item.count : 0), 0)
const total = (ctx, name) => carried(ctx, name) + banked(ctx.shared, name)

// Gold at hand, in ingots: what a pair of boots could be made from without mining.
const goldAtHand = ctx => total(ctx, 'gold_ingot') + total(ctx, 'raw_gold') + Math.floor(total(ctx, 'gold_nugget') / 9)

// True when the kit goes on without gold boots.
function bootsWaived (ctx, now = Date.now()) {
  const shared = ctx.shared
  if (!keepInventoryRule(ctx) || goldAtHand(ctx) >= INGOTS) { delete shared.netherBootsWait; return false }
  let wait = shared.netherBootsWait
  if (!wait || wait.restUntil && now >= wait.restUntil) wait = shared.netherBootsWait = { since: wait ? now - WAIT_MS : now, trips: [] }
  if (wait.restUntil) return false
  if (now - wait.since < WAIT_MS) return false
  wait.trips = (wait.trips ?? []).filter(at => now - at < TRIPS_MS)
  if (wait.trips.length >= TRIPS) {
    wait.restUntil = now + REST_MS
    ctx.log?.(`プレイヤーモード: 金のブーツなしのネザー行きが ${Math.round(TRIPS_MS / 60000)} 分に ${TRIPS} 回続いたため、${Math.round(REST_MS / 60000)} 分は金を掘って金のブーツを用意します`)
    return false
  }
  if (!wait.said) {
    wait.said = true
    ctx.log?.(`プレイヤーモード: 金のブーツに使う金が手持ちと収納に ${goldAtHand(ctx)} 個分しかないため、金のブーツなしでネザーへ入ります（キープインベントリ中）。金は地下通路の壁の金鉱石から貯めます`)
  }
  return true
}

// Each arrival in the nether without gold boots on is one trip of the waiver.
function noteNether (ctx, now = Date.now()) {
  const wait = ctx.shared.netherBootsWait
  if (!wait || wait.inNether) return
  wait.inNether = true
  if (!ctx.runtime?.armor?.()?.worn?.some(piece => piece?.name === BOOTS)) (wait.trips ??= []).push(now)
}

function noteOverworld (ctx) { const wait = ctx.shared.netherBootsWait; if (wait?.inNether) wait.inNether = false }

module.exports = { bootsWaived, noteNether, noteOverworld, goldAtHand, WAIT_MS, TRIPS, TRIPS_MS, REST_MS }
