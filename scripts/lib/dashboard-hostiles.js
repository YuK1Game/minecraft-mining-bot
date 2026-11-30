'use strict'
// 管理画面のマップ用: Bot が追跡している敵の種類と位置だけを取り出す（最大64体）。
const MAX = 64
const coordinate = v => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= 30000000

function hostileMarks (list) {
  if (!Array.isArray(list)) return []
  const marks = []
  for (const entry of list) {
    if (marks.length >= MAX) break
    // Bot の追跡記録（entityType/position）と、管理画面で再検査する印（type/x/y/z）の両方を受け付ける。
    const p = entry?.position ?? entry
    if (!p || !coordinate(p.x) || !coordinate(p.y) || !coordinate(p.z)) continue
    const rawType = entry.entityType ?? entry.type
    const type = typeof rawType === 'string' && /^[a-z0-9_:.-]{1,80}$/.test(rawType) ? rawType.replace(/^minecraft:/, '') : 'unknown'
    marks.push({ type, x: p.x, y: p.y, z: p.z })
  }
  return marks
}

module.exports = { hostileMarks }
