'use strict'

// Reload discovery may discard any number of candidates. Until activate(),
// none of them constructs actors, publishes callbacks or starts timers.
function prepareRuntime (construct) {
  let runtime = null
  let discarded = false
  return {
    activate () {
      if (discarded) throw new Error('Discarded Runtime cannot be activated')
      runtime ??= construct()
      return runtime
    },
    async dispose (reason) {
      discarded = true
      await runtime?.dispose(reason)
    }
  }
}

// The existing synchronous actor graph can throw before returning its public
// dispose method. Register cleanup as resources are acquired, so a failed
// activation cannot leave background work beside the recovered generation.
function constructRuntime (build, host) {
  const cleanup = []
  try { return build(host, { onFailure: fn => cleanup.push(fn) }) } catch (error) {
    for (const close of cleanup) {
      try { const pending = close(); pending?.catch?.(() => {}) } catch {}
    }
    throw error
  }
}

module.exports = { prepareRuntime, constructRuntime }
