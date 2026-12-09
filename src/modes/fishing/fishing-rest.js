'use strict'

// How long fishing is left alone after a session of misses, and what each cast looked like.
//
// Fishing is tried before hunting whenever the Bot has a rod or its materials (owner 2026-12-04). On the real Realm
// it confirmed no catch at all from 2026-12-08 19:53 to 2026-12-09 13:26 JST: 27 sessions of three misses (ten
// 「制限時間内に当たりを受信できません」, eight 「引き上げ後に持ち物の変化を確認できません」, nine 「水辺の立ち位置へ
// 移動できません」), two to four minutes each, and after a fixed three-minute rest the next meal began with fishing
// again. A session that ends without one catch now doubles the rest (3, 6, 12 ... minutes, at most MAX_REST_MS); a
// confirmed catch puts it back to the first. One line per missed cast says what the bobber did, so the cause of a
// miss can be read from the log.
const REST_MS = 3 * 60000
const MAX_REST_MS = 2 * 60 * 60000

// The rest after one more session without a catch.
function barrenRest (state) {
  state.barren = Math.min(12, (state.barren ?? 0) + 1)
  return Math.min(MAX_REST_MS, REST_MS * 2 ** (state.barren - 1))
}

const caught = state => { delete state.barren }

// What one cast received while it waited: the bobber's heights and the events the server sent for it.
function createCastRecord (now = Date.now) {
  const startedAt = now(), events = new Map()
  let low = Infinity, high = -Infinity, lastKey = null, last = null
  return {
    see (hook) {
      const y = hook?.position?.y
      if (Number.isFinite(y)) { low = Math.min(low, y); high = Math.max(high, y); last = { ...hook.position } }
      const ev = hook?.lastEvent, evKey = ev ? `${ev.event}|${ev.time ?? ''}` : null
      if (ev && evKey !== lastKey) { lastKey = evKey; events.set(String(ev.event), (events.get(String(ev.event)) ?? 0) + 1) }
    },
    // `getBlock` names the cell the bobber ended in and the one under it: a bobber lying on the shore has no bite.
    text ({ bite = null, vanished = false, getBlock = null, water = null, stand = null } = {}) {
      const waited = ((now() - startedAt) / 1000).toFixed(1)
      const heights = Number.isFinite(low) ? `${low.toFixed(2)}〜${high.toFixed(2)}` : '未受信'
      const said = events.size ? [...events].map(([name, count]) => `${name}×${count}`).join('・') : 'なし'
      const name = (x, y, z) => { try { return String(getBlock(x, y, z)?.name ?? '未受信').replace(/^minecraft:/, '') } catch { return '?' } }
      const cell = last && [Math.floor(last.x), Math.floor(last.y), Math.floor(last.z)]
      const where = cell && typeof getBlock === 'function'
        ? `・浮きの位置 (${last.x.toFixed(1)}, ${last.y.toFixed(2)}, ${last.z.toFixed(1)}) のマス ${name(...cell)}・その下 ${name(cell[0], cell[1] - 1, cell[2])}${water ? `・狙った水 (${water.x}, ${water.y}, ${water.z})` : ''}${stand && [stand.x, stand.y, stand.z].every(Number.isFinite) ? `・足元 (${stand.x.toFixed(1)}, ${stand.y.toFixed(1)}, ${stand.z.toFixed(1)})` : ''}`
        : ''
      return `当たり=${bite ?? 'なし'}・待ち ${waited} 秒・浮きの高さ ${heights}・受信した合図 ${said}${vanished ? '・浮きが消えました' : ''}${where}`
    }
  }
}

module.exports = { barrenRest, caught, createCastRecord, REST_MS, MAX_REST_MS }
