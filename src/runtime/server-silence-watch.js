'use strict'

const fs = require('node:fs')
const path = require('node:path')
const defaultFile = () => path.resolve(__dirname, '..', '..', '.local', 'server-silence.json')

// A connection the server has stopped answering is left, and the keep-alive (scripts/keep-alive.js) joins again.
//
// The Bot sent its input twenty times a second while the server sent back only the world clock: no correction of its
// position, no block, entity, attribute or inventory update, for twenty minutes and more. Every walk waited for a
// verification that never came and the expedition stood still (live 2026-12-06 04:45:57-05:06 JST, right after a
// cobblestone placed at (15340,15,11489); the same shape at 2026-12-05 19:20, 21:07 and 02:59).
//
// The watch reads what only the server changes: block updates and chunks received, the own position's receipt time,
// the last correction and the attributes' receipt times. While the expedition is wanted and input is being sent,
// none of these changing for SILENT_MS ends the process with EXIT_CODE (not 0), so the keep-alive starts it again and
// the expedition resumes from its saved record. Once per COOLDOWN_MS at most, as the keep-alive counts its restarts.
//
// …and only while the Bot's own position is apart from the last one the server sent (APART_M): a Bot standing still
// gets nothing back either, and the first watch left a connection that answered, then again on the next join (live
// 2026-12-06 05:46 and 05:52 JST, keep-alive restarts 5 → 7 of its 5 in ten minutes). The last leave is kept in a file
// so that a join does not leave again within COOLDOWN_MS.
//
// …or while the expedition's goal has stood STALLED_MS (dragon-progress.js `shared.dragonStall`): the Bot at the same
// place as the server's position waited for the server to confirm it before a climb, and nothing came for 40 minutes
// (live 2026-12-06 06:31-07:37 JST, (15334,15,11505), 「ASCENT_POSITION_UNCONFIRMED」 on every try; a join had sent the
// position at once at 06:31). The cooldown keeps it to one join per half hour.
const SILENT_MS = 5 * 60000, COOLDOWN_MS = 30 * 60000, CHECK_MS = 5000, EXIT_CODE = 75, APART_M = 1.5, STALLED_MS = 10 * 60000

// …or, whatever else is received, while the goal has stood STUCK_MS and the server's own position of the Bot has not
// changed for as long (`stuck`): after a portal every meal's swap and the armour resync went unanswered, while other
// packets kept arriving, and the Bot stood at the gate for over half an hour (live 2026-12-08 11:40-12:15 JST).
const STUCK_MS = 20 * 60000

