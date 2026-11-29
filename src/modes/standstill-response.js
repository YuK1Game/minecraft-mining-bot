'use strict'

// What follows from a standstill, in one place.
//
// standstill-watch.js says how long the Bot has stood on one spot and what it was doing. Until 2026-11-29 that was
// a log line and nothing else: the only answer to a goal that stood was the goal watcher's (dragon-progress.js),
// five minutes to a warning and ten to a new decision, and every step that could wait had to end its own wait.
// bot.log of 2026-11-29 (05:16-22:38 JST) holds 600 standstill lines over some forty answers of thirty steps:
// 「掘り始めた区間の床・照明・封鎖を確認してから次へ進みます」 (600 s), 「17×17の拠点と外周を置ける…地盤を確認します」
// (540 s), 「はしごと乗降する足場の状態を再確認しています」 (240 s, four times in a row), 「No safe route found」 …
// Each was mended where it stood, and the next one stood somewhere else.
//
// So the standstill itself is answered here, whatever step it is in. While the Bot stands with no operation in
// hand (「操作=なし」: no fight, meal, dig, walk, trip, craft, chest or furnace), the answers come in this order,
// each once per standstill:
//   LOOK   (30 s)  the wait the step was left in is dropped and the step is asked again now (dragon-retry.js);
//   DECIDE (60 s)  what the step remembers is dropped as at the goal's own decision (dragon-progress.js `decideNow`),
//                  and the place, the bag and the terrain are saved (incident-snapshot.js, code STANDSTILL), so that
//                  every kind of standstill leaves something to replay (`npm run incident:fixture`);
//   ASIDE  (120 s, then every 120 s) the Bot is asked to stand somewhere else (standstill-aside.js): another place
//                  gives another footing, another line of sight and other received terrain, which is what most of
//                  the answers above were waiting for.
// A standstill with an operation in hand (smelting, eating) is counted and left alone. So is one in which the bag
// changed since the watcher last spoke (`activity`): placing a wall from one spot uses blocks up and is work, though
// no operation above names it.
//
// Every standstill is also added to a table by its answer (standstill-stats below, `.local/standstill/summary.json`,
// shown by `npm run diagnose`): how often, how long in all, the longest, where last. What to mend next is read
// from that table and not from the log.
const STEPS = Object.freeze({ look: 30, decide: 60, aside: 120 })
const IDLE = 'なし'

function createStandstillResponse ({ look = () => false, decide = () => false, aside = () => false, capture = () => {}, stats = null, log = () => {}, steps = STEPS } = {}) {
  let episode = null
  // report: what standstill-watch.js `tick` returned (null between its milestones). since: the watch's own start of
  // this standstill, which names it. deliberate: the step waits on purpose where it stands (the night's cover).
  function note (report, since, { deliberate = false, activity = null } = {}) {
    if (!report) return null
    if (!episode || episode.since !== since) episode = { since, sec: 0, look: false, decide: false, asides: 0, activity }
    const worked = activity !== episode.activity
    episode.activity = activity
    const sec = Number(report.elapsedSec) || 0
    try { stats?.add(report, { seconds: Math.max(0, sec - episode.sec), first: episode.sec === 0 }) } catch { /* The table is a record only. */ }
    episode.sec = sec
    if (report.ops !== IDLE || deliberate || worked) return { idle: false, did: [] }
    const did = []
    const act = (name, fn) => { try { if (fn() !== false) did.push(name) } catch (error) { log(`立ち止まり対応: ${name} に失敗しました（${String(error?.message ?? error).slice(0, 80)}）`) } }
    if (sec >= steps.look && !episode.look) { episode.look = true; act('look', () => look(report)) }
    if (sec >= steps.decide && !episode.decide) {
      episode.decide = true
      act('capture', () => capture(report))
      act('decide', () => decide(report))
    }
    const due = sec >= steps.aside ? Math.floor((sec - steps.aside) / steps.aside) + 1 : 0
    if (episode.asides < due) { episode.asides = due; act('aside', () => aside(report, due)) }
    if (did.length) log(`立ち止まり対応: ${sec}秒 ${did.join('・')}（${String(report.reason ?? '').slice(0, 60)}）`)
    return { idle: true, did }
  }
  return { note }
}

// The table of standstills by answer. Numbers in an answer (「planks 4/7」, 「行先Y15.5」) are not part of its name.
const nameOf = report => String(report?.reason ?? 'なし').replace(/-?\d+(?:\.\d+)?/g, '#').slice(0, 80)
const KEEP = 120

function createStandstillStats ({ load = () => null, save = () => {}, now = Date.now } = {}) {
  let table = null
  const rows = () => {
    if (table) return table
    let saved = null
    try { saved = load() } catch { saved = null }
    table = saved && typeof saved.rows === 'object' && saved.rows ? { ...saved.rows } : {}
    return table
  }
  function add (report, { seconds = 0, first = false } = {}) {
    const all = rows(), key = nameOf(report), at = now()
    const row = all[key] ??= { episodes: 0, seconds: 0, longest: 0, idle: 0, ops: null, cause: null, lastAt: null, last: null }
    if (first) row.episodes++
    row.seconds += seconds
    row.longest = Math.max(row.longest, Number(report.elapsedSec) || 0)
    if (report.ops === IDLE) row.idle += seconds
    row.ops = report.ops ?? null
    row.cause = String(report.cause ?? '').slice(0, 80)
    row.lastAt = at
    const p = report.position
    row.last = p && [p.x, p.y, p.z].every(Number.isFinite) ? [Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)] : null
    const keys = Object.keys(all)
    // The oldest answers leave when the table is full.
    if (keys.length > KEEP) for (const old of keys.sort((a, b) => (all[a].lastAt ?? 0) - (all[b].lastAt ?? 0)).slice(0, keys.length - KEEP)) delete all[old]
    try { save({ version: 1, savedAt: at, rows: all }) } catch { /* The next standstill writes again. */ }
    return row
  }
  // The answers the Bot stood longest in, first.
  const top = (n = 10) => Object.entries(rows()).map(([reason, row]) => ({ reason, ...row })).sort((a, b) => b.seconds - a.seconds).slice(0, n)
  return { add, top }
}

module.exports = { createStandstillResponse, createStandstillStats, nameOf, STEPS }
