'use strict'

// Sample only at existing idle ticks. The data belongs to the connection,
// never to the world checkpoint. A WeakRef cannot keep a retired runtime
// alive. Keep the sample history small even if the Realm runs for days.
const v8 = require('node:v8')
const MiB = 1024 * 1024
const INTERVAL = 30000
const HIGH_MS = 3 * 60000
const MIN_UPTIME = 20 * 60
const KEY = Symbol.for('minecraft-realms-bot.memory-watch')

// --auto alone is also used by auto:once. A self-exit is allowed only
// when the actual parent has enrolled the child for automatic reconnect.
function supervised ({ args, parent, supervisor, connected } = {
  args: process.argv.slice(2), parent: process.ppid, supervisor: process.env.MINECRAFT_BOT_KEEP_ALIVE_PID,
  connected: process.connected === true && typeof process.send === 'function'
}) {
  return args.includes('--dashboard') ? connected === true :
    args.includes('--auto') && Number.isSafeInteger(parent) && parent > 0 && supervisor === String(parent)
}

function readMemory () {
  const m = process.memoryUsage()
  const spaces = v8.getHeapSpaceStatistics()
  return { heap: m.heapUsed, rss: m.rss, external: m.external, buffers: m.arrayBuffers,
    limit: v8.getHeapStatistics().heap_size_limit,
    old: spaces.filter(s => s.space_name === 'old_space' || s.space_name === 'large_object_space')
      .reduce((n, s) => n + s.space_used_size, 0) }
}

function watchMemory ({ host, now = Date.now, read = readMemory, managed = supervised, uptime = process.uptime }) {
  let next = -Infinity, generation = 0
  function tick () {
    const at = now()
    if (at < next) return
    next = at + INTERVAL
    if (!host.shared || typeof host.log !== 'function' || typeof host.restart !== 'function') return
    const state = host.shared[KEY] ??= { generation: 0, watches: [], samples: [] }
    if (!generation) {
      generation = ++state.generation
      state.watches.push(new WeakRef(tick))
      if (state.watches.length > 64) state.watches.shift()
    }
    const reading = read()
    const retired = state.watches.reduce((sum, ref) => {
      const f = ref.deref()
      return sum + (f && f !== tick ? 1 : 0)
    }, 0)
    const sample = { at, generation, ...reading, retired }
    const prior = state.samples.at(-1)
    // Neither an RSS spike nor a large allocation in the young generation
    // is enough. Cancel an outstanding request when the heap recovers.
    if (!prior || at < prior.at || at - prior.at > 2 * INTERVAL) state.highSince = null
    if (reading.limit > 0 && reading.heap >= reading.limit * 0.75 && reading.old >= reading.limit * 0.65) {
      state.highSince ??= at
    } else state.highSince = null
    state.samples.push(sample)
    if (state.samples.length > 120) state.samples.shift()
    if (!prior || prior.generation !== generation || at - (state.logged ?? -Infinity) >= 120000) {
      state.logged = at
      const fields = ['rss', 'heap', 'old', 'external', 'buffers', 'limit'].map(k => k + '=' + Math.round(reading[k] / MiB))
      host.log('メモリ計測(MiB) gen=' + generation + ' ' + fields.join(' ') + ' retired=' + retired,
        { level: 'DEBUG', category: 'system' })
    }
  }
  function request () {
    const shared = host.shared, state = shared?.[KEY], latest = state?.samples.at(-1), at = now()
    if (!latest || latest.generation !== generation || state.highSince == null || at - state.highSince < HIGH_MS ||
        at < latest.at || at - latest.at > INTERVAL + 5000 || !(uptime() >= MIN_UPTIME) || !managed() ||
        shared.botMode !== 'player' || shared.playerWanted !== true || shared.inventoryUncertain) return null
    const live = host.getState?.()
    if (live?.phase !== 'spawned' || live.dimension !== 'overworld' || live.dead || live.spawnPending ||
        !(live.health >= 16) || live.inventory?.known !== true || live.inventory.uncertain ||
        host.entities?.stats?.()?.unknownPositions !== 0) return null
    return { reason: 'メモリの逼迫が継続（ヒープ ' + Math.round(latest.heap / MiB) + '/' + Math.round(latest.limit / MiB) + ' MiB）' }
  }
  const snapshot = () => {
    const state = host.shared?.[KEY]
    return { generation, samples: state?.samples.length ?? 0, highSince: state?.highSince ?? null }
  }
  return { tick, request, snapshot }
}

module.exports = { watchMemory, readMemory, supervised, INTERVAL, HIGH_MS }
