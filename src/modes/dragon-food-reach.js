'use strict'

// Food sources the expedition's hunt could not walk to.
//
// The hunt (survival/foraging.js) takes the nearest animal or dropped food it
// has received, and when it finds no stand to walk to, it rests that one for
// 15 s and returns without a word. The expedition's food step asked again every
// two seconds: the same few sources took turns, nothing moved and nothing was
// logged, and each search trip ended at once because "a food source is in view"
// (real Realm 2026-11-18 21:37-21:48 JST: seven minutes at one spot south of the
// house showing 「狩りで得た肉を確認して調理します。」, with a cow 16 blocks below,
// sheep 21-31 m off and a chicken record 35 minutes old on the overhang; then
// five trips in 16 s, each cancelled after 0.5 s as 「探していたものが見つかったため」).
//
// Here: a hunt that neither walked, hit nor gained food is a miss for its
// source. After MISSES misses the source is walked to once by a long trip, the
// hunt is tried again from there, and after MISSES more misses the source is
// left alone for REST_MS: it is no longer "in view" for the search.
//
// A hunt that walked but neither hit nor gained food is a chase. CHASES chases
// in a row for one source leave it alone the same way, without the trip (the
// bot is already beside it). Real Realm 2026-11-19 02:15-02:27 JST: a pig in a
// one-deep ditch under vines; the bot walked round it for minutes, every hunt
// "walked", so no miss was ever counted.
//
// A source farther off than the hunt's own walk plans (12 m) is walked up to first, over received ground
// (hands.approach). Live 2026-12-01 18:51-20:06 JST: 154 hunts gained nothing in 45 minutes of food gathering; 102
// of them were at animals 16 m and more away, up to 18 m above or below, each refused where the Bot stood
// (「既知の安全な陸上中継を作れない」, NAVIGATION_NO_ROUTE) and tried again from the same place.
// So is a source CLIMB_M or more above or below the Bot, however near: the hunt's walk only plans stands within
// three blocks of the Bot's own height. Live 2026-12-24 04:25-14:13 JST, the new world's base on a mountain: 76
// hunts gained nothing and not one animal was struck; 70 of them were at animals 2 to 30 blocks above or below
// (median 5.4 m off), 41 ended without one step (「既知の安全な陸上中継を作れない」 59 times).
// The walk is made once in APPROACH_MS for a source; one that did not bring the Bot nearer (by the distance that
// counts the height too) counts as a miss.
const MISSES = 2, CHASES = 3, REST_MS = 5 * 60000, NEAR_M = 6
const HUNT_M = 10, CLIMB_M = 2, APPROACH_MS = 60000

function foodReach (shared, { now = Date.now } = {}) {
  const held = shared.dragonFoodMiss ??= {}
  for (const id of Object.keys(held)) if (now() - held[id].at >= REST_MS) delete held[id]
  const entry = id => held[String(id)] ?? null
  // The source is not hunted from here: walked to once, or left alone.
  const given = id => (entry(id)?.count ?? 0) >= MISSES
  // A source that already failed to reach or chase once must not cancel a search trip when its short foraging cooldown expires.
  const missed = id => (entry(id)?.count ?? 0) > 0 || (entry(id)?.chases ?? 0) > 0
  const givenIds = () => Object.keys(held).filter(id => given(id))
  const missedIds = () => Object.keys(held).filter(id => missed(id))
  // What a finished hunt says about its source. Returns the entry on the miss that gives it up.
  // `feet`: where the Bot stands after the hunt. A chase that ended nearer its source than the last one is
  // progress, not a miss: a hunt batch ends after a fixed number of steps, and an animal that walks off is closed
  // on over several batches (live 2026-11-26 03:13-07:01 JST: chicken, cow, pig and sheep each given up after
  // 「このbatchの陸上移動上限に達しました。」, and the Bot walked 400 m and more to other sources at 9-12 health).
  function note (result, feet = null) {
    const target = result?.target
    if (target?.runtimeId == null) return null
    const id = String(target.runtimeId)
    if (result.foodGained > 0 || result.hits > 0) { if (held[id]) { held[id].count = 0; held[id].chases = 0 } return null }
    const seen = held[id] ??= { count: 0, chases: 0, at: now(), tripped: false }
    const at = target.position, gap = at && feet && [at.x, at.z, feet.x, feet.z].every(Number.isFinite) ? Math.hypot(at.x - feet.x, at.z - feet.z) : null
    const closer = gap !== null && Number.isFinite(seen.gap) && gap < seen.gap - 1
    if (gap !== null) seen.gap = gap
    if (result.steps > 0) {
      seen.count = 0; seen.chases = closer ? 0 : (seen.chases ?? 0) + 1; seen.at = now()
      if (seen.chases < CHASES) return null
      Object.assign(seen, { count: MISSES, chases: 0, tripped: true, chased: true })
      return seen
    }
    seen.count++; seen.at = now()
    return seen.count === MISSES ? seen : null
  }
  // Where to walk for a given-up source, once, when it is not close by.
  function trip (target, feet) {
    const seen = entry(target?.runtimeId), at = target?.position
    if (!seen || seen.tripped || !at || !feet || Math.hypot(at.x - feet.x, at.z - feet.z) <= NEAR_M) return null
    return { x: Math.floor(at.x), z: Math.floor(at.z) }
  }
  // The trip is over: the hunt gets its tries again from the new place.
  function walked (id) { const seen = entry(id); if (seen) { seen.tripped = true; seen.count = 0; seen.at = now() } }
  const flat = (at, feet) => at && feet && [at.x, at.z, feet.x, feet.z].every(Number.isFinite) ? Math.hypot(at.x - feet.x, at.z - feet.z) : null
  // The height between the source and the Bot's feet; null when either is not known.
  const rise = (at, feet) => Number.isFinite(at?.y) && Number.isFinite(feet?.y) ? Math.abs(at.y - feet.y) : null
  const span = (at, feet) => { const gap = flat(at, feet); return gap === null ? null : Math.hypot(gap, rise(at, feet) ?? 0) }
  // Whether the source is out of the hunt's own walk: beyond HUNT_M, or CLIMB_M or more above or below.
  const climb = (target, feet) => (rise(target?.position, feet) ?? 0) >= CLIMB_M
  // Whether the source is walked up to before it is hunted: out of the hunt's own walk, and not walked to in the last
  // APPROACH_MS.
  function far (target, feet) {
    const gap = flat(target?.position, feet)
    if (target?.runtimeId == null || gap === null || gap <= HUNT_M && !climb(target, feet)) return false
    const seen = entry(target.runtimeId)
    return !(seen && now() - (seen.approachedAt ?? -Infinity) < APPROACH_MS)
  }
  // The walk up to it is over: `before` and `after`, the Bot's feet. Returns the entry when this gives the source up.
  function approached (target, before, after) {
    const id = String(target.runtimeId), seen = held[id] ??= { count: 0, chases: 0, at: now(), tripped: false }
    seen.approachedAt = now(); seen.at = now()
    const was = span(target.position, before), is = span(target.position, after)
    if (was !== null && is !== null && is < was - 2) { seen.count = 0; return null }
    seen.count++
    return seen.count === MISSES ? seen : null
  }
  return { given, missed, givenIds, missedIds, note, trip, walked, far, climb, approached }
}

module.exports = { foodReach, MISSES, CHASES, REST_MS, NEAR_M, HUNT_M, CLIMB_M, APPROACH_MS }
