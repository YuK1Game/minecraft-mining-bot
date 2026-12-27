'use strict'

const fs = require('node:fs')
const path = require('node:path')

// A deploy's restart, taken by the Bot itself at a safe place and moment.
//
// The deploys ended the Bot's process from outside, by the received clock alone (day, not asleep, no fight). An ended
// process sends nothing: the server keeps the player standing where it was until the new login replaces it. Live
// 2026-12-25 11:24:43 JST the Bot had just stepped out of its house's double door at dawn with zombies about; it stood
// there until the old login was dropped at 11:24:58, came back with health 10 and its inventory not yet received (the
// fight saw empty hands, EMPTY_HANDED_AVOID with two swords in the bag), and died at 11:26:06 at (242, 119, 121).
//
// Now the deploy leaves a request (`.local/restart-request.json`, any content; `{"reason": "..."}` is said in the log)
// and the Bot restarts when it is inside its house or one of its mines (or under the lid of its own night pit), no
// hostile mob is within HOSTILE_M (one shut in a closed pocket of air does not count), it is not in bed, and no work is
// in flight (the hot reload's own safe point: no craft, transfer, dig, fight or walk). The request is taken away first,
// then the host closes the connection (the server takes the player out at once) and exits for keep-alive to start the
// new code (host.js `restart`).
// Nothing is forced: while it is not safe the request waits, and the line says why every SAY_MS.
const CHECK_MS = 2000, SAY_MS = 10 * 60000, HOSTILE_M = 16
const PLACES = { house: '家', mine: '採掘場', pit: '夜の穴' }
const defaultFile = () => path.resolve(__dirname, '..', '..', '.local', 'restart-request.json')

// requested() → null or { reason }. place() → 'house' | 'mine' | 'pit' | null. hostiles() → the hostile mobs within
// HOSTILE_M, or null when the Bot's position is not known. busy() → true while work is in flight. take() → true once
// the request is removed. restart(reason) → false when the host cannot (an older host, or already stopping).
function createSafeRestart ({ requested, place, hostiles, busy, asleep = () => false, take, restart, able = () => true, log = () => {}, now = Date.now } = {}) {
  if ([requested, place, hostiles, busy, take, restart].some(fn => typeof fn !== 'function')) throw new Error('The safe restart needs its request, place, hostile, busy, take and restart ports')
  let checkedAt = -Infinity, seenAt = null, saidAt = -Infinity, unable = false, stuck = false, done = false
  const read = (fn, fallback) => { try { return fn() } catch { return fallback } }
  function tick () {
    const at = now()
    if (done || at - checkedAt < CHECK_MS) return null
    checkedAt = at
    const request = read(requested, null)
    if (!request) { seenAt = null; unable = false; stuck = false; return null }
    const reason = String(request.reason ?? '').replace(/[\p{C}§]/gu, ' ').trim().slice(0, 80)
    if (!read(able, false)) {
      if (!unable) { unable = true; log(`再起動の依頼がありますが、この接続は自分で入り直す仕組みの前に始まったため、依頼を残したまま待ちます${reason ? `（${reason}）` : ''}`) }
      return 'unable'
    }
    if (seenAt == null) { seenAt = at; saidAt = at; log(`再起動の依頼を受けました${reason ? `（${reason}）` : ''}。家か採掘場の中で、近くに敵がいないときに接続を切って入り直します`) }
    const where = read(place, null), near = read(hostiles, null), why = []
    if (!PLACES[where]) why.push('家・採掘場の外')
    if (near == null) why.push('自分の位置が不明')
    else if (near.length) why.push(`敵 ${near.length} 体が ${HOSTILE_M}m 以内`)
    if (read(asleep, true)) why.push('ベッドで就寝中')
    if (read(busy, true)) why.push('作業の途中')
    if (why.length) {
      if (at - saidAt >= SAY_MS) { saidAt = at; log(`再起動の依頼を待っています（${Math.round((at - seenAt) / 60000)} 分・${why.join('・')}）`) }
      return 'waiting'
    }
    // Taken away before the connection ends: a request left behind would restart the new process too. One that is gone
    // already was withdrawn; one that cannot be taken away is not acted on (said once).
    if (!read(take, false)) {
      if (!read(requested, null)) { seenAt = null; return null }
      if (!stuck) { stuck = true; log('再起動の依頼を取り除けないため、入り直しません（新しい接続でも同じ依頼で入り直してしまうため）') }
      return 'waiting'
    }
    done = true
    log(`再起動の依頼により、${PLACES[where]}の中で接続を切って入り直します${reason ? `（${reason}）` : ''}`)
    if (read(() => restart(`再起動の依頼${reason ? `: ${reason}` : ''}`), false) === false) { done = false; return 'waiting' }
    return 'restarted'
  }
  return { tick }
}

function requestAt (file) {
  let text
  try { text = fs.readFileSync(file, 'utf8') } catch { return null }
  try { const value = JSON.parse(text); return { reason: typeof value?.reason === 'string' ? value.reason : '' } } catch { return { reason: '' } }
}

function watchHost ({ host, raw = () => host.getState?.(), file = defaultFile(), now = Date.now, memory = null }) {
  const shared = host.shared
  let automatic = false
  const feet = () => { const eye = host.getState?.()?.position; return eye && [eye.x, eye.y, eye.z].every(Number.isFinite) ? { x: eye.x, y: eye.y - 1.62, z: eye.z } : null }
  return createSafeRestart({
    requested: () => {
      const explicit = requestAt(file)
      automatic = !explicit
      return explicit ?? memory?.request() ?? null
    },
    able: () => typeof host.restart === 'function' && typeof host.canReload === 'function',
    place: () => {
      const at = feet(), lid = shared.travelNight?.cover
      if (at && lid && require('../travel/night-stop').inPit(lid, at)) return 'pit'
      return typeof shared.restartShelter === 'function' ? shared.restartShelter() : null
    },
    // A monster shut in a closed pocket of air reaches nobody (modes/light/bed-pocket.js `sealedIn`). Zombies in the
    // pocket under the house's south edge, six below the bed, held every restart in the house (live 2026-12-25
    // 14:49-15:25 JST, 「再起動の依頼を待っています（… 敵 3 体が 16m 以内）」 at night in the house).
    hostiles: () => {
      const at = feet()
      if (!at) return null
      const near = host.entities.nearby(at, { radius: HOSTILE_M, kind: 'hostile' })
      const getBlock = typeof host.world?.getBlock === 'function' ? (x, y, z) => host.world.getBlock(x, y, z) : null
      if (!getBlock || !Array.isArray(near)) return near
      const { sealedIn } = require('../modes/light/bed-pocket')
      return near.filter(actor => !sealedIn(getBlock, actor?.position))
    },
    busy: () => {
      const state = raw()
      if (!state || state.phase !== 'spawned' || state.dead || state.spawnPending || !(state.health > 0)) return true
      return automatic ? host.canReload() !== true : host.canReload() === false
    },
    asleep: () => !!shared.dragonNight?.inBed,
    take: () => {
      if (automatic) return !!memory?.request() && !requestAt(file)
      try { fs.unlinkSync(file); return true } catch { return false }
    },
    restart: reason => host.restart(reason),
    log: line => host.log(line, { level: 'WARN', category: 'connection' }),
    now
  })
}

module.exports = { createSafeRestart, watchHost, requestAt, defaultFile, CHECK_MS, SAY_MS, HOSTILE_M }
