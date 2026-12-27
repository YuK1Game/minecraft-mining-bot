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
function drain (callbacks) {
  for (const close of callbacks.splice(0)) {
    try { const pending = close(); pending?.catch?.(() => {}) } catch {}
  }
}

// A passive module discovery never acquires jobs. An activated runtime
// releases its periodic jobs immediately even if the async drain fails.
function constructRuntime (build, host) {
  const failed = [], retired = []
  try {
    const runtime = build(host, { onFailure: fn => failed.push(fn), onDispose: fn => retired.push(fn) })
    if (retired.length) {
      const dispose = runtime.dispose
      runtime.dispose = function (...args) {
        drain(retired)
        return dispose.apply(this, args)
      }
    }
    failed.length = 0
    return runtime
  } catch (error) {
    drain(retired)
    drain(failed)
    throw error
  }
}

module.exports = { prepareRuntime, constructRuntime }
