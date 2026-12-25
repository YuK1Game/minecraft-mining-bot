'use strict'

// The watches that end this process for keep-alive to start it again, ticked from the idle frame (runtime.js
// `maintainIdle`): the server's silence (server-silence-watch.js) and a deploy's restart request (safe-restart.js).
// Both leave through the host's restart where the host has one (host.js `restart`): the connection is closed first and
// the server takes the player out at once. An exit alone left the player standing in the world until the new login
// replaced it (live 2026-12-25 11:24:43-11:24:58 JST: hit there by zombies at dawn, dead at 11:26:06).
// `now`, `silenceFile` and `restartFile` are for the tests.
function watchHost ({ host, raw, input, exit = code => process.exit(code), now, silenceFile, restartFile }) {
  const leave = code => {
    if (typeof host.restart !== 'function') return exit(code)
    // false: a stop is under way already, and it ends the process.
    host.restart('サーバーからの更新が止まったため')
  }
  const timing = now ? { now } : {}
  const silence = require('./server-silence-watch').watchHost({ host, raw, input, exit: leave, ...timing, ...(silenceFile !== undefined ? { file: silenceFile } : {}) })
  const restart = require('./safe-restart').watchHost({ host, raw, ...timing, ...(restartFile !== undefined ? { file: restartFile } : {}) })
  return {
    tick () {
      let out = null
      try { out = silence.tick() } catch { out = null }
      // A leave of the silence watch is under way: no restart request on top of it.
      if (out !== 'left') { try { restart.tick() } catch { /* The watch never holds the idle tick. */ } }
      return out
    }
  }
}

module.exports = { watchHost }
