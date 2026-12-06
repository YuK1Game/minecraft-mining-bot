'use strict'

// A craft refused for want of a slot to put its result in.
//
// The pack room (dragon-pack-room.js) is asked from the expedition's step loop, before a step, and not while enemies are
// near or the mine's storage trip holds the turn. A craft that found every slot taken was therefore asked again as it
// stood: the table set down, the craft refused 「クラフト結果を置く空きスロットがありません」, the table taken up, every
// five seconds (live 2026-12-01 04:51-05:10 JST, a stone pickaxe for the base's expansion, 230 times).
// Here the refusal itself asks the pack room, at once and whatever its one-minute rest says. True when a slot was freed.
const { packRoom } = require('./dragon-pack-room')
const { activeSupplyKeep } = require('./dragon-pack-stash')
const { mergeKeep, waterguardKeep } = require('./house/waterguard-carry')

async function relieveFullBag (ctx, refusal) {
  if (!/空きスロット/.test(String(refusal ?? '')) || typeof ctx?.drop !== 'function' || ctx.cancelled?.()) return false
  const shared = ctx.shared ?? {}
  delete shared.dragonPackAt
  let out = null
  try {
    out = await packRoom({ shared, getInventory: () => shared.inventoryUncertain ? null : ctx.runtime.inventory(), getFeet: ctx.getFeet, drop: ctx.drop, walk: ctx.walk,
      why: () => ctx.hands?.why?.(), cells: ctx.cells, keep: () => mergeKeep(waterguardKeep(ctx.memory?.early?.waterguard), activeSupplyKeep(ctx)), log: ctx.log, dig: require('./discard-dig').discardDigger(ctx), seal: require('./discard-dig').discardSealer(ctx) })
  } catch { out = null }
  if (!out) {
    shared.dragonStashPending = true
    delete shared.dragonStashRetainedUntil
  }
  return !!out
}

module.exports = { relieveFullBag }
