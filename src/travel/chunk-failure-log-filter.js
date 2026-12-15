'use strict'

const WINDOW_MS = 60_000
const MAX_LINES = 24
const SECONDARY = 'Waterlogged/secondary collision layers are unsupported'

function createChunkFailureLogFilter () {
  let window = null
  return function keep ({ state, phase, code, cause, line, at }) {
    const position = state?.rawServerPosition
    const stamp = state?.rawServerPositionUpdatedAt
    if (typeof state?.connectionId !== 'string' || !state.connectionId || state.realm?.id == null ||
        typeof state.dimension !== 'string' || !position || !['x', 'y', 'z'].every(k => Number.isFinite(position[k])) ||
        !(typeof stamp === 'string' && stamp.length || Number.isFinite(stamp)) || !Number.isFinite(at)) return true
    const scope = [state.connectionId, String(state.realm.id), state.dimension, stamp, position.x, position.y, position.z]
    if (window && (at < window.at || at - window.at >= WINDOW_MS || scope.some((v, i) => v !== window.scope[i]))) window = null
    // Other failures always log and do not reset the same confirmed-position window.
    if (phase !== 'failed' || code !== 'CHUNK_TRAVEL_FAILED' || cause !== SECONDARY) return true
    if (!window) window = { scope, at, lines: new Set() }
    if (window.lines.has(line)) return false
    if (window.lines.size < MAX_LINES) window.lines.add(line)
    return true
  }
}

module.exports = { createChunkFailureLogFilter }
