'use strict'

const { digTool } = require('../dig-tool')
const { blockRule } = require('../../quarry/quarry-rules')
const { nextGear } = require('../player-diamond-gear')
const { pickFor } = require('../dragon-supply-recipes')
const { count } = require('../dragon-supply-kit')
const { blocked, interrupted } = require('../return/return-result')
const { scopeOf } = require('./mine-observed')
const { prerequisiteResult } = require('./mine-common')
const PICKS = ['wooden', 'wooden', 'stone', 'iron', 'diamond']

// Admission and the actual mining hand use the same received durability
// rule. A two-use or unknown pick cannot keep a shaft stuck on one block.
function createMineTools (ctx, actions) {
  return async ({ request = null, blockName = null } = {}) => {
    if (ctx.cancelled() || ctx.signal?.aborted) return interrupted('MINE_INTERRUPTED')
    const inventory = actions.inventory()
    if (!inventory) return blocked('MINE_INVENTORY_UNKNOWN', { kind: 'inventory_update' })
    const resource = request?.resource ?? 'raw_iron'
    // Cobblestone has no ore block: 'minecraft:cobblestone_ore' read as a protected ore, no pick ever matched it, and a stone pickaxe
    // was made for each look until the bag was full (live 2026-12-03 04:15-04:20 JST, 13 stone pickaxes, 「cobblestone
    // 52/67 ← stone_pickaxe 5/7」). Cobblestone is dug from stone.
    const oreBlock = 'minecraft:' + resource.replace(/^raw_/, '') + '_ore'
    const requestedBlock = resource === 'cobblestone' ? 'minecraft:stone' : oreBlock
    const remainingTier = blockName ? blockRule(blockName)?.tier : 0
    const requiresUpgrade = remainingTier > (blockRule(requestedBlock)?.tier ?? 0)
    const block = requiresUpgrade ? blockName : requestedBlock
    const tool = digTool(inventory.items, block)
    if (tool) return actions.done('MINE_TOOL_READY', { tool })
    const material = requiresUpgrade ? PICKS[remainingTier] : pickFor[resource]
    // Coal asks only for a wooden pick, but a wooden pick needs planks, and planks a log; with cobblestone and sticks
    // carried a stone pick is made instead (live 2026-11-29 03:46 JST: cobblestone 48, stick 10, 「wooden_pickaxe 0/1 ←
    // planks 1/3 ← log 0/1」, three 48 m wood trips while hunger fell to 10).
    const stoneParts = count('cobblestone', inventory.items) >= 3 && count('stick', inventory.items) >= 2
    let name = ((material === 'wooden' || !material) && stoneParts ? 'stone' : material ?? 'stone') + '_pickaxe'
    const diamondWork = resource === 'diamond' || /^minecraft:(?:deepslate_)?diamond_ore$/.test(blockName ?? '')
    if (diamondWork && request?.requester === 'early' &&
        ctx.memory?.stage === 'early' && ctx.memory.early?.reserveReady === true) {
      const diamonds = count('diamond', inventory.items)
      const next = nextGear({ items: inventory.items, worn: ctx.runtime.armor?.(), diamonds })
      // If the ore is already carried, the expedition's next tool can also
      // finish the open room instead of requiring an intermediate iron tool.
      if ((resource !== 'diamond' || diamonds >= request.targetHeld) && next?.output === 'diamond_pickaxe') name = next.output
    }
    const scope = scopeOf(ctx)
    // An upgrade asked for from inside the same tool's own gathering is not asked again: a gold ore in the iron corridor
    // asked an iron pickaxe, whose iron was asked of this very corridor, and so on without end. The promises resolved at
    // once, the event loop never turned and the process froze at 100% CPU and 3.5 GB three times (live 2026-11-29
    // 10:26-10:38 JST, upper:branch-104-right:27, gold_ore at (10003,16,9954), on the way to iron_pickaxe 0/1).
    // The face is refused as a tool hazard instead; the branch is closed after its tries.
    const asking = ctx.shared ? (ctx.shared.mineToolAsking ??= new Set()) : new Set()
    if (requiresUpgrade && asking.has(name)) return blocked('MINE_TOOL_UNAVAILABLE', { kind: 'inventory_update' }, { detail: `${name} を用意する途中のため、${blockName} は掘りません。` })
    // acquire's exact count includes a worn two-use pick. Ask for one more
    // using its own counting rule, so it cannot answer "already carried".
    asking.add(name)
    let supplied
    // A stone pick is made at the surface table: with the parts for two carried, two are made on the one climb out, as
    // each lasts about half an hour of corridor (live 2026-11-29 16:25, 17:01, 18:32 JST: a climb for each).
    // Up to three spares from the parts carried: one spare still meant a climb out every hour and a half, 18 stone picks
    // and 37 surface table visits in a day (live 2026-12-05 08:31 - 2026-12-06 08:31 JST).
    const spare = name === 'stone_pickaxe' ? Math.max(0, Math.min(3, Math.floor(count('cobblestone', inventory.items) / 3) - 1, Math.floor(count('stick', inventory.items) / 2) - 1)) : 0
    try { supplied = await ctx.supplies.acquire(name, count(name, inventory.items) + 1 + spare) } finally { asking.delete(name) }
    if (ctx.cancelled() || ctx.signal?.aborted || scopeOf(ctx) !== scope) return interrupted('MINE_INTERRUPTED')
    return prerequisiteResult(supplied, blocked('MINE_TOOL_SUPPLY', { kind: 'inventory_update' }, { detail: `${name} の稼働可能な耐久度を受信してから施工します。` }))
  }
}

module.exports = { createMineTools }
