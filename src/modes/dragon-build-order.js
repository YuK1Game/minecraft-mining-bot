'use strict'

// How long the base's objectives keep at an order the mine has open, before closing it (dragon-early.js).
//
// The first bound was ten minutes by the clock from the first look at the order: one coal for a furnace had been
// looked for through the upper branches for thirty-three minutes with 515 cobblestone in the bag (live 2026-11-30
// 10:00-10:33 JST). By the clock it also cut an order nothing else can fill. Live 2026-12-01 15:55-16:07 JST, the
// expansion needing nine raw iron for its bucket and iron doors: the walk to the mine, the stone pickaxe, a climb
// out for planks and a tree whose logs were out of sight took eight of the ten minutes, four were spent at the
// face, the order was closed with none, the Bot walked home, the build asked for the same nine and it walked back.
//
// The bound counts the time spent inside the mine since the order last gained anything: time on the way, at the
// table or after wood is not the order failing, and an order that is filling is not cut.
const ORDER_MS = 10 * 60000
// An order nothing else fills is not closed at all: the build that closed a raw iron order asked for the same iron on
// its next look, and each closing was a walk home and back for nothing (live 2026-12-01 16:36, 17:05, 17:59 JST; owner
// 18:08: 「掘れるんならブランチマイニング続ければ鉄入手できるよね？」). Coal has charcoal, stone has cobblestone.
const KEPT = new Set(['raw_iron', 'iron_ingot', 'iron_ore'])
// A gap between two looks longer than this is not counted whole (a long step, a pause of the process).
const LOOK_MS = 3 * 60000

// shared.dragonBuildOrder: { key, last, spent, held }. held: the order's resource carried now, or null when unknown.
// Returns true when the order is to be closed; the order's clock is then forgotten.
function orderOverdue (shared, order, { now, held = null, inMine = false }) {
  if (KEPT.has(order.resource)) return false
  const key = `${order.resource}:${order.targetHeld}`
  let clock = shared.dragonBuildOrder
  if (clock?.key !== key) clock = shared.dragonBuildOrder = { key, last: now, spent: 0, held }
  if (Number.isFinite(held)) {
    if (Number.isFinite(clock.held) && held > clock.held) clock.spent = 0
    clock.held = held
  }
  const passed = Math.min(Math.max(0, now - clock.last), LOOK_MS)
  clock.last = now
  if (inMine) clock.spent += passed
  if (clock.spent < ORDER_MS) return false
  delete shared.dragonBuildOrder
  return true
}

module.exports = { orderOverdue, ORDER_MS, LOOK_MS }
