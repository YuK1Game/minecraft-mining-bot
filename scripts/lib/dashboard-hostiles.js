'use strict'
// 管理画面のマップ用: Bot が追跡している敵の種類と位置だけを取り出す（最大64体）。
const MAX = 64
const coordinate = v => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= 30000000

function hostileMarks (list) {
  if (!Array.isArray(list)) return []
  const marks = []
  for (const entry of list) {
    if (marks.length >= MAX) break
    const p = entry?.position
    if (!p || !coordinate(p.x) || !coordinate(p.y) || !coordinate(p.z)) continue
    const type = typeof entry.entityType === 'string' && /^[a-z0-9_:.-]{1,80}$/.test(entry.entityType) ? entry.entityType.replace(/^minecraft:/, '') : 'unknown'
    marks.push({ type, x: p.x, y: p.y, z: p.z })
  }
  return marks
}

module.exports = { hostileMarks }