// …but never while the Bot waits under the lid of a recorded pit (`resting`: a night, a wait for health; travel/night-
// stop.js `inPit`): nothing is to come from the server there, and its last position is the one above the pit, 2-3 m off.
// The leave lost the pit's record with the process, and the Bot was walked out into the night (live 2026-12-24
// 17:31:17-17:36:51 JST in the long trip's night pit; at 17:41:11 it died to arrows outside). Nor while it waits in its
// mine for the morning (modes/mining/mine-night.js `holding`): `resting` names the wait, for the line that says so.
function createServerSilenceWatch ({ fingerprint, sending, wanted, leave, apart = () => true, stuck = () => false, resting = () => false, log = () => {}, now = Date.now, shared = {} } = {}) {
  if ([fingerprint, sending, wanted, leave].some(fn => typeof fn !== 'function')) throw new Error('The silence watch needs its server fingerprint, input, wanted and leave ports')
  let last = null, since = now(), checkedAt = -Infinity, left = false, quietSince = now(), saidAt = -Infinity
  function tick () {
    const at = now()
    if (left || at - checkedAt < CHECK_MS) return null
    checkedAt = at
    let print = null
    try { print = fingerprint() } catch { print = null }
    if (print == null || print !== last) quietSince = at
    // Which gate held the leave is said once per SILENT_MS while the server has been quiet that long: the Bot stood at
    // the gate for 20 minutes with nothing said (live 2026-12-08 11:40-12:02 JST, (15462, 72, 11654), every meal's swap
    // unanswered).
    let rest = false
    try { rest = resting() } catch { rest = false }
    const pit = rest === true || typeof rest === 'string' && rest.length > 0
    const gates = print == null ? ['print'] : [!wanted() && 'wanted', !sending() && 'sending', !apart() && 'apart', pit && (typeof rest === 'string' ? rest : 'pit')].filter(Boolean)
    if (gates.length && at - quietSince >= SILENT_MS && at - saidAt >= SILENT_MS) { saidAt = at; log(`接続: サーバーからの更新が ${Math.round((at - quietSince) / 60000)} 分ありませんが、再接続の条件を満たしていません（${gates.join('・')}）`) }
    if (wanted() && !pit && at - (shared.serverSilenceLeftAt ?? -Infinity) >= COOLDOWN_MS) {
      let still = false
      try { still = stuck() === true } catch { still = false }
      if (still) {
        left = true
        shared.serverSilenceLeftAt = at
        log(`接続: 目的が ${Math.round(STUCK_MS / 60000)} 分進まず、サーバー上の位置も変わらないため、接続し直します`)
        try { leave(EXIT_CODE) } catch { left = false }
        return 'left'
      }
    }
    if (print == null || print !== last || gates.length) { last = print; since = at; return null }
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
function watchHost ({ host, raw, input, now = Date.now, exit = code => process.exit(code), file = defaultFile() }) {
  let sentBefore = null
  const shared = host.shared
  if (file && !Number.isFinite(shared.serverSilenceLeftAt)) { try { shared.serverSilenceLeftAt = Number(JSON.parse(fs.readFileSync(file, 'utf8')).leftAt) } catch { /* none yet */ } }
  return createServerSilenceWatch({
    resting: () => {
      const lid = shared.travelNight?.cover, eye = host.getState?.()?.position
      if (!!lid && !!eye && require('../travel/night-stop').inPit(lid, { x: eye.x, y: eye.y - 1.62, z: eye.z })) return 'pit'
      return require('../modes/mining/mine-night').holding(shared, raw()?.dimension) ? 'mine-night' : false
    },
    stuck: () => {
      const stall = host.shared.dragonStall, at = raw()?.positionUpdatedAt, stamp = typeof at === 'number' ? at : Date.parse(at ?? '')
      return Number.isFinite(stall?.since) && now() - stall.since >= STUCK_MS && Number.isFinite(stamp) && now() - stamp >= STUCK_MS
    },
    apart: () => {
      const stall = host.shared.dragonStall
      if (Number.isFinite(stall?.since) && now() - stall.since >= STALLED_MS) return true
      const own = host.getState?.()?.position, server = raw()?.position
      return !!own && !!server && Math.hypot(own.x - server.x, own.y - server.y, own.z - server.z) >= APART_M
    },
    // Only what a packet of the server sets: the entity table's version also moves with the world clock's packet, and
    // so it kept the first watch from ever firing (live 2026-12-06 05:19-05:35 JST).
    fingerprint: () => {
      const w = host.world.stats(), r = raw(), vitals = host.shared.vitals ?? {}
      const seen = Object.keys(vitals).sort().map(key => vitals[key]?.observedAt ?? '').join(',')
      return [w.blockUpdates, w.levelChunks, w.subchunks, r.positionUpdatedAt, r.health, host.shared.lastServerCorrection?.receivedAt ?? '', seen].join('|')
    },
    sending: () => { const sent = input()?.stats().sent; const moving = Number.isFinite(sent) && sentBefore != null && sent > sentBefore; sentBefore = sent; return moving },
    wanted: () => host.shared.autoWanted === true || host.shared.userBehaviorsEnabled === true || host.shared.playerWanted === true,
    leave: code => {
      if (file) { try { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify({ leftAt: shared.serverSilenceLeftAt })) } catch { /* the cooldown of this process still holds */ } }
      Promise.resolve(host.shared.flushDragonCheckpoints?.()).catch(() => {}).finally(() => setTimeout(() => exit(code), 500))
    },
    now,
    log: line => host.log(line, { level: 'WARN', category: 'connection' }), shared: host.shared
  })
}

module.exports = { createServerSilenceWatch, watchHost, SILENT_MS, COOLDOWN_MS, EXIT_CODE, APART_M, STALLED_MS, STUCK_MS }
