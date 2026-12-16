'use strict'
// サーバーから受け取った地形だけで地図アイテム風の地表を記録する。
// - subchunk の高さマップ（heightmap_type=has_data）が「この区画に地表がある」と示した列だけを使う。
//   高さマップの並び（[z][x] か [x][z]）と「最上段か、その1つ上か」は、受信ブロックと照合して区画ごとに決める。
// - その列の最上段から下へ、地図に写るブロック（色あり）まで降りて色・高さ・水深を記録する。
// - 記録済みの列でブロックが置かれた・壊れた（update_block）ときは、その列を引き直す。
// 未受信のブロックに当たった列は記録しない（未知を地形と見なさない）。
const { colorOf, WATER } = require('../common/map-colors')

const SCAN_LIMIT = 48
const BATCH = 24

function createWorldMapRecorder ({ world, store, realmId, flushMs = 10000, log = () => {}, schedule = fn => setImmediate(fn), timers = { setInterval, clearInterval } } = {}) {
  const queue = []
  let scheduled = false
  let stopped = false

  // 列 (x, z) を top から下へ見て、地図に写る最初のブロックを返す。未受信に当たれば null。
  function scanColumn (x, top, z) {
    for (let y = top; y > top - SCAN_LIMIT; y--) {
      const block = world.getBlock(x, y, z)
      if (!block.known) return null
      const color = colorOf(block.name)
      if (!color) continue
      if (color !== WATER) return { color, height: y, depth: 0 }
      let depth = 1
      for (; depth < 30; depth++) {
        const below = world.getBlock(x, y - depth, z)
        if (!below.known) break
        if (colorOf(below.name) !== WATER) break
      }
      return { color, height: y, depth }
    }
    return null
  }

  const solid = (x, y, z) => { const b = world.getBlock(x, y, z); return b.known ? b.name !== 'minecraft:air' : null }

  // v の段が空気なら「最上段+1」、空気以外なら「最上段」だけが候補。
  // 未受信はどちらでもない。返値は一致した候補のビット (1: v-1, 2: v)。
  function matchTop (x, y, z) {
    const at = solid(x, y, z)
    if (at === false) return solid(x, y - 1, z) === true ? 1 : 0
    if (at === true) return solid(x, y + 1, z) === false ? 2 : 0
    return 0
  }

  function recordSection ({ x: sx, y: sy, z: sz, heightmap, realm, dimension }) {
    if (!Array.isArray(heightmap) || heightmap.length !== 16) return 0
    const valid = v => Number.isInteger(v) && v >= 0 && v <= 16
    // 先に [z][x] の v-1, v、次に [x][z] の v-1, v。同数なら従来どおり先を採用。
    const hits = [0, 0, 0, 0]
    const matches = new Uint8Array(256)
    for (let lz = 0; lz < 16; lz++) {
      for (let lx = 0; lx < 16; lx++) {
        const x = sx * 16 + lx, z = sz * 16 + lz
        const a = heightmap[lz]?.[lx], b = heightmap[lx]?.[lz]
        const first = valid(a) ? matchTop(x, sy * 16 + a, z) : 0
        const second = a === b ? first : valid(b) ? matchTop(x, sy * 16 + b, z) : 0
        if (first) hits[first - 1]++
        if (second) hits[second + 1]++
        matches[lz * 16 + lx] = first | (second << 2)
      }
    }
    let best = 0
    for (let i = 1; i < hits.length; i++) if (hits[i] > hits[best]) best = i
    const transpose = best >= 2, offset = best % 2 === 0 ? 1 : 0
    let changed = 0
    for (let lz = 0; lz < 16; lz++) {
      for (let lx = 0; lx < 16; lx++) {
        const v = transpose ? heightmap[lx]?.[lz] : heightmap[lz]?.[lx]
        if (!valid(v)) continue
        const x = sx * 16 + lx, z = sz * 16 + lz, y = sy * 16 + v - offset
        // この受信の照合で直上の空気まで確かめた列だけ再探索を省く。
        const top = (matches[lz * 16 + lx] & (1 << best)) ? y : surface(x, y, z)
        const cell = top === null ? null : scanColumn(x, top, z)
        if (cell && store.set(realm, dimension, x, z, cell)) changed++
      }
    }
    return changed
  }

  // 高さマップの示す段から、空気に出るまで上へたどる（水面・葉の上など）。空気を確かめられなければ null。
  function surface (x, y, z) {
    if (solid(x, y, z) !== true) return null
    for (let n = 0; n < SCAN_LIMIT; n++, y++) {
      const above = solid(x, y + 1, z)
      if (above === null) return null
      if (above === false) return y
    }
    return null
  }

  // 記録済みの列で地表より上・地表そのものが変わったら引き直す。
  function recordBlock ({ position, realm, dimension }) {
    const old = store.get(realm, dimension, position.x, position.z)
    if (!old || position.y < old.height) return 0
    const above = solid(position.x, position.y + 1, position.z)
    if (above !== false) return 0
    const cell = scanColumn(position.x, position.y, position.z)
    return cell && store.set(realm, dimension, position.x, position.z, cell) ? 1 : 0
  }

  function drain () {
    scheduled = false
    if (stopped) return
    for (let n = 0; n < BATCH && queue.length; n++) {
      const event = queue.shift()
      // The queued height/position belongs to the world that emitted it. An
      // empty terrain witness tracks its lifecycle epoch without depending on
      // unrelated block revisions (including a dimension round trip).
      if (String(realmId()) !== event.realm || world.dimension() !== event.dimension || event.witness?.current() === false) continue
      try { event.kind === 'subchunk' ? recordSection(event) : recordBlock(event) } catch (error) { log('[地図] 記録できませんでした。', { level: 'WARN', category: 'system', error }) }
    }
    if (queue.length) { scheduled = true; schedule(drain) }
  }

  function onTerrain (event) {
    const realm = realmId()
    if (stopped || realm == null) return
    if (event.kind === 'subchunk' && event.heightmapType !== 'has_data') return
    if (queue.length > 4096) queue.shift()
    queue.push({ ...event, realm: String(realm), dimension: world.dimension(), witness: world.observeTerrain?.() })
    if (!scheduled) { scheduled = true; schedule(drain) }
  }

  const unsubscribe = world.onTerrain(onTerrain)
  let saving = null
  let closing = null
  function save (final) {
    const failed = error => log(final ? '[地図] 終了時に保存できませんでした。' : '[地図] 保存できませんでした。', { level: 'WARN', category: 'system', error })
    try {
      if (!store.flushAsync) { store.flush(); return }
      return store.flushAsync().catch(failed)
    } catch (error) { failed(error) }
  }
  function periodic () {
    if (stopped || saving) return
    saving = save(false)?.finally(() => { saving = null })
  }
  const flushTimer = flushMs > 0 ? timers.setInterval(periodic, flushMs) : null
  flushTimer?.unref?.()

  function stop () {
    if (stopped) return closing
    stopped = true
    queue.length = 0
    unsubscribe()
    if (flushTimer) timers.clearInterval(flushTimer)
    // No more edits can arrive. Capture any changes made during a periodic save.
    closing = saving ? saving.then(() => save(true)) : Promise.resolve(save(true))
    return closing
  }
  return { flush: () => store.flush(), drain, stop, pending: () => queue.length }
}

module.exports = { createWorldMapRecorder }
