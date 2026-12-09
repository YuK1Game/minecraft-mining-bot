'use strict'

// Gold ingots from gold nuggets before any gold is mined: nine nuggets a craft at a table.
//
// The nuggets come from the gold ore the nether tunnel passes (nether/tunnel-gold.js) and are banked with the other
// valuables when the bag fills, so the ones in the bag and the ones in a recorded chest both count. A craft that
// gives nothing rests this way for REST_MS and the ingots are made as before (raw gold from the mine).
const REST_MS = 30 * 60000
const NUGGETS_AN_INGOT = 9

// One step toward `target` ingots: a result of the supplies while nuggets are fetched or crafted, else null.
async function ingotsFromNuggets (ctx, target, { held, takeStored, station, bench, pending, cancelled = () => false, banked = () => 0 }) {
  const missing = target - held('gold_ingot'), now = (ctx.now ?? Date.now)()
  if (!(missing > 0) || ctx.shared.goldNuggetRestAt != null && now - ctx.shared.goldNuggetRestAt < REST_MS) return null
  const carried = held('gold_nugget'), stored = banked('gold_nugget')
  if (carried + stored < NUGGETS_AN_INGOT) return null
  if (carried < NUGGETS_AN_INGOT || carried < missing * NUGGETS_AN_INGOT && stored > 0) {
    const fetched = await takeStored('gold_nugget', Math.min(missing * NUGGETS_AN_INGOT, carried + stored))
    if (fetched) return fetched
    if (held('gold_nugget') < NUGGETS_AN_INGOT) return null
  }
  const table = await station('crafting_table')
  if (cancelled()) return null
  if (!table) return pending('金塊から金インゴットを作る作業台を用意します。')
  if (await bench.craftAtTable(table, 'minecraft:gold_ingot', 1)) return pending('金塊 9 個から金インゴットを作りました。')
  ctx.shared.goldNuggetRestAt = now
  ctx.log?.(`プレイヤーモード: 金塊から金インゴットを作れませんでした（${bench.refusal?.() ?? '理由不明'}）。30 分は金の原石から作ります`)
  return null
}

module.exports = { ingotsFromNuggets, REST_MS, NUGGETS_AN_INGOT }
