'use strict'

// How long the expedition spent on each thing it set out to get, said once every WINDOW_MS.
//
// A stall is seen by the progress watch; time lost to a thing that does arrive in the end is not. On 2026-12-09 the
// Bot prepared the nether kit for seven hours without one stall longer than its limits: 250 minutes for a pair of
// gold boots, 75 for iron armour it replaced early, 64 for food. That was found by reading a day of log lines. The
// clock adds up the time under each outermost `judge.need` (decision-journal.js) and writes one line:
// 「この 30 分の調達: golden_boots 18 分・food 7 分」. A thing that leads the line for hours is the one to make cheaper.
//
// A thing whose count does not rise is named on its own: the gold boots were asked for from 05:22 to 13:27 JST that
// day with no raw gold gained, every step of it moving, and nobody saw it for eight hours. After STUCK_MS of steps
// under one thing with its count where it was, and after each further STUCK_MS:
// 「調達が進んでいません: golden_boots に合計 60 分使い、手元の数は 0 のままです」.
const WINDOW_MS = 30 * 60000
const SHOW_MS = 60000
const STUCK_MS = 60 * 60000
// A thing not asked for this long starts from nothing when it is asked for again.
const STALE_MS = 6 * 60 * 60000
const STEP_CAP_MS = 10 * 60000

function createNeedClock ({ shared, now = Date.now, say = () => {}, windowMs = WINDOW_MS }) {
  const book = shared.needClock ??= { since: now(), spent: {} }
  function report () {
    const rows = Object.entries(book.spent).filter(([, ms]) => ms >= SHOW_MS).sort((a, b) => b[1] - a[1]).slice(0, 6)
    const minutes = Math.round((now() - book.since) / 60000)
    book.since = now()
    book.spent = {}
    if (rows.length) say(`この ${minutes} 分の調達: ` + rows.map(([name, ms]) => `${name} ${Math.round(ms / 60000)} 分`).join('・'))
    return rows
  }
  // Time under `name` since its count last rose.
  function stuck (name, ms, have) {
    const long = book.long ??= {}, at = now(), count = Number.isFinite(have) ? have : null
    let row = long[name]
    if (!row || at - row.at > STALE_MS || count != null && row.have != null && count > row.have) row = long[name] = { ms: 0, said: 0, have: count, at }
    if (count != null) row.have = count
    row.ms += ms
    row.at = at
    if (row.ms - row.said < STUCK_MS) return
    row.said = row.ms
    say(`調達が進んでいません: ${name} に合計 ${Math.round(row.ms / 60000)} 分使い、手元の数は ${row.have ?? '?'} のままです`, { warn: true })
    for (const key of Object.keys(long)) if (at - long[key].at > STALE_MS) delete long[key]
  }
  function add (name, ms, have = null) {
    if (!(ms > 0)) return
    // One step is seconds; a figure of hours is a clock that jumped.
    book.spent[name] = (book.spent[name] ?? 0) + Math.min(ms, STEP_CAP_MS)
    stuck(name, Math.min(ms, STEP_CAP_MS), have)
    if (now() - book.since >= windowMs) report()
  }
  return { add, report }
}

module.exports = { createNeedClock, WINDOW_MS, STUCK_MS }
