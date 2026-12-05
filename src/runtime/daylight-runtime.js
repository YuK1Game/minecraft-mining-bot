'use strict'

// Moved out of runtime.js unchanged by scripts/extract-runtime-block.js.
// `rt` exposes the bindings of that closure this code uses; each read or write
// of rt.<name> reads or writes the closure's own variable at that moment.
// Modules are loaded through rt.require, the require of runtime.js.

function createDaylightRuntime (rt) {
  // The owner keeps this sandbox Realm at permanent day. Every 30s, if the
  // received overworld clock moves or shows night, reapply the owner's noon
  // setting (at most once per five minutes). Sending is not a receipt.
  const daylightTimer = setInterval(() => {
    if (rt.disposed || rt.disposing) { clearInterval(daylightTimer); return }
    try {
      const clock = Object.values(rt.host.shared.worldClocks ?? {}).find(c => /overworld/.test(c?.name ?? ''))
      if (!clock || !Number.isFinite(Number(clock.time)) || rt.raw().phase !== 'spawned') return
      const t = Number(clock.time); const day = ((t % 24000) + 24000) % 24000
      const w = rt.host.shared.daylightWatch ?? (rt.host.shared.daylightWatch = { lastTime: null, lastFixAt: 0, fixes: 0 })
      const moving = w.lastTime !== null && Math.abs(t - w.lastTime) > 40
      const night = day >= 12500 && day <= 23500
      w.lastTime = t
      if (!moving && !night) return
      rt.host.log(`昼固定の監視: 時刻の変化を検知しました time=${t} dayTime=${day} cycleRunning=${moving} night=${night}`)
      if (Date.now() - w.lastFixAt < 300000) return
      w.lastFixAt = Date.now(); w.fixes++
      for (const command of ['/gamerule dodaylightcycle false', '/time set noon']) rt.host.client.queue('command_request', { command, origin: { type: 'player', uuid: rt.require('node:crypto').randomUUID(), request_id: '', player_entity_id: 0n }, internal: false, version: 'latest' })
      rt.host.log(`昼固定の監視: 昼固定を再設定しました（${w.fixes}回目）`)
    } catch { /* The next check retries. */ }
  }, 30000)
  daylightTimer.unref?.()
  rt.initialization.onFailure(() => clearInterval(daylightTimer))
  return {
  }
}

module.exports = { createDaylightRuntime }
