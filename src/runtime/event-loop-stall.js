'use strict'

// Reports when the event loop was blocked long enough to delay the 50 ms
// combat/idle ticks. Measurement only: it never changes behavior. Each report
// names what the bot was doing so the next optimisation is chosen from real
// stalls instead of guesses.
function createEventLoopStallWatch ({ intervalMs = 100, thresholdMs = 200, minReportGapMs = 10000, now = () => performance.now(), wallNow = () => Date.now(), context = () => null, report = () => {}, setTimer = setInterval, clearTimer = clearInterval } = {}) {
  let last = now(), timer = null, lastReport = -Infinity
  const stats = { stalls: 0, worstMs: 0, suppressed: 0, lastAt: null }
  function check () {
    const t = now(), stall = t - last - intervalMs
    last = t
    if (stall < thresholdMs) return
    stats.stalls++; stats.worstMs = Math.max(stats.worstMs, Math.round(stall)); stats.lastAt = new Date(wallNow()).toISOString()
    if (t - lastReport < minReportGapMs) { stats.suppressed++; return }
    lastReport = t
    let doing = null
    try { doing = context() } catch {}
    const suppressed = stats.suppressed; stats.suppressed = 0
    try { report({ stallMs: Math.round(stall), doing, suppressed, stalls: stats.stalls, worstMs: stats.worstMs }) } catch {}
  }
  function start () { if (!timer) { last = now(); timer = setTimer(check, intervalMs); timer?.unref?.() } }
  function stop () { if (timer) { clearTimer(timer); timer = null } }
  // Forget the time until now (a pause the caller made on purpose).
  function reset () { last = now() }
  return { start, stop, check, reset, stats: () => ({ ...stats }) }
}
// What the bot was doing, for the report: the quarry state, a running long
// trip and the behaviour that owns the controls (combat, sleeping). Live
// 2026-11-14: every stall during a trip was logged as 作業=null.
function describeWork ({ quarry = null, travel = null, behavior = null, player = null } = {}) {
  const doing = {}
  if (quarry) { doing.quarry = quarry.state ?? null; doing.layer = quarry.currentY ?? null }
  if (travel?.busy === true) { doing.travel = travel.phase ?? null; doing.leg = travel.legs ?? null }
  if (typeof behavior === 'string' && behavior) doing.behavior = behavior
  if (typeof player === 'string' && player) doing.player = player
  return Object.keys(doing).length ? doing : null
}
// The watch as the runtime uses it: the report goes to the log, and stalls long
// enough to matter are followed by the profile's breakdown (stall-profile.js).
function createLoggedStallWatch ({ context, log, root = null, profile = null }) {
  profile ??= require('./stall-profile').createStallProfile({ log, root, settled: () => watch.reset() })
  const watch = createEventLoopStallWatch({
    context,
    report: r => {
      log(`処理の停止を検知: ${r.stallMs}ms 作業=${JSON.stringify(r.doing)}${r.suppressed ? ` 直前の未記録${r.suppressed}件` : ''} 最大=${r.worstMs}ms 累計${r.stalls}回`, { level: 'WARN', category: 'system' })
      // Which timed work ran during the stall (common/work-spans.js).
      const spans = require('../common/work-spans').describeRecent(r.stallMs + 250)
      log(`処理の停止の内訳（計測区間）: ${spans ?? '計測している処理は動いていませんでした'}`, { level: 'DEBUG', category: 'system' })
      void profile.explain(r.stallMs)
    }
  })
  return { ...watch, start: () => { watch.start(); void profile.start() }, stop: () => { watch.stop(); void profile.stop() } }
}
module.exports = { createEventLoopStallWatch, createLoggedStallWatch, describeWork }
