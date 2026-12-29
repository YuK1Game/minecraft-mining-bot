'use strict'

// The supervisor permits five restarts per ten minutes. Space retries
// during a pre-join network outage without raising the crash budget.
const DELAY_MS = 125000
const TRANSIENT = new Set(['EAI_AGAIN', 'ENOTFOUND', 'ENETDOWN', 'ENETUNREACH', 'EHOSTUNREACH',
  'ETIMEDOUT', 'ECONNRESET', 'UND_ERR_CONNECT_TIMEOUT'])

function transient (error) {
  let e = error
  for (let i = 0; e && i < 6; i++, e = e.cause) {
    if (e.name === 'AbortError' || e.code === 'CANCELLED' || e.status || e.statusCode) return false
    if (TRANSIENT.has(e.code) || e.message === 'Connect timed out') return true
  }
  return false
}

function createJoinBackoff ({ enabled, joined, disconnect, retry, setTimer = setTimeout, clearTimer = clearTimeout }) {
  let timer = null
  function defer (error) {
    if (!enabled || joined() || !transient(error)) return false
    if (timer === null) {
      // close may fire synchronously; reserve the retry first.
      timer = setTimer(() => { timer = null; retry() }, DELAY_MS)
      disconnect(DELAY_MS)
    }
    return true
  }
  function cancel () {
    if (timer !== null) clearTimer(timer)
    timer = null
  }
  return { defer, pending: () => timer !== null, cancel }
}

module.exports = { createJoinBackoff, DELAY_MS }
