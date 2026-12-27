'use strict'

const { scope, live, inventory, count, received, key } = require('./mine-common')
const { occupied } = require('./mine-carry')
const { count: inSlots, nether, compactReserveKit } = require('../dragon-supply-kit')

// Take other needed supplies from the chest already at hand.
// The index selects the pair; the real 54-slot window authorizes the take.
async function tripStock (ctx, branch, layer) {
  const early = ctx.memory?.early, before = scope(ctx)
  const outpost = ctx.shared?.expeditionStarterOnly && ctx.memory?.stage === 'stronghold' &&
    !ctx.memory.stronghold?.departed && !require('../keep-inventory').keepInventoryRule(ctx)
  if (!outpost && (ctx.memory?.stage !== 'early' || !early?.reserveReady || early.outfitted) || early?.mine?.branch !== branch ||
      !ctx.minePorts?.storage?.withdraw || !live(ctx, before) || branch.segmentTask || branch.vein ||
      ctx.memory.recovery || ctx.memory.lootRecovery) return
  const feet = ctx.getFeet(), room = branch.plan.storage.find(r => r.layer === layer)
  const seen = ctx.shared.playerChestMemory?.seen
  if (!feet || !seen || !room) return
  const pair = room.pairs.find(p => branch.storage?.pairs?.[p.id] && p.positions.some(b =>
    Math.hypot(b.x + 0.5 - feet.x, b.y - feet.y, b.z + 0.5 - feet.z) <= 3 && seen.has(key(b))))
  if (!pair) return
  const stone = nether.find(([name]) => name === 'cobblestone')[1]
  const order = [['iron_ingot', 1], ['raw_iron', 1], ['cobblestone', stone]]
  if (outpost) {
    const armor = ctx.runtime.armor?.()
    if (!armor?.known) return
    const worn = [...(armor.worn ?? []), armor.offhand].filter(i => i?.name).map(i => ({ ...i, count: 1 }))
    const needs = new Map(compactReserveKit(inventory(ctx).items, worn))
    const buckets = Math.max(0, needs.get('water_bucket') - count(ctx, 'water_bucket') - count(ctx, 'bucket'))
    const iron = (needs.get('iron_ingot') ?? 0) + 3 * buckets
    order.splice(0, order.length, ['iron_ingot', iron], ['raw_iron', iron])
  }
  let total = 0
  for (const [resource, target] of order) {
    if (!live(ctx, before) || occupied(inventory(ctx)) > 32) return
    if (!outpost && resource !== 'cobblestone' && ['flint_and_steel', 'iron_ingot', 'raw_iron'].some(name => count(ctx, name))) continue
    const targetHeld = outpost && resource === 'raw_iron' ? target - count(ctx, 'iron_ingot') : target
    const slots = pair.positions.map(b => seen.get(key(b))).find(Array.isArray)
    const have = count(ctx, resource)
    if (have >= targetHeld || !slots || !inSlots(resource, slots)) continue
    const out = await ctx.minePorts.storage.withdraw(branch.plan, { layer, resource, targetHeld, pairs: { [pair.id]: branch.storage.pairs[pair.id] } })
    if (!live(ctx, before) || !received(out)) return
    const gained = count(ctx, resource) - have
    total += Math.max(0, gained)
    if (gained > 0) ctx.log?.(`採掘場: 帰りに同じチェストから遠征用の ${resource} を ${gained} 個取り出しました。`)
  }
  return total
}

module.exports = { tripStock }
