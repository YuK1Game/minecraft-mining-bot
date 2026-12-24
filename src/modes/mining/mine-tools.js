'use strict'

const { digTool, diggerWanted, stickParts } = require('../dig-tool')
const { blockRule } = require('../../quarry/quarry-rules')
const { nextGear } = require('../player-diamond-gear')
const { pickFor } = require('../dragon-supply-recipes')
const { count } = require('../dragon-supply-kit')
const { blocked, interrupted } = require('../return/return-result')
const { scopeOf } = require('./mine-observed')
const { prerequisiteResult } = require('./mine-common')
const PICKS = ['wooden', 'wooden', 'stone', 'iron', 'diamond']
// The rock of the mine (corridors, shaft, the stone round the ore) is dug with a stone pickaxe made of the parts
// carried, and a better one is kept for the ore only it mines (dig-tool.js diggerWanted, the rule the expedition keeps on
// the surface). The ore asked for may be one a better pickaxe mines too: with the iron pickaxe in the bag the admission
// below was satisfied and the hands took it for the rock (digTool: the lowest working tier) as soon as the stone ones
// were worn out. Live 2026-12-25 04:36-04:56 JST, plan 3ca68b347d83f0d158a9 at Y48: the iron pickaxe went from 154
// uses to none in the corridor, while the iron came at about 2.5 an hour; the goal went back from the shield's 24 iron
// to the pickaxe's 3, and so on each hour.
// The wait for it is bounded: no stone pickaxe made of the parts in ROCK_ASK_MS, the rock is dug with what is carried
// for ROCK_REST_MS (the old way), and then asked again.
const ROCK_ASK_MS = 10 * 60000, ROCK_REST_MS = 30 * 60000
function rockPickWanted (ctx, items) {
  const shared = ctx.shared
  if (diggerWanted(items, name => count(name, items)) !== 'make') { if (shared) delete shared.mineRockPick; return false }
  if (!shared) return true
  const now = (ctx.now ?? Date.now)(), ask = shared.mineRockPick
  if (!ask || Number.isFinite(ask.restUntil) && now >= ask.restUntil) {
    shared.mineRockPick = { since: now }
    ctx.log?.('採掘場: 岩に使える石のツルハシがないため、持っている材料で作ってから掘ります（良いツルハシは、それが要る鉱石に残します）')
    return true
  }
  if (Number.isFinite(ask.restUntil)) return false
  if (now - ask.since < ROCK_ASK_MS) return true
  ask.restUntil = now + ROCK_REST_MS
  ctx.log?.(`採掘場: 岩を掘る石のツルハシを ${ROCK_ASK_MS / 60000} 分で作れなかったため、${ROCK_REST_MS / 60000} 分は持っているツルハシで掘ります`)
  return false
}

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
    const asking = ctx.shared ? (ctx.shared.mineToolAsking ??= new Set()) : new Set()
    // Not from inside the making of a stone pickaxe itself.
    const rock = !!tool && !asking.has('stone_pickaxe') && rockPickWanted(ctx, inventory.items)
    if (tool && !rock) return actions.done('MINE_TOOL_READY', { tool })
    const material = rock ? 'stone' : requiresUpgrade ? PICKS[remainingTier] : pickFor[resource]
    // Coal asks only for a wooden pick, but a wooden pick needs planks, and planks a log; with cobblestone and sticks
    // carried a stone pick is made instead (live 2026-11-29 03:46 JST: cobblestone 48, stick 10, 「wooden_pickaxe 0/1 ←
    // planks 1/3 ← log 0/1」, three 48 m wood trips while hunger fell to 10).
    const stoneParts = count('cobblestone', inventory.items) >= 3 && count('stick', inventory.items) >= 2
    let name = ((material === 'wooden' || !material) && stoneParts ? 'stone' : material ?? 'stone') + '_pickaxe'
    const diamondWork = resource === 'diamond' || /^minecraft:(?:deepslate_)?diamond_ore$/.test(blockName ?? '')
    if (!rock && diamondWork && request?.requester === 'early' &&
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
    if (requiresUpgrade && !rock && asking.has(name)) return blocked('MINE_TOOL_UNAVAILABLE', { kind: 'inventory_update' }, { detail: `${name} を用意する途中のため、${blockName} は掘りません。` })
    // acquire's exact count includes a worn two-use pick. Ask for one more
    // using its own counting rule, so it cannot answer "already carried".
    asking.add(name)
    let supplied
    // A stone pick is made at the surface table: with the parts for two carried, two are made on the one climb out, as
    // each lasts about half an hour of corridor (live 2026-11-29 16:25, 17:01, 18:32 JST: a climb for each).
    // Up to three spares from the parts carried: one spare still meant a climb out every hour and a half, 18 stone picks
    // and 37 surface table visits in a day (live 2026-12-05 08:31 - 2026-12-06 08:31 JST).
    // The sticks are counted with those the planks and one log carried make (dig-tool.js stickParts).
    const spare = name === 'stone_pickaxe' ? Math.max(0, Math.min(3, Math.floor(count('cobblestone', inventory.items) / 3) - 1, Math.floor(stickParts(item => count(item, inventory.items)) / 2) - 1)) : 0
    const target = count(name, inventory.items) + 1 + spare
    // Away from the house a call makes one thing (dragon-supplies.js gain: one craft a call), and the next look found the
    // first stone pickaxe and went back down without the spares. The steps go on in this call while each changes what is
    // carried (the sticks, then a pickaxe each), as the expedition makes its sword (dragon-supplies.js arm).
    const carried = () => { const items = actions.inventory()?.items ?? []; return [name, 'stick', 'planks', 'log'].map(part => count(part, items)).join() }
    try {
      for (let step = 0; step < (name === 'stone_pickaxe' ? 8 : 1); step++) {
        const before = carried()
        supplied = await ctx.supplies.acquire(name, target)
        if (supplied?.done === true || ctx.cancelled() || ctx.signal?.aborted || scopeOf(ctx) !== scope || carried() === before) break
      }
    } finally { asking.delete(name) }
    if (ctx.cancelled() || ctx.signal?.aborted || scopeOf(ctx) !== scope) return interrupted('MINE_INTERRUPTED')
    return prerequisiteResult(supplied, blocked('MINE_TOOL_SUPPLY', { kind: 'inventory_update' }, { detail: rock ? '岩を掘る石のツルハシを作ってから施工します。' : `${name} の稼働可能な耐久度を受信してから施工します。` }))
  }
}

module.exports = { createMineTools }
