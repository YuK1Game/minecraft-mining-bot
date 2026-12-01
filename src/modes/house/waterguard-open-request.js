'use strict'

// Which saved material request an open build (the upgrade begun, its walls not yet closed) drops instead of waiting on.
// While the build is open the runtime serves no request (it does not leave an opening to gather), so a request saved
// then is never filled and holds every look. Water is not gathered at all: a bucket is carried or it is not, and the
// watering's own refill goes to the water. Live 2026-12-02 04:56 JST: one refill that found no way to the pool saved
// 「water_bucket 1」, and the build stood on 「拡張中の外壁を閉じる材料を再確認しています」 with two buckets carried.
const WATER = new Set(['water_bucket', 'bucket'])
const bare = name => String(name ?? '').replace(/^minecraft:/, '')

function droppable (request) {
  return !!request && WATER.has(bare(request.name))
}

module.exports = { droppable }
