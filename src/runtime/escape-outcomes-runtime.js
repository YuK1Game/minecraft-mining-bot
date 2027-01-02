'use strict'

// Moved out of runtime.js by scripts/extract-runtime-block.js.
// `rt` exposes the bindings of that closure this code uses; each read or write
// of rt.<name> reads or writes the closure's own variable at that moment.
// Modules are loaded through rt.require, the require of runtime.js.

function createEscapeOutcomesRuntime (rt) {
  const { isSafetyInterruption } = rt.require('./runtime/safety-ownership')
  const ESCAPE_PAUSE_MS = 20000
  const escapeScope = () => {
    const state = rt.raw()
    return JSON.stringify([state.profile ?? null, state.realm?.id == null ? null : String(state.realm.id), state.dimension ?? null, state.connectionId ?? null, state.startedAt ?? null, state.runtimeEntityId == null ? null : String(state.runtimeEntityId), rt.host.shared.deathRespawn?.deathId ?? state.lifecycle?.deathId ?? null])
  }
  function currentHistory () {
    const scope = escapeScope(), previous = rt.host.shared.escapeStuck
    // Changing world, connection or life expires evidence; it is not a
    // successful escape. A same-life combat handoff keeps the existing streak.
    if (!previous || previous.scope !== scope) rt.host.shared.escapeStuck = { scope, fails: 0, until: 0, health: null }
    return rt.host.shared.escapeStuck
  }
  function escapePaused () {
    const stuck = currentHistory()
    if (Date.now() >= stuck.until) return false
    const s = rt.raw()
    if (!(s.health >= stuck.health) || rt.nearestHostileDistance() <= 4) { stuck.until = 0; stuck.fails = 0; return false }
    return true
  }
  function noteEscapeOutcome (failedNoRoute, startedScope) {
    const stuck = currentHistory()
    if (stuck.scope !== startedScope) return
    const hp = rt.raw().health
    if (!failedNoRoute) { stuck.fails = 0; return }
    if (stuck.fails === 0) stuck.health = hp
    stuck.fails++
    if (stuck.fails >= 3 && hp >= stuck.health) { stuck.until = Date.now() + ESCAPE_PAUSE_MS; stuck.fails = 0; rt.host.log(`待機保護の退避を一時停止: 経路なしが3回続き被弾なし（${ESCAPE_PAUSE_MS / 1000}秒）`) }
  }
  function logEscapePhase (context, task) {
    const started = Date.now(), nearest = rt.nearestHostileText(), startedScope = escapeScope()
    rt.host.log(`待機保護の退避開始: op=${context?.operationId ?? '?'} ${nearest}`)
    return Promise.resolve(task).then(result => {
      const detail = result?.preparedRefusals ? ' refused=' + result.preparedRefusals + ' serverConfirmed=' + result.serverConfirmed : ''
      const changed = result?.code === 'NAVIGATION_CONTEXT_CHANGED' ? /\[([^\]]{1,120})\]$/.exec(String(result.routeInterruption?.reason ?? ''))?.[1] : null
      rt.host.log(`待機保護の退避終了: ${Date.now() - started}ms supported=${result?.supported} escaped=${result?.escaped ?? result?.ok ?? '?'} code=${result?.code ?? result?.reason ?? 'none'}${detail}${changed ? ` changed=${changed}` : ''}`)
      try {
        // A plan discarded before dispatch is neither no-route evidence nor progress.
        const unstarted = ['NAVIGATION_CONTEXT_CHANGED', 'ESCAPE_START_REJECTED'].includes(result?.code) || result?.preparedRefusals > 0 && result.preparedRefusals === result.movementStarts
        if (!isSafetyInterruption(result) && !unstarted) {
          if (result?.escaped === true || result?.arrived === true && result?.partialEscape === true) noteEscapeOutcome(false, startedScope)
          else if (result?.supported === false && /no_known/.test(String(result?.code ?? result?.reason ?? '')) || result?.supported === true && result?.escaped === false) noteEscapeOutcome(true, startedScope)
        }
      } catch {}
      return result
    }, error => {
      const cancelled = isSafetyInterruption(error)
      rt.host.log(`待機保護の退避${cancelled ? '引継ぎ・中断' : '終了'}: ${Date.now() - started}ms ${cancelled ? 'code' : 'error'}=${error?.code ?? error?.message ?? error}`)
      // Interrupted or unclassified work says nothing about route progress.
      // Only an actual escape/progress result clears a no-route streak.
      try { currentHistory(); if (!cancelled && /deadline|stalled/.test(String(error?.message ?? ''))) noteEscapeOutcome(true, startedScope) } catch {}
      throw error
    })
  }
  // A trip held at its start by 「現在の敵を避けて歩ける状態になるまで待ちます」 with no harm done: after
  // TRAVEL_THREAT_WAIT_MS the same pause as three no-route escapes is taken, so steps that keep out of reach and do not
  // close in are allowed (chunk-travel-threats.js `escapePaused`). Drowned 11-32 m off in the water held a trip on the
  // shore for six minutes and none came (live 2026-12-07 13:51-13:58 JST, (15285, 64, 11317)).
  const TRAVEL_THREAT_WAIT_MS = 90000, TRAVEL_PAUSE_MS = 60000
  // What holds the trip, once a minute: 332 refused steps in eight minutes left neither the 90 s line nor the enemy in the
  // log (live 2027-01-01 06:52-07:00 JST, (0.5, 110, -4.1)). Only says; it decides nothing.
  function sayTravelThreatHold (shared, now, restart) {
    const old = shared.travelThreatHold, hold = old && now - old.at < 30000 ? old : { since: now, saidAt: now, refused: 0, restarts: 0, why: null }
    shared.travelThreatHold = hold
    hold.at = now; hold.refused++
    if (restart) { hold.restarts++; hold.why = restart }
    if (now - hold.saidAt < 60000) return
    hold.saidAt = now
    let nearest = '?'
    try { nearest = rt.nearestHostileText() || 'なし' } catch {}
    rt.host.log(`長距離移動: 敵のため${Math.round((now - hold.since) / 1000)}秒歩けていません（最寄りの敵 ${nearest}・拒否 ${hold.refused} 回・理由 ${shared.waterGuardDetail ?? '不明'}・待ち時間の数え直し ${hold.restarts} 回${hold.why ? `: ${hold.why}` : ''}）`)
  }
  function noteTravelThreatWait (waiting) {
    const shared = rt.host.shared
    if (!waiting) { delete shared.travelThreatWait; return false }
    const scope = escapeScope(), hp = rt.raw().health, now = Date.now()
    const wait = shared.travelThreatWait
    sayTravelThreatHold(shared, now, !wait ? '記録なし' : wait.scope !== scope ? '接続・命が変わった' : !(hp >= wait.health) ? `体力 ${wait.health}→${hp}` : null)
    if (!wait || wait.scope !== scope || !(hp >= wait.health)) {
      // Why a long wait started over is logged: the 90 s step never came on 2026-12-08 13:35-13:50 JST (no line at all).
      if (wait && now - wait.since >= 30000) rt.host.log(`長距離移動: 敵を避けて待つ時間を数え直します（${wait.scope !== scope ? '接続・命が変わった' : `体力 ${wait.health}→${hp}`}）`)
      shared.travelThreatWait = { scope, since: now, health: hp }; return false
    }
    if (now - wait.since < TRAVEL_THREAT_WAIT_MS) return false
    const nearest = rt.nearestHostileDistance()
    if (nearest <= 4) {
      if (!(now - (wait.saidAt ?? 0) < 60000)) { wait.saidAt = now; rt.host.log(`長距離移動: 敵を避けて待つ状態が${Math.round((now - wait.since) / 1000)}秒続いていますが、敵が ${nearest.toFixed(1)}m にいるため待ちます`) }
      return false
    }
    const stuck = currentHistory()
    stuck.until = now + TRAVEL_PAUSE_MS; stuck.health = hp; stuck.fails = 0
    shared.travelThreatWait = { scope, since: now, health: hp }
    rt.host.log(`長距離移動: 敵を避けて待つ状態が${Math.round(TRAVEL_THREAT_WAIT_MS / 1000)}秒続き被弾なしのため、敵へ近づかない一歩で進みます（${TRAVEL_PAUSE_MS / 1000}秒）`)
    return true
  }
  return {
    escapePaused,
    noteTravelThreatWait,
    logEscapePhase
  }
}

module.exports = { createEscapeOutcomesRuntime }
