'use strict'

// A long trip that arrived keeps the feet it walked through, and the next trip between the same two places walks
// them again (either way round) before it searches for relay points.
//
// Live 2026-12-11 (JST) between the house (15330, 79, 11515) and the overworld gate (15462, 72, 11654), each way
// about 180 m: 02:34:06-02:40:57 6 m 51 s, the relay search going back and forth over the high ground
// (15322-15341, 81-87, 11552-11583) with 168 → 140 m left after three minutes; 00:13:45-00:22:11 8 m 26 s;
// 02:16:55-02:23:27 6 m 32 s to the old mine. Every trip searched the same ground afresh.
//
// A trail is the received feet at the end of each pass that moved, thinned to one point every GAP_M. The next trip
// whose feet are within ON_M of a trail point, and whose destination is within END_M of the trail's far end, walks
// to the farthest trail point ahead within REACH_M (the ordinary walk plans every step on received terrain, so the
// trail only chooses where the next walk goes). A trail point whose walk fails is left for that trip.

const GAP_M = 4, ON_M = 10, ON_DY = 4, REACH_M = 14, REACH_DY = 6, AHEAD = 6, END_M = 24, MIN_SPAN_M = 40, KEEP = 12
const flat = (a, b) => Math.hypot(a.x - b.x, a.z - b.z)
const round = p => ({ x: Math.floor(p.x) + 0.5, y: Math.round(p.y * 100) / 100, z: Math.floor(p.z) + 0.5 })

// A stretch that comes back beside a point walked earlier (within LOOP_M, same level) went round: it is cut out, so a
// trip that wandered on the high ground leaves the short way. Live 2026-12-11 02:35-02:38 JST over
// (15322-15341, 81-87, 11552-11583).
const LOOP_M = 3, LOOP_DY = 1.5
function unloop (points) {
  const out = []
  for (const p of points) {
    const back = out.findIndex(q => flat(q, p) <= LOOP_M && Math.abs(q.y - p.y) <= LOOP_DY)
    if (back >= 0) out.length = back + 1
    else out.push(p)
  }
  return out
}

function createTravelTrail ({ load = () => [], store = () => {}, now = Date.now, log = () => {} } = {}) {
  let trails = null, trip = null
  const all = () => { if (!trails) { try { trails = (load() ?? []).filter(t => Array.isArray(t?.points) && t.points.length >= 2) } catch { trails = [] } } return trails }
  function step (feet) {
    if (!trip || !feet) return
    const last = trip.points[trip.points.length - 1]
    if (!last || flat(last, feet) >= GAP_M || Math.abs(last.y - feet.y) >= 2) trip.points.push(round(feet))
  }
  return {
    // A trip begins: its own trail starts at the feet, none of its trail points has failed yet.
    begin (feet, destination, dimension = null) {
      trip = { dimension, destination, startedAt: now(), points: [], bad: new Set(), said: false }
      step(feet)
    },
    step,
    // The trip arrived: its trail is kept when it spans MIN_SPAN_M, replacing an older trail between the same ends
    // that took longer.
    arrive (feet) {
      if (!trip) return null
      step(feet)
      const points = unloop(trip.points), ms = now() - trip.startedAt
      const kept = trip
      trip = null
      if (points.length < 2 || flat(points[0], points[points.length - 1]) < MIN_SPAN_M) return null
      const list = all()
      const same = t => t.dimension === kept.dimension && (flat(t.points[0], points[0]) <= END_M && flat(t.points[t.points.length - 1], points[points.length - 1]) <= END_M ||
        flat(t.points[0], points[points.length - 1]) <= END_M && flat(t.points[t.points.length - 1], points[0]) <= END_M)
      const old = list.find(same)
      if (old && old.ms <= ms) return null
      const trail = { dimension: kept.dimension, points, ms, savedAt: now() }
      trails = [trail, ...list.filter(t => t !== old)].slice(0, KEEP)
      try { store(trails) } catch {}
      return trail
    },
    end () { trip = null },
    // The trail point the next walk should go to, or null.
    next (feet, destination, dimension = null) {
      if (!trip || !feet || !destination) return null
      for (const t of all()) {
        if (t.dimension !== dimension) continue
        const forward = flat(t.points[t.points.length - 1], destination) <= END_M
        const backward = !forward && flat(t.points[0], destination) <= END_M
        if (!forward && !backward) continue
        const pts = forward ? t.points : [...t.points].reverse()
        // The point farthest along the trail among those right beside the feet (where the trail passes here twice, the
        // later pass), else the nearest within ON_M.
        let at = -1, best = Infinity
        pts.forEach((p, i) => { const d = flat(p, feet); if (d <= GAP_M + 1 && Math.abs(p.y - feet.y) <= ON_DY) at = i })
        if (at < 0) pts.forEach((p, i) => { const d = flat(p, feet); if (d <= ON_M && Math.abs(p.y - feet.y) <= ON_DY && d < best) { best = d; at = i } })
        if (at < 0) continue
        for (let j = Math.min(pts.length - 1, at + AHEAD); j > at; j--) {
          const p = pts[j], key = `${p.x},${p.y},${p.z}`
          if (trip.bad.has(key) || flat(p, feet) > REACH_M || Math.abs(p.y - feet.y) > REACH_DY) continue
          if (!trip.said) { trip.said = true; try { log(`前に通った道（${pts.length} 点・${Math.round(t.ms / 1000)} 秒）をたどります`) } catch {} }
          return { x: p.x, y: p.y, z: p.z, trail: true }
        }
      }
      return null
    },
    // The walk to a trail point failed: that point is not offered again this trip.
    failed (point) { if (trip && point) trip.bad.add(`${point.x},${point.y},${point.z}`) },
    trails: () => all()
  }
}

module.exports = { createTravelTrail, unloop, GAP_M, ON_M, REACH_M, END_M, MIN_SPAN_M }
