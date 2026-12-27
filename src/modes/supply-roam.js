'use strict'

// The expedition looks for a material by walking a few blocks at a time to a place it can stand (explore in
// dragon-supply-gather.js). Where no such place is in reach, every heading failed, the heading turned, and the
// same nothing happened on the next tick: no step, no log line (live 2026-11-19 16:54-17:01 JST: in its own
// tunnel at y47, with raw iron to smelt and no fuel, the search for a log turned its heading about once every
// two seconds for seven minutes, `supplySearch.log` 274 -> 1673, feet unchanged).
// After MISSES headings in a row with no step, the search leaves by the long trip instead: 48 m along the
// next heading in turn. The long trip is the one way to "go to a place": it comes up from underground first and digs or
// stacks where there is no walk (travel-detour.js). The trip ends early when the material comes into view.
// A received tree nearer than the long trip's arrival distance is not a trip: the trip "arrives" where it stands
// (live 2026-11-24 02:55:29-02:56:55 JST, by the house whose ground is dug away: eleven trips to logs 14-20 m away,
// one every 8 s, each 「目的地に着きました（残り 14〜20m・0区間）」, feet unchanged). `buildTo` (the dig-and-stack road)
// goes there instead; where it does not get there, the search leaves along its heading as it does with no tree.
const MISSES = 4, ROAM_M = 48, SAY_MS = 60000, ARRIVED_M = 20
const HEADINGS = [[1, 0], [0, 1], [-1, 0], [0, -1]]

// True when the cell under the log, down to four below, holds no log and reaches no ground: air or leaves only.
function branchOnly (ctx, at) {
  if (typeof ctx.getBlock !== 'function' || !Number.isFinite(at?.y)) return false
  const begun = ctx.shared?.playerTree?.logs
  if (Array.isArray(begun) && begun.some(log => log.x === at.x && log.y === at.y && log.z === at.z)) return false
  for (let dy = 1; dy <= 4; dy++) {
    const below = ctx.getBlock(at.x, at.y - dy, at.z)
    if (below?.known !== true) return false
    const name = String(below.name ?? '')
    if (/_log$|_wood$/.test(name)) return false
    if (/^minecraft:(?:air|cave_air)$|_leaves$/.test(name)) continue
    return false
  }
  return true
}

