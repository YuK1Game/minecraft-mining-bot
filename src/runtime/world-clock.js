'use strict'
// 受信したオーバーワールドの時計（sync_world_clocks、無ければ set_time）。受信していなければ null。
// 受信時刻 observedAt を付けるので、読む側で経過分を足せる（paused なら止まったまま）。
function overworldClock (shared, dimension) {
  const clock = Object.values(shared?.worldClocks ?? {}).find(c => c?.name === 'minecraft:overworld' && c.source === 'server_sync_world_clocks' && Number.isSafeInteger(c.time))
  if (clock) return { time: clock.time, paused: clock.paused === true, observedAt: clock.observedAt ?? null, source: clock.source }
  const fallback = shared?.worldTime
  if (dimension === 'overworld' && fallback?.source === 'server_set_time' && Number.isSafeInteger(fallback.ticks)) return { time: fallback.ticks, paused: false, observedAt: fallback.observedAt ?? null, source: fallback.source }
  return null
}

module.exports = { overworldClock }
