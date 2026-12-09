'use strict'

// Whether the server keeps the inventory over a death (the keepInventory game rule), read from what the server sent:
// the rules of the start of the game and the rule changes received since. A plan may leave out a step whose only use
// is to save cargo from a death (the trip home with the first two rods, the spare kit) while the rule is on.
function keepInventoryRule (ctx, state = null) {
  let rules = null
  try { rules = ctx?.runtime?.host?.()?.meta?.startGame?.gamerules } catch { rules = null }
  if (Array.isArray(rules) && rules.some(r => String(r?.name ?? '').toLowerCase() === 'keepinventory' && r?.value === true)) return true
  let seen = state
  if (!seen) { try { seen = ctx?.runtime?.raw?.() } catch { seen = null } }
  return seen?.gameRules?.keepinventory === true || seen?.gameRules?.keepInventory === true
}

module.exports = { keepInventoryRule }
