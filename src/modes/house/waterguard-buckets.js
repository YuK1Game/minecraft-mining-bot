'use strict'

// More buckets for the watering, from iron already carried.
//
// Every watered cell is one bucket of water. With the one bucket of the plan each cell was a walk to the pool and
// back: about a minute and a half a cell with the pool 27 m of path away, five hours for the floor's 208 cells alone
// (live 2026-12-02 04:26-04:30 JST, 「給水を確認しました」 at 04:26:07, 04:28:23, 04:29:46). The Bot carried three iron
// ingots the whole time: one more bucket, and every trip waters two cells (waterguard-place.js fills every empty bucket
// at the source).
//
// Only iron in the bag is used: nothing is mined, smelted or gathered for it, and the build is not left for it. The
// build's own material step makes it at the home's table (waterguard-supply.js, `allowGather: false`); the general
// supplies would first finish the mine's open work. After LOOKS looks that made none the watering goes on with what
// is carried.
const WANT = 4, LOOKS = 20
const count = (inventory, name) => (inventory?.items ?? []).filter(row => row.name === `minecraft:${name}` && row.count > 0).reduce((sum, row) => sum + row.count, 0)

// Whether one more bucket is to be made now: { empty, total } or null.
function bucketWanted (inventory, state) {
  if (state?.starter?.upgrade?.started !== true || inventory?.known !== true) return null
  const empty = count(inventory, 'bucket'), total = empty + count(inventory, 'water_bucket')
  if (total < 1 || total >= WANT || count(inventory, 'iron_ingot') < 3) return null
  const work = state.bucketWork
  if (work && work.total === total && work.looks >= LOOKS) return null
  return { empty, total }
}

// One look of making it. `material(ctx, step, options)` is the build's material step. Null when nothing is to be made;
// otherwise { made } (made: the bag holds one more).
async function moreBuckets (ctx, state, material) {
  const read = () => ctx.getInventory?.() ?? ctx.runtime?.inventory?.()
  const wanted = bucketWanted(read(), state)
  if (!wanted || typeof material !== 'function') return null
  const work = state.bucketWork?.total === wanted.total ? state.bucketWork : (state.bucketWork = { total: wanted.total, looks: 0 })
  if (work.looks === 0) ctx.log?.(`プレイヤーモード: 給水の往復を減らすため、手持ちの鉄でバケツを増やします（いま ${wanted.total} 個）`)
  work.looks++
  await material(ctx, { id: 'upgrade:bucket', kind: 'place', item: 'bucket', nativeItem: 'minecraft:bucket', origin: state.origin }, { minimum: wanted.empty + 1, amount: wanted.empty + 1, allowGather: false })
  const now = read(), total = count(now, 'bucket') + count(now, 'water_bucket')
  if (total > wanted.total) { delete state.bucketWork; ctx.log?.(`プレイヤーモード: バケツを ${total} 個にしました`) }
  return { made: total > wanted.total }
}

module.exports = { bucketWanted, moreBuckets, WANT, LOOKS }
