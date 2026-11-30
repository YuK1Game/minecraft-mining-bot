'use strict'
// 管理画面のマップ用: 受信したオーバーワールドの時計（tick・停止中か・受信時刻）だけを取り出す。
function clockMark (value) {
  if (!value || typeof value !== 'object' || !Number.isSafeInteger(value.time)) return null
  const at = typeof value.observedAt === 'string' && Number.isFinite(Date.parse(value.observedAt)) ? new Date(value.observedAt).toISOString() : null
  return at ? { time: value.time, paused: value.paused === true, observedAt: at } : null
}

module.exports = { clockMark }
