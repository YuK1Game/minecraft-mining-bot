'use strict'

const { scope, live, inventory, count, received, key } = require('./mine-common')
const { occupied } = require('./mine-carry')
const { count: inSlots, nether } = require('../dragon-supply-kit')

// Take the rest of the nether kit from the chest already at hand.
// The index selects the pair; the real 54-slot window authorizes the take.
async function tripStock (ctx, branch, layer) {
  const early = ctx.memory?.early, before = scope(ctx)
  if (ctx.memory?.stage !== 'early' || !early?.reserveReady || early.outfitted || early.mine?.branch !== branch ||
      !ctx.minePorts?.storage?.withdraw || !live(ctx, before) || branch.segmentTask || branch.vein ||
      ctx.memory.recovery || ctx.memory.lootRecovery) return
  const feet = ctx.getFeet(), room = branch.plan.storage.find(r => r.layer === layer)
  const seen = ctx.shared.playerChestMemory?.seen
  if (!feet || !seen || !room) return
  const pair = room.pairs.find(p => branch.storage?.pairs?.[p.id] && p.positions.some(b =>
    Math.hypot(b.x + 0.5 - feet.x, b.y - feet.y, b.z + 0.5 - feet.z) <= 3 && seen.has(key(b))))
  if (!pair) return
  const stone = nether.find(([name]) => name === 'cobblestone')[1]
  for (const [resource, targetHeld] of [['iron_ingot', 1], ['raw_iron', 1], ['cobblestone', stone]]) {
    if (!live(ctx, before) || occupied(inventory(ctx)) > 32) return
    if (resource !== 'cobblestone' && ['flint_and_steel', 'iron_ingot', 'raw_iron'].some(name => count(ctx, name))) continue
    const slots = pair.positions.map(b => seen.get(key(b))).find(Array.isArray)
    const have = count(ctx, resource)
    if (have >= targetHeld || !slots || !inSlots(resource, slots)) continue
    const out = await ctx.minePorts.storage.withdraw(branch.plan, { layer, resource, targetHeld, pairs: { [pair.id]: branch.storage.pairs[pair.id] } })
    if (!live(ctx, before) || !received(out)) return
    const gained = count(ctx, resource) - have
    if (gained > 0) ctx.log?.(`採掘場: 帰りに同じチェストから遠征用の ${resource} を ${gained} 個取り出しました。`)
  }
}

module.exports = { tripStock }
