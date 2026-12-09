'use strict'

// Back on the overworld for pickaxes and nothing else: the kit the Bot came back in is the kit it goes in with.
//
// The tunnel sends the Bot back through the gate when no pickaxe carried digs rock (fortress-tunnel.js 「岩に使える
// ツルハシがなくなったため、地上へ戻って用意します」). On the overworld the nether kit was then judged from its first
// line: the food line again, the arrows, the boots, each with its ten minutes. Live 2026-12-09 23:34 JST the Bot came
// out 32 m short of the fortress with a table, 73 cobblestone, sticks, planks and 8 cooked fish: three pickaxes are
// half a minute of crafting, the full kit is a walk home.
// The state says it without a mark kept anywhere: the nether stage, the tunnel begun and not finished, a kit accepted
// before (dragon-supplies.js `filled`), every item kept on a death, and no pickaxe the hands take for rock. Then the
// kit is committed as after a death in the nether (kit-commit.js `reenter`, three an hour): a pickaxe for rock, a
// sword and food at the turn-back line are still asked, and the pickaxes are made from the bag where the Bot stands.
const { noPickFor } = require('../dig-tool')

const BEGUN = 16 // dug cells: a tunnel that has left the gate

function backForPicks ({ nether = null, accepted = false, keepInventory = false, items = null } = {}) {
  if (!keepInventory || accepted !== true || !Array.isArray(items)) return false
  const plan = nether?.fortressTunnel
  if (!plan || !Array.isArray(plan.dug) || plan.dug.length < BEGUN || nether.fortress || plan.done && !plan.walled) return false
  return noPickFor(items)
}

module.exports = { backForPicks, BEGUN }
