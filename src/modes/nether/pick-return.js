'use strict'

// Back on the overworld for pickaxes and nothing else: the kit the Bot came back in is the kit it goes in with.
//
// The tunnel sends the Bot back through the gate when no pickaxe carried digs rock (fortress-tunnel.js 「岩に使える
// ツルハシがなくなったため、地上へ戻って用意します」). On the overworld the nether kit was then judged from its first
// line: the food line again, the arrows, the boots, each with its ten minutes. Live 2026-12-09 23:34 JST the Bot came
// out 32 m short of the fortress with a table, 73 cobblestone, sticks, planks and 8 cooked fish: three pickaxes are
// half a minute of crafting, the full kit is a walk home.
// The state says it without a mark kept anywhere: the nether stage, the tunnel begun, a kit accepted before
// (dragon-supplies.js `filled`), every item kept on a death, and no pickaxe the hands take for rock. Then the kit is
// committed as after a death in the nether (kit-commit.js `reenter`, three an hour): a pickaxe for rock, a sword and
// food at the turn-back line are still asked, and the pickaxes are made from the bag where the Bot stands.
// The fortress seen or the tunnel at its end changes none of it. Both were asked to be absent, and from the minute the
// bricks were seen (2026-12-10 00:38 JST) the rule never applied again: at 01:47 the Bot came out with no pickaxe for
// rock, 328 m of a tunnel left, and the kit was judged in full. An iron helmet was missing: 179 m home, a death by
// the skeletons there at 02:12, ten minutes on the helmet, fishing for 32 food, and no departure by 02:55.
const { noPickFor } = require('../dig-tool')

const BEGUN = 16 // dug cells: a tunnel that has left the gate

function backForPicks ({ nether = null, accepted = false, keepInventory = false, items = null } = {}) {
  if (!keepInventory || accepted !== true || !Array.isArray(items)) return false
  const plan = nether?.fortressTunnel
  if (!plan || !Array.isArray(plan.dug) || plan.dug.length < BEGUN) return false
  return noPickFor(items)
}

module.exports = { backForPicks, BEGUN }
