'use strict'

// One trip relay search shares the ordinary collision-aware movement planner.
// Candidate order stays stable, while expensive and cheap failures both yield.
// A changed origin or terrain abandons the pass before another candidate or dig.
async function findTravelPoint (rt, { travelDangerZones, travelClock, inDangerZone, travelLeafEscape }, feet, destination, { signal, budgetMs = 10000, rejectPoint = () => false, repeated = null } = {}) {
  const timers = rt.require('node:timers/promises')
  const readLife = () => typeof rt.actualLifeId === 'function' ? rt.actualLifeId() : rt.actualLifeId
  const world = rt.host.world, reader = world.getBlock, movement = rt.movement, life = readLife()
  const context = state => {
    const prediction = state?.positionSource === 'client_prediction' ? state.predicted ?? state.workingPrediction : null
    const seed = prediction?.physicsState ?? prediction
    // Only inputs consumed by Physics.fromServer belong to the origin. Idle
    // tick stamps and contact diagnostics can change without changing motion.
    const physical = seed ? [seed.feetPosition ?? seed.position, seed.velocity, seed.yaw ?? state.rotation?.yaw, seed.pitch ?? state.rotation?.pitch,
      ['onGround', 'isInWater', 'isInLava', 'isInWeb', 'isCollidedHorizontally', 'isCollidedVertically'].map(key => seed[key]),
      seed.jumpTicks ?? 0, seed.jumpQueued === true, ['forward', 'back', 'left', 'right', 'jump', 'sprint', 'sneak'].map(key => seed.controls?.[key] === true), seed.effects ?? {}, seed.attributes ?? {}] : null
    return JSON.stringify([state?.phase, state?.profile, state?.realm?.id, state?.connectionId, state?.startedAt,
      String(state?.runtimeEntityId), state?.dimension, state?.lifecycle?.deathId, state?.health, state?.dead, state?.isDead,
      state?.lifecycle?.dead, state?.gameMode, state?.position, physical ?? state?.rotation])
  }
  const origin = context(rt.working())
  let currentTerrain = null, slice = performance.now(), staleRecorded = false
  const deadline = slice + budgetMs
  const budgetSignal = AbortSignal.timeout(budgetMs)
  const planningSignal = signal ? AbortSignal.any([signal, budgetSignal]) : budgetSignal
  const cursorKey = JSON.stringify([origin, destination.x, destination.y, destination.z])
  const shared = rt.host.shared
  const priorCursor = shared.longTravelRelayCursor
  let fallbackIndex = priorCursor?.key === cursorKey ? priorCursor.index : null
  delete shared.longTravelRelayCursor
  const noteStale = () => {
    if (staleRecorded) return
    staleRecorded = true
    rt.require('./travel/stale-lenience').noteStale(shared)
  }
  const check = () => {
    if (signal?.aborted) throw Object.assign(new Error('中継点の探索を中断しました。'), { name: 'AbortError', code: 'LONG_TRAVEL_CANCELLED' })
    if (rt.disposed || rt.disposing || readLife() !== life || rt.host.world !== world || world.getBlock !== reader || rt.movement !== movement || context(rt.working()) !== origin) {
      throw Object.assign(new Error('移動の開始状態が変わったため、中継点を計画し直します。'), { code: 'NAVIGATION_CONTEXT_CHANGED' })
    }
    if (currentTerrain && !currentTerrain()) { noteStale(); throw Object.assign(new Error('参照した地形が更新されたため、中継点を計画し直します。'), { code: 'COARSE_ROUTE_STALE' }) }
    if (budgetSignal.aborted || performance.now() >= deadline) {
      shared.longTravelRelayCursor = { key: cursorKey, index: fallbackIndex ?? 0 }
      throw Object.assign(new Error('中継点探索の時間上限に達したため、残りの候補は次の区間で調べます。'), { code: 'RELAY_PLAN_BUDGET' })
    }
    return true
  }
  const interrupted = error => {
    if (error?.code === 'COARSE_ROUTE_STALE') { noteStale(); throw error }
    check()
    if (error?.name === 'AbortError' || ['NAVIGATION_CONTEXT_CHANGED', 'NAVIGATION_TERRAIN_CHANGED', 'COARSE_ROUTE_STALE', 'COARSE_ROUTE_CANCELLED', 'RELAY_PLAN_BUDGET'].includes(error?.code)) throw error
  }
  const wait = async ms => { check(); try { await timers.setTimeout(ms, undefined, { signal: planningSignal }) } catch (error) { check(); throw error } check() }
  const attempted = new Map()
  async function preview (target, options) {
    check()
    if (performance.now() - slice >= 8) { await timers.setImmediate(); slice = performance.now(); check() }
    const key = JSON.stringify([target.x, target.y, target.z, options])
    if (rejectPoint(target)) return null
    if (attempted.has(key)) return attempted.get(key)
    let result = null
    try { rt.motionOrigin = rt.working(); result = await movement?.previewAsync(target, { ...options, signal: planningSignal, check }) } catch (error) { interrupted(error) }
    check()
    attempted.set(key, result)
    return result
  }
  check()
  const opts = { allowWater: true, allowLowHealth: true, maxDistance: 16 }
  // After A-B-A-B, prefer another already walkable relay. A necessary return
  // remains available; water exits and carved steps retain their own priority.
  let deferred = null
  function preferred (point) {
    if (!repeated || Math.hypot(point.x - repeated.x, point.y - repeated.y, point.z - repeated.z) >= 0.85) return true
    deferred ??= point
    return false
  }
  // Shooters (witches included) are avoided on every long trip (coordinator 2026-11-14).
  const fleeing = true
  const shooters = fleeing ? rt.require('./combat/trident-throwers').mark(rt.allActors()).filter(a => a?.hostile === true && a.alive !== false && a.position && rt.require('./safety/learning-health').SHOOTING.test(String(a.entityType ?? a.name ?? '')) && (a.tridentThrower === true || !/drowned/.test(String(a.entityType ?? a.name ?? ''))) && Math.hypot(a.position.x - feet.x, a.position.z - feet.z) <= 48 && !rt.require('./travel/buried-shooters').buried(world.getBlock, a.position, feet)).map(a => a.position) : []
  // Unified wide-area cost & hazard policy (travel/travel-cost-policy.js):
  // combines remembered danger zones (with expiry & destination exemption),
  // live ranged hostiles (20 m single / 32 m group, never closer than feet),
  // soft proximity penalties, and failed local-walk cells.
  const buildCostPolicy = badCells => rt.require('./travel/travel-cost-policy').createTravelCostPolicy({
    dangerZones: travelDangerZones(),
    shooters,
    feet,
    destination,
    badCells,
    // After a water exit failed within the hour the trip keeps out of water much harder: the route home swam across a pond
    // under leaves, the walk failed in the water and the Bot was stuck there 110 minutes; out again, the same route led
    // straight back in (live 2026-12-09 21:02-22:54 JST).
    waterMultiplier: Date.now() - (rt.host.shared.waterTroubleAt ?? -Infinity) < 3600000 ? 200 : 10,
    nightShelter: Boolean(rt.require('./travel/night-stop').dayPhase(travelClock()).shelter)
  })
  const here = Math.hypot(destination.x - feet.x, destination.z - feet.z)
  const heading = Math.atan2(destination.z - feet.z, destination.x - feet.x)
  // Starting in water (live 2026-11-14: the respawn point is a pool), climb
  // onto an adjacent received ledge first with the water exit move.
  if (fallbackIndex === null) {
    const cellAt = (x, y, z) => rt.host.world.getBlock(x, y, z)
    const fx = Math.floor(feet.x), fy = Math.floor(feet.y + 0.2), fz = Math.floor(feet.z)
    const holdsWater = rt.require('./movement/wet-cell').water
    if (holdsWater(cellAt(fx, fy, fz)) || holdsWater(cellAt(fx, fy - 1, fz))) {
      // Within five blocks (live 20:00: open water, shore three blocks away),
      // from the water surface above a sunken body (movement/water-ledges.js);
      // nearest first, then toward the destination.
      const ledges = rt.require('./movement/water-ledges').ledges(cellAt, feet)
      ledges.sort((a, b) => Math.hypot(a.x - feet.x, a.z - feet.z) - Math.hypot(b.x - feet.x, b.z - feet.z) || Math.hypot(destination.x - a.x, destination.z - a.z) - Math.hypot(destination.x - b.x, destination.z - b.z))
      ledges.splice(12)
      for (const l of ledges) if ((await preview(l, { ...opts, maxDistance: 8, waterExit: true }))?.ready === true) return { ...l, waterExit: true }
    }
  }
  // Follow the coarse wide-area route first (2026-11-14): a point some
  // nodes ahead on it that the ordinary local planner can walk to.
  if (fallbackIndex === null) try {
    const houseOverlay = rt.require('./safety/house-protection').createHouseProtection(() => rt.host.shared.playerHouse, { includeYardRing: true })
    const planRoute = (extra = {}) => {
      check()
      const bad = rt.host.shared.longTravelBadCells ??= new Set(), costPolicy = buildCostPolicy(bad)
      const loose = rt.require('./travel/stale-lenience').lenient(rt.host.shared)
      const terrainObserver = loose ? null : world.observeTerrain?.(), revision = loose ? null : world.revision?.()
      currentTerrain = loose ? null : () => terrainObserver ? terrainObserver.current() : revision == null || revision === world.revision?.()
      return rt.require('./travel/coarse-route').planCoarseRouteAsync({
        getBlock: (x, y, z) => houseOverlay(world.getBlock(x, y, z), x, y, z), start: feet, goal: destination,
        maxNodes: 200000, allowDig: true, maxDrop: 1, surfaceOnly: true, advanceM: rt.require('./travel/advance-mark').advanceFor(rt.host.shared, feet, destination),
        blocked: costPolicy, costPolicy, signal: planningSignal, terrainObserver, cancelled: () => { check(); return false }, ...extra, maxMs: Math.min(extra.maxMs ?? 6000, Math.max(1, deadline - performance.now()))
      })
    }
    let route = await planRoute()
    // Live 16:05: columns marked after failed walks fenced the bot in (the
    // same route without them existed). When they leave no route at all,
    // they are forgotten and the plan is made again.
    { const bad = rt.host.shared.longTravelBadCells; if (!route.ready && bad?.size) { rt.host.log(`長距離移動: 歩けなかった列の記録（${bad.size}件）を消して計画し直します`); bad.clear(); route = await planRoute() } }
    // No reachable point is closer (coordinator 2026-11-14, a 20 m cliff at
    // 16:51): stairs cut into a face may be used, never a tunnel.
    if (!route.ready) { const stairs = await planRoute({ faceStairs: true, maxMs: 8000 }); if (stairs.ready) { rt.host.log('長距離移動: 近づける場所がないため、壁面の階段で進みます'); route = stairs } }
    // Going around (coordinator 2026-11-14): when the route does not reach
    // the goal, request the received-terrain frontier closest to the
    // destination (up to three chunks, each at most every two minutes) and
    // plan again; the best reachable point toward the goal is used.
    if (!route.reached && !route.advanced && route.frontier.length) {
      const asked = rt.host.shared.longTravelFrontierAsked ??= new Map()
      const chunks = [...new Map(route.frontier.map(f => [`${Math.floor(f.x / 16)},${Math.floor(f.z / 16)}`, f])).values()]
        .sort((a, b) => Math.hypot(destination.x - a.x, destination.z - a.z) - Math.hypot(destination.x - b.x, destination.z - b.z))
        .filter(f => Date.now() - (asked.get(`${Math.floor(f.x / 16)},${Math.floor(f.z / 16)}`) ?? 0) > 120000).slice(0, 3)
      if (chunks.length) {
        const y = Math.floor(feet.y)
        for (const f of chunks) asked.set(`${Math.floor(f.x / 16)},${Math.floor(f.z / 16)}`, Date.now())
        // New receipts are expected here; discard the old route witness.
        check(); currentTerrain = null
        try { await rt.requestQuarryTerrain({ config: { target: { chunks: chunks.map(f => ({ x: Math.floor(f.x / 16), z: Math.floor(f.z / 16) })) } }, yTop: Math.min(150, y + 40), yBottom: Math.max(-60, y - 24) }, { signal: planningSignal }) } catch (error) { interrupted(error) }
        await wait(800)
        route = await planRoute()
      }
    }
    // Live 2026-11-14 13:35: on a hilltop the terrain above y80 was not
    // received, so no column counted as open sky and the route closed in
    // (97 nodes, no frontier). Request the terrain above once per spot
    // and plan again; unreceived terrain still never counts as open.
    if (!route.ready && !route.frontier.length) {
      const key = `${Math.floor(feet.x / 16)},${Math.floor(feet.z / 16)}`
      const asked = rt.host.shared.longTravelSkyAsked ??= new Map()
      if (Date.now() - (asked.get(key) ?? 0) > 120000) {
        asked.set(key, Date.now())
        check(); currentTerrain = null
        try { await rt.operations.quarry.requestTerrainAbove({ signal: planningSignal }); await wait(1500); route = await planRoute(); rt.host.log(`長距離移動: 頭上の地形を要求しました（経路 ${route.ready ? 'あり' : 'なし'}）`) } catch (error) { interrupted(error) }
      }
    }
    // A short plan (one 48 m mark) can finish inside one time slice: yield once before the local checks so an update
    // received meanwhile is seen (check) before any local candidate starts.
    await timers.setImmediate(); slice = performance.now(); check()
    // A carved step ahead: walk to the cell before it first, then dig and step.
    const firstDig = route.ready ? route.path.findIndex(p => p.dig) : -1
    if (firstDig > 0 && firstDig <= 12) {
      const before = route.path[firstDig - 1], step = route.path[firstDig]
      if (!rt.require('./travel/carved-step').standsBefore(feet, before, step)) {
        if ((await preview({ x: before.x, y: before.y, z: before.z }, opts))?.ready === true) return { x: before.x, y: before.y, z: before.z }
      } else if (!rejectPoint(step)) { check(); return { x: step.x, y: step.y, z: step.z, dig: step.dig } }
    }
    if (route.ready) for (const ahead of [12, 9, 6, 4, 3, 2, 1].map(a => firstDig > 0 ? Math.min(a, firstDig - 1) : a)) {
      const p = route.path[Math.min(ahead, route.path.length - 1)]
      if (!p || Math.hypot(p.x - feet.x, p.z - feet.z) < 0.8) continue // a one-node step counts (live 16:06: only it was walkable)
      if (fleeing && shooters.some(q => Math.hypot(q.x - p.x, q.z - p.z) < Math.min(6, Math.hypot(q.x - feet.x, q.z - feet.z)))) continue
      const point = { x: p.x, y: p.y, z: p.z }
      if ((await preview(point, opts))?.ready === true && preferred(point)) return point
    }
  } catch (error) { interrupted(error) }
  // A wide search can consume this pass's budget. Resume the local candidates
  // instead of repeatedly spending it on the same first branch.
  let index = 0
  const offset = fallbackIndex ?? 0
  // Keep the coarse terrain witness until its deferred option is no longer needed.
  if (!deferred) currentTerrain = null
  for (const d of [14, 10, 6]) for (const deg of [0, 25, -25, 50, -50, 75, -75, 100, -100]) {
    check()
    const ang = heading + deg * Math.PI / 180
    const x = Math.floor(feet.x + Math.cos(ang) * Math.min(d, here)) + 0.5, z = Math.floor(feet.z + Math.sin(ang) * Math.min(d, here)) + 0.5
    if (Math.hypot(destination.x - x, destination.z - z) > here - 3) continue
    if (inDangerZone(x, z) && !inDangerZone(feet.x, feet.z)) continue
    // Empty-handed (decision C, 2026-11-14): never toward a shooting enemy;
    // the first walkable point that does not bring one closer wins.
    if (fleeing && shooters.some(q => Math.hypot(q.x - x, q.z - z) < Math.hypot(q.x - feet.x, q.z - feet.z))) continue
    for (const dy of [0, 1, -1, 2, -2, 3, -3, 4, -4]) {
      const target = { x, y: Math.floor(feet.y + 0.001) + dy, z }
      if (index++ < offset) continue
      fallbackIndex = index // a perpetually expensive preview cannot starve later candidates
      if ((await preview(target, opts))?.ready === true && preferred(target)) return target
    }
  }
  if (deferred) { check(); return deferred }
  // Stranded on a canopy (coordinator 2026-11-14, choice A): break only the
  // leaves under the feet at the best reachable spot, then plan again.
  fallbackIndex = null
  check()
  try { const r = await travelLeafEscape(signal); if (r.attempted) rt.host.log(`長距離移動: 葉の上から降ります: ${r.ok ? '地面に降りました' : r.reason}`) } catch (error) { interrupted(error) }
  return null
}

module.exports = { findTravelPoint }
