'use strict'

// A connection the server has stopped answering is left, and the keep-alive (scripts/keep-alive.js) joins again.
//
// The Bot sent its input twenty times a second while the server sent back only the world clock: no correction of its
// position, no block, entity, attribute or inventory update, for twenty minutes and more. Every walk waited for a
// verification that never came and the expedition stood still (live 2026-12-06 04:45:57-05:06 JST, right after a
// cobblestone placed at (15340,15,11489); the same shape at 2026-12-05 19:20, 21:07 and 02:59).
//
// The watch reads what only the server changes: block updates and chunks received, the entity table's version, the
// own position's receipt time and the inventory's revision. While the expedition is wanted and input is being sent,
// none of these changing for SILENT_MS ends the process with EXIT_CODE (not 0), so the keep-alive starts it again and
// the expedition resumes from its saved record. Once per COOLDOWN_MS at most, as the keep-alive counts its restarts.
const SILENT_MS = 5 * 60000, COOLDOWN_MS = 30 * 60000, CHECK_MS = 5000, EXIT_CODE = 75

function createServerSilenceWatch ({ fingerprint, sending, wanted, leave, log = () => {}, now = Date.now, shared = {} } = {}) {
  if ([fingerprint, sending, wanted, leave].some(fn => typeof fn !== 'function')) throw new Error('The silence watch needs its server fingerprint, input, wanted and leave ports')
  let last = null, since = now(), checkedAt = -Infinity, left = false
  function tick () {
    const at = now()
    if (left || at - checkedAt < CHECK_MS) return null
    checkedAt = at
    let print = null
    try { print = fingerprint() } catch { print = null }
    if (print == null || print !== last || !wanted() || !sending()) { last = print; since = at; return null }
    if (at - since < SILENT_MS) return null
    if (at - (shared.serverSilenceLeftAt ?? -Infinity) < COOLDOWN_MS) return null
    left = true
    shared.serverSilenceLeftAt = at
    log(`接続: サーバーから位置・ブロック・持ち物などの更新が ${Math.round((at - since) / 60000)} 分届いていないため、接続し直します`)
    try { leave(EXIT_CODE) } catch { left = false }
    return 'left'
  }
  return { tick }
}

// The watch on the Host's received state (runtime.js `maintainIdle`).
function watchHost ({ host, raw, input }) {
  let sentBefore = null
  return createServerSilenceWatch({
    fingerprint: () => { const w = host.world.stats(), r = raw(); return [w.blockUpdates, w.levelChunks, w.subchunks, host.entities.version?.(), r.positionUpdatedAt, r.health].join('|') },
    sending: () => { const sent = input()?.stats().sent; const moving = Number.isFinite(sent) && sentBefore != null && sent > sentBefore; sentBefore = sent; return moving },
    wanted: () => host.shared.autoWanted === true,
    leave: code => { Promise.resolve(host.shared.flushDragonCheckpoints?.()).catch(() => {}).finally(() => setTimeout(() => process.exit(code), 500)) },
    log: line => host.log(line, { level: 'WARN', category: 'connection' }), shared: host.shared
  })
}

module.exports = { createServerSilenceWatch, watchHost, SILENT_MS, COOLDOWN_MS, EXIT_CODE }
