'use strict'

// A preview is still only a prediction. Reuse its computation for the immediate
// start, while requiring the exact origin, life, policy and observed terrain.
// Callers retain their live actor/input guards and server receipt checks.
function createPreparedRouteCache ({ world, clock = () => performance.now(), maxAgeMs = 500 } = {}) {
  let stored = null
  // The parts of the key that differ between two keys, so that a refused start names its cause (live 2027-01-02
  // 15:00:20-15:00:40 JST: ten escapes from one skeleton cut off within a second by 「NAVIGATION_CONTEXT_CHANGED」,
  // with nothing in the log of what had changed; dead at 15:00:57).
  const PARTS = ['profile', 'realm', 'connection', 'startedAt', 'self', 'dimension', 'life', 'health', 'positionUpdatedAt', 'positionSource', 'initial', 'target', 'settings', 'sprint', 'automatic', 'allowWater', 'emergency', 'allowLowHealth']
  function differs (a, b) {
    try {
      const one = JSON.parse(a), two = JSON.parse(b)
      return PARTS.flatMap((part, i) => {
        if (JSON.stringify(one[i]) === JSON.stringify(two[i])) return []
        const inner = ['initial', 'settings'].includes(part) && one[i] && two[i] ? Object.keys({ ...one[i], ...two[i] }).filter(k => JSON.stringify(one[i][k]) !== JSON.stringify(two[i][k])) : []
        return [inner.length ? `${part}.${inner.join('+')}` : part]
      }).join(',').slice(0, 120) || 'none'
    } catch { return 'unknown' }
  }
  function why (context) {
    if (!stored) return 'not_stored'
    const id = key(context)
    if (stored.key !== id) return differs(stored.key, id)
    return clock() - stored.at > maxAgeMs ? 'age' : stored.witness.reuse() ? 'none' : 'terrain'
  }
  function key ({ state, initial, settings, target, sprint, automatic, allowWater, emergency, allowLowHealth }) {
    try {
      return JSON.stringify([state.profile, state.realm?.id, state.connectionId, state.startedAt, String(state.runtimeEntityId), state.dimension, state.lifecycle?.deathId, state.health, state.positionUpdatedAt, state.positionSource, initial, target, settings, sprint, automatic, allowWater, emergency, allowLowHealth])
    } catch { return null }
  }
  function observe () {
    const observer = world?.observeTerrain?.(), revision = world?.revision?.(), reader = world?.getBlock
    return {
      run: fn => observer ? observer.run(fn) : fn(),
      current: () => world?.getBlock === reader && (observer ? observer.current() : Number.isSafeInteger(revision) && revision === world?.revision?.()),
      reuse: () => world?.getBlock === reader && (observer?.reuse ? observer.reuse() : observer ? false : Number.isSafeInteger(revision) && revision === world?.revision?.())
    }
  }
  function get (context) {
    const id = key(context), age = stored ? clock() - stored.at : NaN
    if (!id || !stored || stored.key !== id || age < 0 || age > maxAgeMs || !stored.witness.reuse()) return null
    return structuredClone(stored.route)
  }
  function set (context, route, witness) {
    const id = key(context)
    stored = id && route.ready && witness.current() ? { key: id, at: clock(), route: structuredClone(route), witness } : null
  }
  return { key, differs, why, observe, get, set, clear: () => { stored = null } }
}

module.exports = { createPreparedRouteCache }
