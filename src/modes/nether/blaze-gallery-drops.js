'use strict'

const { cell, center, pending } = require('../dragon-nether-portal')
const { key, isAir, floorOk, cellIssue, checkStep } = require('./tunnel-cells')
const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]]

// A rod can fall into a different window while the hunter is fighting
// at the next one. Reach the lip from below without ever stepping out
// onto the deck. Only the inventory check in hunt() counts the rod.
async function gather (ctx, n, s, at, dug, drops, cover, recordStep, enemies = []) {
  const get = ctx.getBlock
  const targets = drops.filter(d => d.name === 'minecraft:blaze_rod' && d.alive !== false &&
    d.positionKnown === true && d.position && Math.abs(d.position.y - at.y - 1) <= 1.4 &&
    dug.has(key(cell(d.position))) && isAir(get(...coords(cell(d.position)))))
  if (!targets.length || ctx.cancelled?.()) return null
  const roof = p => floorOk(get(p.x, p.y + 2, p.z)) ||
    (dug.has(key({ ...p, y: p.y + 2 })) && isAir(get(p.x, p.y + 2, p.z)) && floorOk(get(p.x, p.y + 3, p.z)))
  const occupied = p => enemies.some(a => a.hostile && a.alive !== false &&
    (!a.position || a.positionKnown === false || Math.hypot(a.position.x - p.x - 0.5, a.position.y - p.y, a.position.z - p.z - 0.5) < 1.75))
  const safe = p => dug.has(key(p)) && (!cover || cover.allow(p)) && !occupied(p) &&
    floorOk(get(p.x, p.y - 1, p.z)) && roof(p) &&
    [p, { ...p, y: p.y + 1 }].every(q => isAir(get(...coords(q))) && !cellIssue(get, q))
  if (!safe(at)) return null
  const reached = new Set([key(at)]), queue = [{ p: at, distance: 0 }]
  for (const row of queue) {
    const { p, first, distance } = row
    for (const drop of targets) {
      const slot = cell(drop.position)
      if (slot.y !== p.y + 1 || Math.abs(p.x - slot.x) + Math.abs(p.z - slot.z) !== 1 ||
          !floorOk(get(slot.x, p.y, slot.z))) continue
      const id = String(drop.uniqueId ?? drop.runtimeId ?? key(slot)) + '/' + key(p)
      const tries = s.collect ??= {}
      if (tries[id] >= 3) continue
      const to = first ?? p, goal = center(to)
      if (key(to) === key(p)) {
        goal.x += 0.16 * (slot.x - p.x)
        goal.z += 0.16 * (slot.z - p.z)
      }
      const reason = '通路の内側から小窓に落ちたブレイズロッドに近づき、持ち物を確認します。'
      ctx.activity?.(reason)
      const moved = await ctx.hands.walk(goal)
      if (ctx.cancelled?.()) return pending(reason)
      const arrived = moved && ctx.getFeet() && key(cell(ctx.getFeet())) === key(to)
      if (arrived) recordStep(n, to)
      if (!arrived || distance <= 1) tries[id] = (tries[id] ?? 0) + 1
      return pending(reason)
    }
    if (distance >= 6) continue
    for (const [dx, dz] of dirs) for (const dy of [0, -1, 1]) {
      const next = { x: p.x + dx, y: p.y + dy, z: p.z + dz }
      if (reached.has(key(next)) || !safe(next)) continue
      const check = checkStep(get, p, next)
      if (!check.ok || check.open.some(q => !dug.has(key(q)) || !isAir(get(...coords(q))))) continue
      reached.add(key(next))
      queue.push({ p: next, first: first ?? next, distance: distance + 1 })
      break
    }
  }
  return null
}

const coords = p => [p.x, p.y, p.z]
module.exports = { gather }
