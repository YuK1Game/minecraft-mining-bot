'use strict'

const { toolState } = require('../../quarry/quarry-rules')

function removalToolBudget (ctx, phase) {
  const inventory = typeof ctx.getInventory === 'function' ? ctx.getInventory() : ctx.runtime.inventory()
  if (inventory?.known !== true || inventory.uncertain || ctx.shared.inventoryUncertain) return { known: false, ready: false }
  const rows = inventory.items.filter(row => Number.isInteger(row.slot) && row.slot >= 0 && row.slot < 36 && row.count === 1)
  const tools = rows.map(row => toolState(row, { reserveMinUses: 2, disposableMaxTier: 3 })).filter(tool => tool?.kind === 'pickaxe' && tool.usable)
  const available = tools.reduce((sum, tool) => sum + Math.max(0, tool.remaining - tool.reserve + Number(tool.disposable)), 0)
  // Wall torches detach when their owned support is mined. Every other
  // temporary part uses at most one ordinary block break with the pick.
  const required = phase.removals.filter(step => step.expectedCells[0].shape !== 'wall_torch' && !phase.progress.upgrade.removed?.includes(step.sourceId)).length
  return { known: true, ready: available >= required, available, required,
    target: rows.filter(row => row.name === 'minecraft:stone_pickaxe').length + 1 }
}

module.exports = { removalToolBudget }
