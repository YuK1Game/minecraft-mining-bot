'use strict'

const { digTool, diggerWanted, stickParts } = require('../dig-tool')
const { blockRule } = require('../../quarry/quarry-rules')
const { nextGear } = require('../player-diamond-gear')
const { pickFor } = require('../dragon-supply-recipes')
const { count } = require('../dragon-supply-kit')
const { blocked, interrupted } = require('../return/return-result')
const { scopeOf } = require('./mine-observed')
const { prerequisiteResult } = require('./mine-common')
const { createMineTable } = require('./mine-table')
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
// These are separate server recipes. A mixture of two kinds of rock
// must never be used as a count of three for the tool recipe.
function pickRock (ctx, items) {
  const stone = count('cobblestone', items), deep = count('cobbled_deepslate', items)
  return stone < 3 && deep >= 3 && ctx.runtime?.deepPickRecipe?.() === true
    ? { material: 'cobbled_deepslate', count: deep } : { material: 'cobblestone', count: stone }
}

function rockPickWanted (ctx, items) {
  const shared = ctx.shared
  if (diggerWanted(items, name => name === 'cobblestone' ? pickRock(ctx, items).count : count(name, items)) !== 'make') { if (shared) delete shared.mineRockPick; return false }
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

// Make one spare from surplus parts while there is still a pick to open
// a wall pocket, or at home before the first descent. Never leave for it.
function spareStation (ctx, items, tool, shaftOnly, table) {
  const branch = ctx.memory?.early?.mine?.branch, plan = branch?.plan, shaft = plan?.shaft
  if (!ctx.shared || !plan?.id || !shaft || tool?.name !== 'minecraft:stone_pickaxe' || items.length > 32) return false
  const picks = items.filter(row => row.count > 0 && /_pickaxe$/.test(row.name))
  if (pickRock(ctx, items).count < 35 || (count('stick', items) < 2 && count('planks', items) < 2 && !count('log', items))) return false
  if (!shaftOnly) {
    // One 3 m main section takes 18 body blocks and six floors. A second
    // tool with two uses left cannot cover a full section. Use the same
    // durability rules as the hand and keep using each old pick to zero.
    if (!(tool.remaining > 0 && tool.remaining <= 24) || branch.pendingAction || branch.vein ||
        !ctx.getBlock || !ctx.getFeet?.() || !table.ready(branch, { wood: count('stick', items) >= 2 ? 0 : 2 })) return false
    const uses = picks.reduce((sum, p) => sum + (digTool([p], 'minecraft:stone')?.remaining ?? 0), 0)
    if (uses > 24) return false
    // Do not leave the current stand for an optional spare. The actual
    // workbench supply can still seek another stand when required.
    return table.near() || table.spots(plan).length ? 'wall' : false
  }
  if (picks.length !== 1 || branch.shaft?.entry || branch.shaft?.depth < shaft.topY || ctx.shared.mineSpareAsked === plan.id ||
      !(tool.remaining < shaft.topY - shaft.bottomY)) return false
  if (!require('../house/house-exit').inside(ctx.shared.playerHouse?.origin, ctx.getFeet?.())) return false
  ctx.shared.mineSpareAsked = plan.id
  return 'home'
}

// Admission and the actual mining hand use the same received durability
// rule. A two-use or unknown pick cannot keep a shaft stuck on one block.
function createMineTools (ctx, actions) {
  const table = createMineTable(ctx, actions)
  return async ({ request = null, blockName = null, shaftOnly = false } = {}) => {
    if (ctx.cancelled() || ctx.signal?.aborted) return interrupted('MINE_INTERRUPTED')
    // Before every step: a table the wall kept from a craft cut off comes back to the bag while the Bot is by it.
    if (ctx.shared?.mineTablePlaced) await table.reclaim()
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
    const extra = !!tool && !asking.has('stone_pickaxe') && spareStation(ctx, inventory.items, tool, shaftOnly, table)
    const rock = extra || (!!tool && !asking.has('stone_pickaxe') && rockPickWanted(ctx, inventory.items))
    if (tool && !rock) return actions.done('MINE_TOOL_READY', { tool })
    const material = rock ? 'stone' : requiresUpgrade ? PICKS[remainingTier] : pickFor[resource]
    // Coal asks only for a wooden pick, but a wooden pick needs planks, and planks a log; with cobblestone and sticks
    // carried a stone pick is made instead (live 2026-11-29 03:46 JST: cobblestone 48, stick 10, 「wooden_pickaxe 0/1 ←
    // planks 1/3 ← log 0/1」, three 48 m wood trips while hunger fell to 10).
    const stoneParts = pickRock(ctx, inventory.items).count >= 3 && count('stick', inventory.items) >= 2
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
    const spare = name === 'stone_pickaxe' ? Math.max(0, Math.min(3, Math.floor(pickRock(ctx, inventory.items).count / 3) - 1, Math.floor(stickParts(item => count(item, inventory.items)) / 2) - 1)) : 0
    const target = count(name, inventory.items) + 1 + (extra ? 0 : spare)
    // Away from the house a call makes one thing (dragon-supplies.js gain: one craft a call), and the next look found the
    // first stone pickaxe and went back down without the spares. The steps go on in this call while each changes what is
    // carried (the sticks, then a pickaxe each), as the expedition makes its sword (dragon-supplies.js arm).
    const carried = () => { const items = actions.inventory()?.items ?? []; return [name, 'stick', 'planks', 'log'].map(part => count(part, items)).join() }
    // In the mine the stone pickaxes are made where the Bot stands, at the table it carries set into the corridor's wall
    // (mine-table.js), when the parts are carried: no climb to the surface table, which is held from dusk to morning
    // (mine-night.js; live 2026-12-25 09:15-11:04 JST, four nights stood through on 「← stone_pickaxe 0/1」).
    let here = null
    const bag = () => actions.inventory()?.items ?? []
    const made = () => count(name, bag())
    const first = made()
    // The planks the pickaxe's own sticks take (none with two sticks carried), and the parts of one more pickaxe in the
    // bag: in the mine only what they make is made, as no wood is looked for from there (its way out is the surface's).
    const wood = () => count('stick', bag()) >= 2 ? 0 : 2
    const parts = () => pickRock(ctx, bag()).count >= 3 && (count('stick', bag()) >= 2 || count('planks', bag()) >= 2 || count('log', bag()) >= 1)
    try {
      if (extra !== 'home' && name === 'stone_pickaxe' && parts()) here = await table.set(undefined, { wood: wood() })
      if (extra === 'wall' && !here) {
        if (ctx.cancelled() || ctx.signal?.aborted || scopeOf(ctx) !== scope) return interrupted('MINE_INTERRUPTED')
        const stillHeld = digTool(bag(), block)
        return stillHeld ? actions.done('MINE_TOOL_READY', { tool: stillHeld }) : blocked('MINE_TOOL_SUPPLY', { kind: 'inventory_update' })
      }
      // Each craft at it takes the table back (bench.craftAtTable): the next is set beside the Bot again.
      if (here) ctx.mineCraftHere = { set: () => table.set(undefined, { wood: wood() }) }
      for (let step = 0; step < (name === 'stone_pickaxe' ? 8 : 1); step++) {
        if (here && step > 0 && !parts()) break
        const before = carried()
        supplied = await ctx.supplies.acquire(name, target)
        if (supplied?.done === true || ctx.cancelled() || ctx.signal?.aborted || scopeOf(ctx) !== scope || carried() === before) break
      }
    } finally {
      asking.delete(name)
      if (here) {
        delete ctx.mineCraftHere
        const interrupted = ctx.cancelled() || ctx.signal?.aborted || scopeOf(ctx) !== scope
        // A table that made nothing is not set down again at once: the craft goes to the surface for a while.
        if (!interrupted && made() <= first) table.rest(supplied?.result?.detail ?? supplied?.reason ?? 'ツルハシを作れませんでした')
        if (!interrupted) await table.back()
      }
    }
    if (ctx.cancelled() || ctx.signal?.aborted || scopeOf(ctx) !== scope) return interrupted('MINE_INTERRUPTED')
    const fallback = blocked('MINE_TOOL_SUPPLY', { kind: 'inventory_update' }, { detail: rock ? '岩を掘る石のツルハシを作ってから施工します。' : `${name} の稼働可能な耐久度を受信してから施工します。` })
    // Pickaxes made at the mine's table go to work: the last step's answer (the parts run out) holds nothing.
    if (here && made() > first) return fallback
    return prerequisiteResult(supplied, fallback)
  }
}

module.exports = { createMineTools, pickRock }
