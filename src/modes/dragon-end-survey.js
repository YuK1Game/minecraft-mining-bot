'use strict'

// Walking loads sections around the feet. The upper parts of the
// obsidian spikes and the sky in a bow trajectory can still be missing.
// Cover the arena in four overlapping 3x3 groups of announced columns.
// Use World's normal in-flight suppression, one level per request.
const levels = [5, 6, 4, 7, 3]
const groups = [-2, 1].flatMap(x => [-2, 1].map(z => ({ x, z })))
const recent = new WeakMap()

function observeArena (ctx, feet, targets = []) {
  const host = ctx.runtime.host?.(), world = host?.world, raw = ctx.runtime.raw()
  if (!world?.buildSubchunkRequest || !host?.client?.queue || raw?.dimension !== 'end' || raw.phase !== 'spawned' ||
      raw.dead || raw.spawnPending || !(raw.health > 0) || world.dimension?.() !== 'end' ||
      ctx.cancelled?.() || ctx.signal?.aborted || !feet || !(Math.hypot(feet.x, feet.z) < 112)) return
  const now = Date.now()
  const prior = recent.get(world)
  if (prior && now - prior.at < 250) return
  const ordered = [...groups].sort((a, b) => Math.hypot(a.x * 16 + 8 - feet.x, a.z * 16 + 8 - feet.z) -
    Math.hypot(b.x * 16 + 8 - feet.x, b.z * 16 + 8 - feet.z))
  const probes = ordered.flatMap(g => levels.map(y => ({ ...g, y })))
  const direct = []
  for (const p of targets.slice(0, 10)) {
    if (!p || !(Math.abs(p.x) < 48 && Math.abs(p.z) < 48 && p.y > 70 && p.y < 120)) continue
    for (const t of [1, 0.8, 0.55, 0.25]) {
      const x = Math.floor(feet.x + (p.x - feet.x) * t), z = Math.floor(feet.z + (p.z - feet.z) * t)
      const y = Math.floor(feet.y + 1.62 + (p.y - feet.y - 0.72) * t + 18 * t * (1 - t))
      if (ctx.getBlock(x, y, z)?.known !== true) direct.push({ x: Math.floor(x / 16), y: Math.floor(y / 16), z: Math.floor(z / 16) })
    }
  }
  for (let n = -direct.length; n < probes.length; n++) {
    const index = ((prior?.next ?? 0) + Math.max(0, n)) % probes.length
    const q = n < 0 ? direct[direct.length + n] : probes[index]
    const position = { x: q.x * 16 + 8, y: q.y * 16 + 8, z: q.z * 16 + 8 }
    const request = world.buildSubchunkRequest(position, { horizontalRadius: 1, verticalRadius: 0 })
    if (!request) continue
    if (request.dimension !== 2 || !['x', 'y', 'z'].every(k => request.origin?.[k] === q[k]) ||
        !Array.isArray(request.requests) || request.requests.length > 9 || !request.requests.every(d =>
          Number.isInteger(d.x) && Math.abs(d.x) <= 1 && Number.isInteger(d.z) && Math.abs(d.z) <= 1 && d.y === 0)) return
    recent.set(world, { at: now, next: (index + 1) % probes.length })
    if (!ctx.cancelled?.() && !ctx.signal?.aborted && request.requests.length) host.client.queue('subchunk_request', request)
    return
  }
  recent.set(world, { at: now, next: 0 })
}

module.exports = { observeArena }
