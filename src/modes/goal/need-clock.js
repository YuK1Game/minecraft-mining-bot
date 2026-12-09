'use strict'

// How long the expedition spent on each thing it set out to get, said once every WINDOW_MS.
//
// A stall is seen by the progress watch; time lost to a thing that does arrive in the end is not. On 2026-12-09 the
// Bot prepared the nether kit for seven hours without one stall longer than its limits: 250 minutes for a pair of
// gold boots, 75 for iron armour it replaced early, 64 for food. That was found by reading a day of log lines. The
// clock adds up the time under each outermost `judge.need` (decision-journal.js) and writes one line:
// 「この 30 分の調達: golden_boots 18 分・food 7 分」. A thing that leads the line for hours is the one to make cheaper.
const WINDOW_MS = 30 * 60000
const SHOW_MS = 60000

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
  function add (name, ms) {
    if (!(ms > 0)) return
    // One step is seconds; a figure of hours is a clock that jumped.
    book.spent[name] = (book.spent[name] ?? 0) + Math.min(ms, 10 * 60000)
    if (now() - book.since >= windowMs) report()
  }
  return { add, report }
}

module.exports = { createNeedClock, WINDOW_MS }
