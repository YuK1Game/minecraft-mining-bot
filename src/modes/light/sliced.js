'use strict'

// Runs a generator a few milliseconds at a time, so a long computation does not hold the 50 ms combat tick.
// Returns the generator's value, or null when `cancelled()` became true.
async function runSliced (run, { sliceMs = 4, cancelled = () => false, pause = () => new Promise(resolve => setImmediate(resolve)), clock = () => performance.now() } = {}) {
  let since = clock()
  for (;;) {
    const step = run.next()
    if (step.done) return step.value
    if (clock() - since >= sliceMs) {
      await pause()
      if (cancelled()) return null
      since = clock()
    }
  }
}

module.exports = { runSliced }