async function roam (ctx, resource, step, feet, inView, { now = Date.now, afterWalks = false, findWood = null, buildTo = null, flockHome = null } = {}) {
  const key = resource + ':miss'
  step[key] = Number(step[key] ?? 0) + 1
  if ((!afterWalks && step[key] < MISSES) || ctx.cancelled() || typeof ctx.travelTo !== 'function' || ctx.runtime?.raw?.().dimension !== 'overworld') return false
  step[key] = 0
  // Each trip takes the next heading, so a trip that could not go is not asked for again at once.
  const turnKey = resource + ':roam'
  // For wood, successful short walks can still keep the search in one
  // clearing. Keep a fixed centre for the next trips and expand after a turn.
  const here = { x: Math.floor(feet.x), z: Math.floor(feet.z) }
  const wood = resource === 'log'
  const refused = error => {
    ctx.log?.(`プレイヤーモード: ${resource} を探す長距離移動を始められません（${String(error?.message ?? error).slice(0, 80)}）`)
    // Handled for this turn, not a reached point: don't follow a wet refusal with a short walk.
    return wood && error?.code === 'WATER_EXIT_FAILED'
  }
  let receivedSource = findWood ? await findWood() : null
  if (ctx.cancelled()) return false
  // A log that hangs on a branch (air or leaves under it, no trunk down to the ground) is not walked or stacked to
  // as a new tree: the dig-and-stack road under it ends at the leaves (live 2026-11-26/28 by the house, oak_log
  // (9898, 71, 10142): ASCENT_HEADSPACE_BLOCKED, then 「視線が遮られている」, then the trip again, for half an hour).
  // A tree already begun is finished elsewhere (dragon-tree.js); this only passes over such a log as the next one.
  if (wood && receivedSource && branchOnly(ctx, receivedSource)) receivedSource = null
  if (receivedSource && Math.round(Math.hypot(receivedSource.x + 0.5 - feet.x, receivedSource.z + 0.5 - feet.z)) <= ARRIVED_M) {
    if (wood && typeof buildTo === 'function') {
      ctx.log?.(`プレイヤーモード: 近くの受信済みの原木 (${receivedSource.x}, ${receivedSource.z}) へ歩く道がないため、掘る・積む道で向かいます`)
      // This attempt is independent of any later trip to the house or along a heading.
      receivedSource.reserve?.(receivedSource)
      const went = await buildTo(receivedSource)
      if (ctx.cancelled()) return false
      if (went?.ok === true) return true
    }
    receivedSource = null
  }
  // The house's planted trees first (dragon-saplings.js): from the mine 130 m away the search turned around the bare
  // entrance in 48 m legs while trees grew by the house (live 2026-11-29 08:53 JST, after the house's trees were felled
  // twice that morning). At most every ten minutes, and only when the house is not near already.
  const origin0 = ctx.shared.playerHouse?.origin
  if (wood && !receivedSource && origin0 && now() - Number(step['log:houseTriedAt'] ?? 0) > 10 * 60000 && Math.hypot(feet.x - origin0.x - 3, feet.z - origin0.z - 3) > 40) {
    step['log:houseTriedAt'] = now()
    const home = { x: origin0.x + 3, z: origin0.z + 3 }
    ctx.log?.(`プレイヤーモード: 家のまわりに植えた木を伐りに戻ります（目的地 (${home.x}, ${home.z})）`)
    try { await ctx.travelTo({ destination: home }, { aborted: ctx.cancelled, until: inView }); return true } catch (error) {
      if (error?.code === 'WATER_EXIT_FAILED') return refused(error)
      // Other failures can still use the ordinary legs below.
    }
  }
  // A material already in view when the trip starts is one the gathering here could not take (protected, out of reach):
  // that view does not end the trip, or it ends before its first leg, every time. Live 2026-12-07 10:33-10:35 JST at the
  // mine entrance on a stone cliff: 「cobblestone を探して歩ける場所がまわりにないため」 then 「探していたものが見つかった
  // ため、長距離移動を取り消します（0区間）」 every 8 s round all eight headings, cobblestone 40/88, gold unmined.
  let seenBefore = false
  try { seenBefore = inView() === true } catch { /* Not in view. */ }
  const visible = seenBefore ? () => false : inView
  const originKey = resource + ':roamOrigin'
  const targetKey = resource + ':roamTarget'
  if (!step[originKey]) {
    step[originKey] = here
    step[turnKey] = 0
  }
  const turn = Number(step[turnKey] ?? 0)
  if (!receivedSource) step[turnKey] = turn + 1
  const direction = HEADINGS[turn % HEADINGS.length]
  const origin = flockHome || step[originKey]
  const ring = Math.floor(turn / HEADINGS.length)
  const radius = ROAM_M * (1 + (flockHome ? ring % 3 : ring))
  const destination = receivedSource ? { x: receivedSource.x, z: receivedSource.z } : { x: origin.x + direction[0] * radius, z: origin.z + direction[1] * radius }
  // A flock search samples an area. Requiring the exact centre can
  // oscillate between the survey point and a nearby confirmed stand.
  const inArea = () => {
    const here = ctx.getFeet?.()
    return !!here && Math.hypot(here.x - destination.x - 0.5, here.z - destination.z - 0.5) <= ARRIVED_M
  }
  if (flockHome && inArea()) {
    delete step[targetKey]
    return true
  }
  const until = flockHome ? () => inArea() || visible() : visible
  const said = ctx.shared.supplyRoamSaid ??= {}
  if (now() - Number(said[resource] ?? 0) >= SAY_MS) {
    said[resource] = now()
    const why = afterWalks
      ? (wood ? '周辺で原木が見つからないため' : `周辺で ${resource} が見つからないため`)
      : `${resource} を探して歩ける場所がまわりにないため`
    const description = receivedSource
      ? (wood ? '受信済みの原木へ向かいます' : `受信済みの ${resource} へ向かいます`)
      : why + '、長距離移動で場所を変えます'
    ctx.log?.(`プレイヤーモード: ${description}（目的地 (${destination.x}, ${destination.z})）`)
  }
  const release = wood ? receivedSource?.reserve?.(destination) : null
  try {
    const result = await ctx.travelTo({ destination }, { aborted: ctx.cancelled, until })
    // Long travel can finish up to 20 m away. Finish observing the selected
    // area on foot before choosing the usual short-search heading again.
    if (flockHome && inArea()) delete step[targetKey]
    else if (!ctx.cancelled() && result?.phase === 'arrived' && result.ended === 'finished') step[targetKey] = destination
    return true
  } catch (error) {
    const wet = refused(error)
    if (wet && !ctx.cancelled()) {
      if (receivedSource) release?.()
      else if (step[originKey] === origin && step[turnKey] === turn + 1) step[turnKey] = turn
    }
    return wet
  }
}

const triedHeadings = (step, resource) => Number(step?.[resource + ':roam']) >= HEADINGS.length
module.exports = { roam, branchOnly, triedHeadings, MISSES, ROAM_M }
