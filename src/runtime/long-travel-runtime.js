'use strict'

// Long-distance travel wiring of the runtime: the trip itself, its night pit,
// danger zones, shooter retreat, respawn bed, supply-box take, boat and the
// chunk-travel leg underneath. Moved out of runtime.js unchanged (2026-11-15).
// `rt` exposes the runtime closure bindings this code uses; each read or write
// of rt.<name> reads or writes the runtime's own variable at that moment.
// Modules are loaded through rt.require, the runtime's own require.

function createLongTravelRuntime (rt) {
  rt = rt.require('./runtime/runtime-ports').bindRuntimePorts(rt, 'travel')
  // What safety/threat-policy.js `battleReady` reads for the travel guard: the worn pieces and the carried items, by name.
  // From the received state, not `working()`: that one builds its threat fields by asking battleReady, which asked this,
  // which asked `working()` again, to the depth of the stack, once a second (「処理の停止 1568ms」, live 2026-12-01 03:41 JST).
  rt.host.shared.battleKit = () => ({ worn: rt.armor.snapshot().worn, items: rt.raw().inventory?.items ?? [] })
  let longTravel = null
  let playerCrafting = null
  const playerTravelCrafting = () => playerCrafting ??= rt.require('./travel/player-travel-crafting').createPlayerTravelCrafting(rt)
  const { createTravelStorage, travelScope, resumable } = rt.require('./travel/travel-storage')
  const scope = () => travelScope(rt.raw(), rt.host.meta?.startGame?.seed)
  const storage = createTravelStorage({
    root: rt.require('node:path').resolve(rt.__dirname ?? '.', '..'), scope,
    // Without a verified seed, observations are valid only for this connection and dimension.
    session: () => {
      const s = rt.raw()
      return JSON.stringify([s.connectionId, s.profile, String(s.realm?.id), s.dimension])
    },
    warn: message => rt.host.log('長距離移動: ' + message, { level: 'WARN', category: 'system' })
  })
  const trailFile = () => rt.require('node:path').resolve(rt.__dirname, '..', '.local', 'long-travel', 'trails.json')
  // Received overworld clock only (sync_world_clocks, else set_time).
  function travelClock () {
    const clock = Object.values(rt.host.shared.worldClocks ?? {}).find(c => c?.name === 'minecraft:overworld' && c.source === 'server_sync_world_clocks' && Number.isSafeInteger(c.time))
    if (clock) return { time: clock.time, source: clock.source }
    const fallback = rt.host.shared.worldTime
    return rt.raw().dimension === 'overworld' && fallback?.source === 'server_set_time' && Number.isSafeInteger(fallback.ticks) ? { time: fallback.ticks, source: fallback.source } : { time: null, source: 'unknown' }
  }
  // Night stop (coordinator 2026-11-14: the day/night cycle is expected to run):
  // at dusk dig a three-deep pit at the feet by the ordinary mining, cover it
  // with an ordinary placement and wait for morning; each step is confirmed by
  // received terrain. In the morning the cover is mined and the trip climbs out
  // by its covered-start route (carved steps).
  async function travelNightPit (signal) {
    const NS = rt.require('./travel/night-stop')
    const cancelled = () => signal?.aborted || rt.disposed || rt.disposing
    if (cancelled()) return { ok: false, reason: 'LONG_TRAVEL_CANCELLED' }
    const sleep = ms => new Promise(r => setTimeout(r, ms))
    const wait = async (fn, ms) => { const until = Date.now() + ms; while (Date.now() < until) { if (cancelled()) return false; if (fn()) return true; await sleep(200) } return fn() }
    const feet = () => { const p = rt.working().position; return p ? { x: p.x, y: p.y - 1.62, z: p.z } : null }
    const getBlock = (x, y, z) => rt.host.world.getBlock(x, y, z)
    const PT = rt.require('./travel/pit-tool')
    let plan = NS.planPit(getBlock, feet())
    // A head cell that is not air takes no pit (travel/pit-tool.js `headClear`): a site a few steps off is looked for.
    if (plan.ready && !PT.headClear(getBlock, plan.cover)) plan = { ready: false, reason: 'HEAD_BLOCKED' }
    // Not under the feet: the nearest cell a few steps off where it plans, walked to first (travel/night-site.js).
    if (!plan.ready) {
      const NSite = rt.require('./travel/night-site'), here = feet(), opts = { allowWater: false, allowLowHealth: true, maxDistance: 8 }
      const site = await NSite.walkToSite({ sites: NSite.pitSites(getBlock, here), feet, cancelled, sleep,
        preview: t => { rt.motionOrigin = rt.working(); return rt.movement?.preview(t, opts) },
        start: t => { rt.requireIdle({ inventoryRequired: false }); rt.startMotion('navigation', t, opts) },
        moving: () => ['moving', 'settling'].includes(rt.movement?.snapshot?.()?.phase) })
      if (site) {
        rt.host.log(`夜の穴: 足元に掘れないため（${plan.reason}${plan.name ? `:${plan.name}` : ''}）、${Math.round(Math.hypot(site.x - here.x, site.z - here.z))} マス先の (${Math.floor(site.x)}, ${site.y}, ${Math.floor(site.z)}) へ移って掘ります`)
        plan = NS.planPit(getBlock, feet())
      }
    }
    if (!plan.ready) return { ok: false, reason: plan.reason + (plan.name ? `:${plan.name}` : '') }
    const isAir = c => { const b = rt.host.world.getBlock(c.x, c.y, c.z); return b?.known === true && /^minecraft:(?:air|cave_air)$/.test(b.name ?? '') }
    const items = () => rt.working().inventory?.items ?? []
    // The pickaxe for each rock cell goes into the hand first (travel/pit-tool.js); with none, nothing is dug.
    const nameAt = c => rt.host.world.getBlock(c.x, c.y, c.z)?.name
    const lacking = PT.unmined(items(), plan.dig.filter(c => !isAir(c)).map(nameAt))
    if (lacking) return { ok: false, reason: `NO_WORKING_PICKAXE:${lacking}` }
    // A plant, leaf litter or a snow layer at the feet goes first, by hand (travel/pit-tool.js `clearStand`).
    const stand = await PT.clearStand(plan.cover, { getBlock, start: cells => rt.operations.mining.start(cells), sleep })
    if (!stand.ok) return { ok: false, reason: stand.reason }
    for (const cell of plan.dig) {
      if (cancelled()) return { ok: false, reason: 'LONG_TRAVEL_CANCELLED' }
      if (!isAir(cell)) {
        const hand = await PT.holdPitTool({ name: nameAt(cell), items: items(), hand: rt.working().heldItem, equip: slot => rt.operations.inventory.equip(slot), sleep })
        if (cancelled()) return { ok: false, reason: 'LONG_TRAVEL_CANCELLED' }
        if (!hand.ok) return { ok: false, reason: hand.reason }
        rt.host.shared.travelDownUntil = Date.now() + 40000
        const ground = getBlock(cell.x, cell.y, cell.z)
        const snow = ground?.known && ground.name === 'minecraft:snow'
          ? { expectedName: ground.name, expectedRuntimeId: ground.runtimeId } : {}
        try { rt.operations.mining.start([{ ...cell, accessPreparation: 'travel_down', ...snow }]) } catch (error) {
          return { ok: false, beforeDig: cell === plan.dig[0], reason: `DIG_REFUSED:${String(error.message ?? error).slice(0, 60)}` }
        }
        if (!(await wait(() => isAir(cell), 35000))) return { ok: false, reason: 'DIG_UNCONFIRMED' }
      }
      if (!(await wait(() => { const f = feet(); return !!f && f.y <= cell.y + 0.05 }, 5000))) return { ok: false, reason: 'FALL_UNCONFIRMED' }
    }
    const item = await NS.coverItem({
      inventory: () => rt.working().inventory, equip: slot => rt.operations.inventory.equip(slot), sleep,
      cancelled: () => cancelled() || !NS.inPit(plan.cover, feet())
    })
    if (!item) return { ok: false, reason: 'COVER_NOT_IN_HOTBAR' }
    if (cancelled()) return { ok: false, reason: 'LONG_TRAVEL_CANCELLED' }
    return NS.closePit({ plan, item, getBlock: (x, y, z) => rt.host.world.getBlock(x, y, z),
      inventory: () => rt.working().inventory, interactions: rt.operations.interactions, cancelled })
  }
  // Getting down from a canopy during long travel (coordinator 2026-11-14,
  // choice A): only the leaves directly under the feet are broken by the
  // ordinary mining; nothing is picked up on purpose. The spot is chosen on
  // received terrain: every cell down to received solid ground, and the fall
  // damage (each air run minus three) leaves at least six health.
  async function travelHoldTool (blockName) {
    const soft = /dirt|grass_block|gravel|sand|clay|snow|mud|podzol|mycelium|farmland|soul_soil/.test(String(blockName ?? ''))
    const kind = soft ? 'shovel' : 'pickaxe'
    const tier = n => ['wooden', 'golden', 'stone', 'iron', 'diamond', 'netherite'].findIndex(t => n.startsWith(`minecraft:${t}_`))
    const items = rt.working().inventory?.items ?? []
    const tool = items.filter(i => i.count > 0 && i.slot < 36 && new RegExp(`_${kind}$`).test(i.name ?? '')).sort((a, b) => tier(b.name) - tier(a.name))[0]
    if (!tool) return false
    if (rt.working().heldItem?.name === tool.name) return true
    await rt.inventory.equipForMining(tool.slot)
    return true
  }
  async function travelLeafEscape (signal) {
    const sleep = ms => new Promise(r => setTimeout(r, ms))
    const feetOf = () => { const q = rt.working().position; return q ? { x: q.x, y: q.y - 1.62, z: q.z } : null }
    const at = (x, y, z) => rt.host.world.getBlock(x, y, z)
    const leaf = b => b?.known === true && /leaves$/.test(b.name ?? '')
    const f0 = feetOf(); if (!f0) return { attempted: false }
    // Live 14:09: after one leaf the bot landed on a branch (log) over a ravine;
    // a canopy branch counts as canopy too (only leaves are ever broken).
    // Every block under the 0.6-wide footprint (live 14:17: the bot stood on the
    // leaf next to its own column).
    const canopyBlock = b => leaf(b) || b?.known === true && /_log$/.test(b.name ?? '')
    const under = []
    for (const ox of [-0.3, 0.3]) for (const oz of [-0.3, 0.3]) { const b = at(Math.floor(f0.x + ox), Math.round(f0.y) - 1, Math.floor(f0.z + oz)); if (b?.boundingBox === 'block' || b?.known !== true) under.push(b) }
    if (!under.length || !under.every(canopyBlock)) return { attempted: false }
    const descent = (x, sy, z) => {
      let damage = 0, run = 0
      for (let y = sy - 1; y >= sy - 30; y--) {
        const b = at(x, y, z)
        if (b?.known !== true) return null
        if (leaf(b)) { damage += Math.max(0, run - 3); run = 0; continue }
        if (/^minecraft:(?:air|cave_air)$/.test(b.name ?? '') || b.boundingBox === 'empty' && !/water|lava|fire/.test(b.name ?? '')) { run++; continue }
        if (b.boundingBox !== 'block' || /water|lava|fire|magma|cactus|powder_snow|_log$/.test(b.name ?? '')) return null // a branch is not ground (live 14:13)
        return { damage: damage + Math.max(0, run - 3), ground: y }
      }
      return null
    }
    const health = rt.working().health ?? 0
    const cands = []
    for (let dx = -6; dx <= 6; dx++) for (let dz = -6; dz <= 6; dz++) {
      const x = Math.floor(f0.x) + dx, z = Math.floor(f0.z) + dz
      for (const sy of [Math.round(f0.y), Math.round(f0.y) - 1, Math.round(f0.y) + 1, Math.round(f0.y) - 2, Math.round(f0.y) + 2]) {
        if (!leaf(at(x, sy - 1, z)) || at(x, sy, z)?.boundingBox !== 'empty' || at(x, sy + 1, z)?.boundingBox !== 'empty') continue
        const d = descent(x, sy, z)
        if (d && health - d.damage >= 6) cands.push({ x, y: sy, z, ...d, dist: Math.hypot(dx, dz) })
      }
    }
    cands.sort((a, b) => a.damage - b.damage || a.dist - b.dist)
    if (!cands.length) return { attempted: true, ok: false, reason: '受信した地面まで安全に降りられる場所がありません' }
    for (const c of cands.slice(0, 8)) {
      if (signal?.aborted) return { attempted: true, ok: false, reason: 'cancelled' }
      const here = feetOf()
      if (Math.floor(here.x) !== c.x || Math.floor(here.z) !== c.z || Math.round(here.y) !== c.y) {
        const t = { x: c.x + 0.5, y: c.y, z: c.z + 0.5 }, opts = { allowWater: false, allowLowHealth: true, maxDistance: 16 }
        let pv = null; try { rt.motionOrigin = rt.working(); pv = rt.movement?.preview(t, opts) } catch {}
        if (pv?.ready !== true) continue
        try { rt.requireIdle({ inventoryRequired: false }); rt.startMotion('navigation', t, opts) } catch { continue }
        const until = Date.now() + 20000
        while (Date.now() < until) { const m = rt.movement?.snapshot() ?? {}; if (!['moving', 'settling'].includes(m.phase)) break; await sleep(200) }
        const f = feetOf(); if (!f || Math.floor(f.x) !== c.x || Math.floor(f.z) !== c.z) continue
      }
      rt.host.log(`長距離移動: 葉の上から降ります (${c.x},${c.y},${c.z}) 地面 y${c.ground}・落下の見込み ${c.damage}`)
      for (let i = 0; i < 30 && !signal?.aborted; i++) {
        const f = feetOf(); if (!f) return { attempted: true, ok: false, reason: '位置が不明' }
        const cell = { x: Math.floor(f.x), y: Math.round(f.y) - 1, z: Math.floor(f.z) }
        if (!leaf(at(cell.x, cell.y, cell.z))) return { attempted: true, ok: true }
        rt.host.shared.travelDownUntil = Date.now() + 40000
        try { rt.operations.mining.start([{ ...cell, accessPreparation: 'travel_down' }]) } catch (error) { return { attempted: true, ok: false, reason: `葉を壊せません: ${String(error.message ?? error).slice(0, 80)}` } }
        const until = Date.now() + 15000
        while (Date.now() < until && leaf(at(cell.x, cell.y, cell.z))) await sleep(150)
        if (leaf(at(cell.x, cell.y, cell.z))) return { attempted: true, ok: false, reason: '葉の採掘を確認できません' }
        // Wait for the received position to settle after the fall.
        let last = null, still = 0
        for (let k = 0; k < 40 && still < 4; k++) { await sleep(150); const q = feetOf(); if (q && last && Math.abs(q.y - last.y) < 0.01) still++; else still = 0; last = q }
      }
      return { attempted: true, ok: false, reason: '降り切れませんでした' }
    }
    // No descent spot is reachable in one walk (live 14:11, a leaf pocket on a
    // branch): take one accepted step on the canopy toward the best spot; the
    // next pass tries again from there.
    const best = cands[0], here = feetOf()
    const steps = []
    for (let dx = -2; dx <= 2; dx++) for (let dz = -2; dz <= 2; dz++) for (const dy of [0, 1, -1, 2]) {
      const x = Math.floor(here.x) + dx, z = Math.floor(here.z) + dz, y = Math.round(here.y) + dy
      if (!dx && !dz) continue
      const floor = at(x, y - 1, z)
      if (!(leaf(floor) || floor?.known === true && /_log$/.test(floor.name ?? '')) || at(x, y, z)?.boundingBox !== 'empty' || at(x, y + 1, z)?.boundingBox !== 'empty') continue
      const gain = Math.hypot(best.x - Math.floor(here.x), best.z - Math.floor(here.z)) - Math.hypot(best.x - x, best.z - z)
      if (gain > 0.5) steps.push({ x, y, z, gain })
    }
    steps.sort((a, b) => b.gain - a.gain)
    for (const st of steps.slice(0, 10)) {
      const t = { x: st.x + 0.5, y: st.y, z: st.z + 0.5 }, opts = { allowWater: false, allowLowHealth: true, maxDistance: 16 }
      let pv = null; try { rt.motionOrigin = rt.working(); pv = rt.movement?.preview(t, opts) } catch {}
      if (pv?.ready !== true) continue
      try { rt.requireIdle({ inventoryRequired: false }); rt.startMotion('navigation', t, opts) } catch { continue }
      const until = Date.now() + 10000
      while (Date.now() < until) { const m = rt.movement?.snapshot() ?? {}; if (!['moving', 'settling'].includes(m.phase)) break; await sleep(200) }
      return { attempted: true, ok: false, reason: `葉の上を降りる場所 (${best.x},${best.z}) へ1歩進みました` }
    }
    return { attempted: true, ok: false, reason: '降りる場所へ歩けません' }
  }
  const RELAY_WINDOW_MS = 120000
  let lastBeforeLegReconciled = null, relayVisits = null, contradicted = null
  // A new raw position or a different trip/life ends the short observation window.
  // These are independently witnessed origins, never arrivals or saved progress.
  const relayScope = st => JSON.stringify([st.profile, st.realm?.id, st.dimension, st.connectionId, st.startedAt,
    st.runtimeEntityId, typeof rt.actualLifeId === 'function' ? rt.actualLifeId() : st.lifecycle?.deathId, st.rawServerPositionUpdatedAt])
  // Allow for the 0.3 m witness volume and rounding within the 1.2 m relay tolerance.
  const sameVisit = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) < 0.85
  function repeatedRelay (signal) {
    if (!relayVisits || relayVisits.signal !== signal || relayVisits.points.length !== 4) return null
    const st = rt.quarryState()
    if (relayScope(st) !== relayVisits.scope || !st.position) return null
    const feet = { ...st.position, y: st.position.y - 1.62 }
    const [a, b, c, d] = relayVisits.points
    const now = Date.now()
    if (now < d.at || now - a.at > RELAY_WINDOW_MS) return null
    return sameVisit(a, c) && sameVisit(b, d) && sameVisit(d, feet) && Math.hypot(c.x - d.x, c.z - d.z) >= 3 ? c : null
  }
  async function travelBeforeLeg (signal) {
    signal?.throwIfAborted()
    if (typeof rt.reconcilePlanningOrigin === 'function') {
      const st = rt.quarryState?.()
      const key = st ? JSON.stringify([st.connectionId, st.dimension, st.position?.x?.toFixed?.(2), st.position?.y?.toFixed?.(2), st.position?.z?.toFixed?.(2), st.rawServerPosition?.x?.toFixed?.(2), st.rawServerPosition?.y?.toFixed?.(2), st.rawServerPosition?.z?.toFixed?.(2)]) : null
      const nowMs = Date.now()
      if (!key || !lastBeforeLegReconciled || lastBeforeLegReconciled.key !== key || nowMs - lastBeforeLegReconciled.at >= 10000) {
        try {
          const scope = st && relayScope(st)
          const rec = await rt.reconcilePlanningOrigin()
          // A positive witness disjoint from the old packet vetoes that packet
          // for arrival. It does not promote the working pose to a new packet.
          if (!signal?.aborted && st?.rawServerPositionUpdatedAt != null && st.positionSource === 'client_prediction' &&
              rec?.workingOk === true && rec.receivedOk === false && rec.apart > 0.61 && scope === relayScope(rt.quarryState())) contradicted = scope
          if (signal && !signal.aborted && st?.rawServerPositionUpdatedAt != null && st.positionSource === 'client_prediction' &&
              rec?.workingOk === true && rec.receivedOk === false && rec.stale === true && rec.working && scope === relayScope(rt.quarryState())) {
            if (relayVisits?.signal !== signal || relayVisits.scope !== scope) relayVisits = { signal, scope, points: [] }
            const points = relayVisits.points
            while (points.length && (nowMs < points.at(-1).at || nowMs - points[0].at > RELAY_WINDOW_MS)) points.shift()
            if (!points.length || !sameVisit(points.at(-1), rec.working)) points.push({ ...rec.working, at: nowMs })
            if (points.length > 4) points.shift()
          } else relayVisits = null
          lastBeforeLegReconciled = rec?.workingOk === true && key ? { key, at: Date.now() } : null
        } catch { relayVisits = null }
      }
    }
    const NS = rt.require('./travel/night-stop')
    signal?.throwIfAborted()
    const night = rt.host.shared.travelNight ??= { cover: null, pitTried: 0 }
    const phase = NS.dayPhase(travelClock())
    if (!phase.known) return { hold: true, phase: 'clock_wait', message: '時刻を受信していないため、受信を待ちます', waitMs: 2000 }
    // A pit the Bot is no longer in (a death, a fall: the feet out of its lid's column, travel/night-stop.js `inPit`) is
    // only forgotten. Kept, its hold stood in the open for the night, and the morning mined a lid out of reach.
    const eye = rt.working().position, feetNow = eye ? { x: eye.x, y: eye.y - 1.62, z: eye.z } : null
    if (night.cover && feetNow && !NS.inPit(night.cover, feetNow)) {
      rt.host.log(`長距離移動: 夜の穴 (${night.cover.x}, ${night.cover.y}, ${night.cover.z}) の外にいるため、その穴の記録を片付けます`)
      Object.assign(night, { cover: null, reason: null, owner: null, pitTried: 0 })
    }
    // Resting (live 18:24: skeleton hits piled up to 1 HP and a creeper finished
    // it): below half health with hunger 18 or more the bot heals in the covered
    // pit and leaves it at 18 health (or by night's end when the pit is a night pit).
    const hpNow = rt.working().health ?? 20, hv0 = rt.host.shared.vitals?.hunger, hunger0 = Number.isFinite(hv0) ? hv0 : Number.isFinite(hv0?.value) ? hv0.value : null
    // A rest pit at dusk simply becomes the night pit.
    if (night.cover && night.reason === 'rest' && phase.shelter) night.reason = 'night'
    const resting = night.reason === 'rest'
    if (night.cover && resting && (hpNow >= 18 || hunger0 !== null && hunger0 < 18)) phase.resume = true
    if (night.cover && resting && !phase.resume) return { hold: true, phase: 'rest', message: `体力回復のため穴の中で待ちます（HP ${Math.round(hpNow)}）`, waitMs: 5000 }
    if (!night.cover && !phase.shelter && hpNow < 10 && hunger0 !== null && hunger0 >= 18 && Date.now() - (night.restTriedAt ?? 0) > 60000) {
      night.restTriedAt = Date.now()
      const r = await travelNightPit(signal)
      if (r.ok) { night.cover = r.cover; night.reason = 'rest'; rt.host.log(`長距離移動: HP ${Math.round(hpNow)} のため、ふたをした穴で回復を待ちます`); return { hold: true, phase: 'rest', message: '体力回復のため穴の中で待ちます', waitMs: 5000 } }
    }
    if (phase.resume && night.cover) {
      const c = night.cover
      if (night.reason === 'night') {
        const danger = NS.exitThreat(c, rt.host.entities?.snapshot?.({ kind: 'all' })?.filter(a => a.hostile && a.dimension === 'overworld'),
          (x, y, z) => rt.host.world.getBlock(x, y, z), phase.dayTime)
        if (danger || (night.bypass?.lid === c && !rt.require('./modes/pit-bypass').clear((x, y, z) => rt.host.world.getBlock(x, y, z), c))) {
          const moved = await rt.host.shared.playerPitBypass?.(night, phase.dayTime, () => !!signal?.aborted)
          return { hold: true, phase: 'night', message: moved ? '横穴から別の出口へ向かっています。' : danger || '出口の頭上を確認します。', waitMs: 2000 }
        }
      }
      const air = () => { const v = rt.host.world.getBlock(c.x, c.y, c.z); return v?.known === true && /^minecraft:(?:air|cave_air)$/.test(v.name ?? '') }
      if (!air()) {
        // The lid may be cobblestone: its pickaxe into the hand, or by hand when there is none (travel/pit-tool.js `openLid`).
        const opened = await rt.require('./travel/pit-tool').openLid(c, { getBlock: (x, y, z) => rt.host.world.getBlock(x, y, z), items: () => rt.working().inventory?.items ?? [], hand: () => rt.working().heldItem, equip: slot => rt.operations.inventory.equip(slot), start: cells => rt.operations.mining.start(cells), cancelled: () => !!signal?.aborted })
        signal?.throwIfAborted()
        if (opened.refused) return { hold: true, phase: 'morning', message: `朝です。穴のふたを掘れません: ${opened.refused.slice(0, 60)}`, waitMs: 3000 }
        if (!opened.ok) return { hold: true, phase: 'morning', message: '朝です。ふたの採掘を確認できません', waitMs: 3000 }
      }
      rt.host.log(resting ? `長距離移動: 回復しました（HP ${Math.round(hpNow)}）。穴を出て移動を続けます` : `長距離移動: 朝になりました（時刻 ${phase.dayTime}）。穴を出て移動を続けます`)
      night.cover = null; night.pitTried = 0; night.reason = null
    }
    // The way home to the bed after dusk (travel/night-stop.js `homeward`): no night pit on the way.
    const homeward = NS.homeward(rt.host.shared)
    if (phase.shelter && !homeward) {
      // Near the house bed the trip ends here instead, whoever's it is, and the expedition's night step walks home to the
      // bed (shared.travelNightYield, modes/dragon-night.js `nightYield`): a trip of the starter jobs dug its own pit 7 m
      // from the bed and the night passed in it (live 2026-12-24 18:51:08-19:01:34 JST, (236, 117, 130)).
      let home = null
      try { home = night.cover ? null : rt.host.shared.travelNightYield?.() ?? null } catch { home = null }
      if (typeof home === 'string' && home) return { stop: true, code: 'LONG_TRAVEL_NIGHT_HOME', message: home }
      // Three tries in a row, then one a minute: the Bot is moved by fights and falls, and another place may take a pit
      // (after the third failure the whole night stood in the open, live 2026-12-24 07:11-09:15 JST).
      if (!night.cover && (night.pitTried < 3 || Date.now() - (night.pitTriedAt ?? 0) >= 60000)) {
        night.pitTried++; night.pitTriedAt = Date.now()
        const beforeDig = rt.working().position?.y
        const r = await travelNightPit(signal)
        // Do not dig another three blocks under a partially finished pit.
        if (!r.ok && rt.working().position?.y < beforeDig - 0.5) night.pitTried = 3
        if (r.ok) { night.cover = r.cover; night.reason = 'night' }
        else return { hold: true, phase: 'night', message: `夕方です（時刻 ${phase.dayTime}）。ここに夜の穴を作れません: ${r.reason}`, waitMs: 3000 }
      }
      return { hold: true, phase: 'night', message: night.cover ? `夜のため、ふたをした穴の中で朝まで待ちます（時刻 ${phase.dayTime}）` : `夜です（時刻 ${phase.dayTime}）。穴を作れなかったため、その場で朝まで待ちます`, waitMs: 5000 }
    }
    night.pitTried = 0
    // Food (2026-11-14): below hunger 18 natural healing stops; eat, or hunt
    // within 24 m by the food step of the preparation gatherer (no wood).
    const v = rt.host.shared.vitals?.hunger, hunger = Number.isFinite(v) ? v : Number.isFinite(v?.value) ? v.value : null
    // Between legs is the trip's safe point for armour (no enemy within 8 m,
    // inventory confirmed and the screen free).
    try { if (!rt.armorTask && rt.armor.preview() && rt.armorWorkFree() && !rt.armorThreatNear()) { const moves = await rt.armor.equipBest(); if (moves.some(m => m.serverConfirmed)) rt.host.log(`長距離移動: 装備を着けました（${moves.filter(m => m.serverConfirmed).map(m => m.name.replace('minecraft:', '')).join('・')}）`) } } catch {}
    // Shooters (live 16:22: a pillager shot the bot from 20 to 0 while the trip
    // kept trying legs): retreat out of range first.
    try { if (await travelShooterRetreat(signal)) return { hold: false } } catch {}
    // Low health with a nearby hostile (e.g. a drowned at 9-12m): combat holds back
    // and idle-safety is paused during travel, so NEARBY_THREAT can stall every leg
    // for minutes (live 2026-11-28 07:10-07:14 JST). Step away once.
    try {
      const hp = rt.working().health ?? 20
      const p = rt.working().position
      const nowMs = Date.now()
      if (hp < 12 && p && nowMs - (rt.host.shared.travelLowHpRetreatAt ?? 0) >= 6000) {
        const feet = { x: p.x, y: p.y - 1.62, z: p.z }
        const near = rt.allActors().filter(a => a?.hostile === true && a.alive !== false && a.position && Math.hypot(a.position.x - feet.x, a.position.z - feet.z) <= 12)
        if (near.length) {
          rt.host.shared.travelLowHpRetreatAt = nowMs
          if (await retreatStep(near, feet, { signal, low: true, label: `長距離移動: 低体力のため近くの敵（${near.map(a => String(a.entityType ?? a.name).replace('minecraft:', '')).join('・')}）から離れます` })) return { hold: false }
        }
      }
    } catch {}
    signal?.throwIfAborted()
    if (hunger !== null && hunger < 18 && !homeward) { try { await rt.operations.quarry.prepGather({ logs: 0, maxMs: 90000, signal }) } catch { signal?.throwIfAborted() } }
    signal?.throwIfAborted()
    // The boat was lost (coordinator 2026-11-14): within the preparation
    // allowance, with trees near, gather a few logs and craft a boat again.
    try { await travelRespawnBed(signal) } catch (error) { rt.host.log(`長距離移動: ベッドでのリスポーン地点の設定に失敗しました: ${String(error.message ?? error).slice(0, 100)}`) }
    signal?.throwIfAborted()
    try { await travelMakeBoat(signal) } catch (error) { if (!signal?.aborted && error?.code !== 'PLAYER_TRAVEL_CRAFT_INTERRUPTED') rt.host.log(`長距離移動: ボートを作れませんでした: ${String(error.message ?? error).slice(0, 100)}`) }
    return { hold: false, repeated: repeatedRelay(signal) }
  }
  // Retreat from shooters during long travel: a shooter within 20 m and a hit
  // in the last 5 s (or the shooter within 10 m) moves the bot 5-12 m straight
  // away by the ordinary movement (sprinting when hunger allows).
  function travelDangerZones () {
    const zones = storage.danger()
    for (const z of zones) if (/pillager|vindicator|evoker/.test(z.kind ?? '') && z.r < 120) z.r = 120
    return zones
  }
  // Inside a remembered danger zone (live 22:24: the fallback chunk moves and
  // relay points ignored the zones and walked the bot into one).
  function inDangerZone (x, z) { let goal = null; try { goal = longTravel?.status?.().destination ?? null } catch {} return rt.require('./travel/danger-zones').inZone(travelDangerZones(), x, z, goal) }
  function travelAddDangerZone (p, kind) {
    const zone = { x: Math.round(p.x), z: Math.round(p.z), r: /pillager|vindicator|evoker/.test(kind) ? 120 : 48, kind, at: new Date().toISOString() }
    if (storage.addDanger(zone)) rt.host.log(`長距離移動: 危険地帯を記録しました (${zone.x}, ${zone.z}) ${kind.replace('minecraft:', '')}・半径${zone.r}m`)
  }
  async function travelShooterRetreat (signal) {
    const SHOOT = rt.require('./safety/learning-health').SHOOTING
    const p = rt.working().position; if (!p) return false
    const feet = { x: p.x, y: p.y - 1.62, z: p.z }
    const sh = rt.require('./combat/trident-throwers').mark(rt.allActors()).filter(a => a?.hostile === true && a.alive !== false && a.position && SHOOT.test(String(a.entityType ?? a.name ?? '')) && (a.tridentThrower === true || !/drowned/.test(String(a.entityType ?? a.name ?? ''))) && Math.hypot(a.position.x - feet.x, a.position.z - feet.z) <= 20)
    if (!sh.length) return false
    const nearest = Math.min(...sh.map(a => Math.hypot(a.position.x - feet.x, a.position.z - feet.z)))
    const hurt = Date.now() - (rt.host.shared.travelLastDamageAt ?? 0) < 5000
    // Before the shooter's range (coordinator 2026-11-14): within 16 m, or hit.
    if (!hurt && nearest > 16) return false
    // Live 22:22: five skeletons at 1-2 m while the bot (diamond sword) kept trying
    // to walk away in water. Within 4 m an armed bot leaves it to combat.
    if (nearest < 4 && (rt.working().inventory?.items ?? []).some(i => /_sword$|_axe$/.test(i.name ?? ''))) return false
    if (rt.require('./travel/travel-shooters').playerArmedAndWell({ shared: rt.host.shared, health: rt.working().health, items: rt.working().inventory?.items, hurt })) return false
    const low = (rt.working().health ?? 20) < 10
    if (hurt) for (const a of sh.filter(o => Math.hypot(o.position.x - feet.x, o.position.z - feet.z) <= 24)) travelAddDangerZone(a.position, String(a.entityType ?? a.name ?? ''))
    return retreatStep(sh, feet, { signal, low, label: `長距離移動: 射撃する敵（${sh.map(a => String(a.entityType ?? a.name).replace('minecraft:', '')).join('・')}、${Math.round(nearest)}m）から離れます` })
  }
  // One step (5-12 m) straight away from the given enemies by the ordinary
  // movement, sprinting when hunger allows. With `low`, a spot none of them can
  // see (a solid received block on the line between eyes) is preferred.
  async function retreatStep (sh, feet, { signal = null, low = false, label = null } = {}) {
    const covered = t => sh.every(a => { const sx = a.position.x, sy = a.position.y + 1.5, sz = a.position.z, tx = t.x, ty = t.y + 1.6, tz = t.z, n = Math.ceil(Math.hypot(tx - sx, ty - sy, tz - sz) * 2); for (let i = 1; i < n; i++) { const f = i / n, b = rt.host.world.getBlock(Math.floor(sx + (tx - sx) * f), Math.floor(sy + (ty - sy) * f), Math.floor(sz + (tz - sz) * f)); if (b?.known === true && b.boundingBox === 'block') return true } return false })
    let ax = 0, az = 0
    for (const a of sh) { const dx = feet.x - a.position.x, dz = feet.z - a.position.z, d = Math.max(0.5, Math.hypot(dx, dz)); ax += dx / d; az += dz / d }
    const base = Math.atan2(az, ax)
    const v = rt.host.shared.vitals?.hunger, hunger = Number.isFinite(v) ? v : Number.isFinite(v?.value) ? v.value : 0
    const opts = { allowWater: true, allowLowHealth: true, maxDistance: 16, sprint: hunger > 6 }
    const until = Date.now() + 1500
    for (const d of [12, 8, 5]) for (const deg of [0, 30, -30, 60, -60, 90, -90]) {
      if (signal?.aborted || Date.now() > until) return false
      const ang = base + deg * Math.PI / 180
      const x = Math.floor(feet.x + Math.cos(ang) * d) + 0.5, z = Math.floor(feet.z + Math.sin(ang) * d) + 0.5
      for (const dy of [0, 1, -1, 2, -2]) {
        const t = { x, y: Math.round(feet.y) + dy, z }
        let pv = null; try { rt.motionOrigin = rt.working(); pv = rt.movement?.preview(t, opts) } catch {}
        await new Promise(resolve => setImmediate(resolve))
        if (pv?.ready !== true) continue
        if (low && !covered(t) && Date.now() < until - 700) continue
        // Whoever asked may have lost the input during the preview (control-owner.js): nothing is sent then.
        if (signal?.aborted) return false
        try { rt.requireIdle({ inventoryRequired: false }); rt.startMotion('navigation', t, opts) } catch { return false }
        if (label) rt.host.log(label)
        const stop = Date.now() + 8000
        while (Date.now() < stop) { const m = rt.movement?.snapshot() ?? {}; if (!['moving', 'settling'].includes(m.phase)) break; await new Promise(r => setTimeout(r, 200)) }
        return true
      }
    }
    return false
  }
  // Player mode's retreat when badly hurt: one such step away from every
  // hostile within 16 m. Returns false when no step could start.
  async function retreatFromHostiles (signal) {
    const p = rt.working().position; if (!p) return false
    const feet = { x: p.x, y: p.y - 1.62, z: p.z }
    const near = rt.allActors().filter(a => a?.hostile === true && a.alive !== false && a.position && Math.hypot(a.position.x - feet.x, a.position.z - feet.z) <= 16)
    return near.length ? retreatStep(near, feet, { signal }) : false
  }
  // Respawn point on a long trip (coordinator 2026-11-14: every death sent the
  // bot back to the world spawn, about 1,000 m). A bed is crafted from three
  // wool and planks, placed, used (a day use only sets the spawn point), the new
  // spawn point is confirmed by the server's set_spawn_position, and the bed is
  // mined back under this trip's own placement record. No command is used.
  function travelBedOwns (target, block) {
    const rec = rt.host.shared.travelBed
    if (!rec || target?.ownershipKey !== rec.key || block?.name !== 'minecraft:bed' || rec.life !== rt.actualLifeId()) return false
    return [rec.foot, rec.head].some(p => p && p.x === target.x && p.y === target.y && p.z === target.z)
  }
  async function mineTravelBed (foot, key, signal) {
    signal?.throwIfAborted()
    const isBed = p => rt.host.world.getBlock(p.x, p.y, p.z)?.name === 'minecraft:bed'
    rt.requireIdle({ inventoryRequired: false })
    rt.operations.mining.start([{ ...foot, accessPreparation: 'owned_bed', expectedName: 'minecraft:bed', ownershipKey: key }])
    const mineUntil = Date.now() + 15000
    while (!signal?.aborted && Date.now() < mineUntil && isBed(foot)) await new Promise(r => setTimeout(r, 200))
    signal?.throwIfAborted()
    if (!isBed(foot)) await rt.operations.quarry.pickupNear({ center: foot, radius: 5, maxMs: 15000, signal })
  }
  async function travelRespawnBed (signal) {
    signal?.throwIfAborted()
    const leftover = rt.require('./travel/travel-bed-leftover')
    try { await leftover.recoverLeftover({ shared: rt.host.shared, getBlock: (x, y, z) => rt.host.world.getBlock(x, y, z), mine: (foot, key) => mineTravelBed(foot, key, signal), log: m => rt.host.log(m) }) } catch {}
    signal?.throwIfAborted()
    if (leftover.houseOwnsSpawn(rt.host.shared)) return { ok: false, reason: 'PLAYER_HOUSE' }
    const items = () => rt.working().inventory?.items ?? []
    const st = rt.working(); if (!st.position) return { ok: false }
    const feet = { x: st.position.x, y: st.position.y - 1.62, z: st.position.z }
    const spawn = rt.host.shared.travelSpawn ?? { x: -8, z: 14 }
    if (Math.hypot(feet.x - spawn.x, feet.z - spawn.z) < 300) return { ok: false, reason: 'NEAR_SPAWN' }
    const memo = rt.host.shared.travelBedMemo ??= { lastTry: 0 }
    if (Date.now() - memo.lastTry < 120000) return { ok: false, reason: 'RECENT' }
    if (rt.nearestHostileDistance() < 16) return { ok: false, reason: 'HOSTILE_NEAR' }
    memo.lastTry = Date.now()
    const bed = () => items().find(i => i.name === 'minecraft:bed' && i.count > 0)
    const WOOL = /^minecraft:[a-z_]*wool$/
    const wool = () => items().filter(i => WOOL.test(i.name ?? '')).reduce((n, i) => n + i.count, 0)
    if (!bed()) {
      if (wool() < 3) { await rt.operations.quarry.prepGather({ logs: 0, wool: 3, maxMs: 120000, signal }); if (wool() < 3) return { ok: false, reason: 'NO_WOOL' } }
      if (rt.host.shared.botMode === 'player') {
        const made = await playerTravelCrafting().makeBed(signal)
        if (!made.ok || !bed()) return { ok: false, reason: 'BED_NOT_CRAFTED' }
      } else {
        const LOGS = /^minecraft:([a-z_]+)_log$/, PLANKS = /^minecraft:([a-z_]+)_planks$/
        const planks = () => items().filter(i => PLANKS.test(i.name ?? '')).reduce((n, i) => n + i.count, 0)
        const log = items().filter(i => LOGS.test(i.name ?? '')).sort((a, b) => b.count - a.count)[0]
        if (planks() < 7 && !log) return { ok: false, reason: 'NO_WOOD' }
        rt.host.log('長距離移動: ベッドを作ります')
        signal?.throwIfAborted()
        await rt.crafting.openInventory()
        try { signal?.throwIfAborted(); if (planks() < 7) await rt.crafting.craft(`minecraft:${LOGS.exec(log.name)[1]}_planks`, { times: Math.min(log.count, 2) }); signal?.throwIfAborted(); await rt.crafting.craft('minecraft:crafting_table', { times: 1 }) } finally { try { rt.crafting.closeContainer() } catch {} }
        const placed = await travelPlaceTable(signal)
        if (!placed) return { ok: false, reason: 'TABLE_NOT_PLACED' }
        await rt.interactions.openCraftingTable(placed)
        try { signal?.throwIfAborted(); await rt.crafting.craft('minecraft:bed', { times: 1 }) } finally { try { rt.crafting.closeContainer() } catch {} }
        if (!bed()) return { ok: false, reason: 'BED_NOT_CRAFTED' }
      }
    }
    signal?.throwIfAborted()
    // Place: a foot cell beside the bot with its head cell, both received air on solid ground.
    let item = bed(); if (item.slot > 8) { await rt.operations.inventory.equip(item.slot); item = items().find(i => i.name === 'minecraft:bed' && i.slot <= 8) }
    if (!item) return { ok: false, reason: 'BED_NOT_IN_HOTBAR' }
    const fx = Math.floor(feet.x), fy = Math.round(feet.y), fz = Math.floor(feet.z)
    let foot = null
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1], [2, 0], [0, 2], [-2, 0], [0, -2]]) {
      const pos = { x: fx + dx, y: fy, z: fz + dz }
      signal?.throwIfAborted()
      try { rt.requireIdle({ inventoryRequired: false }); await rt.interactions.placeBed({ position: pos, slot: item.slot }); foot = pos; break } catch {}
    }
    if (!foot) return { ok: false, reason: 'BED_NOT_PLACED' }
    const isBed = p => rt.host.world.getBlock(p.x, p.y, p.z)?.name === 'minecraft:bed'
    const head = [[1, 0], [-1, 0], [0, 1], [0, -1]].map(([dx, dz]) => ({ x: foot.x + dx, y: foot.y, z: foot.z + dz })).find(isBed) ?? null
    if (!isBed(foot)) return { ok: false, reason: 'BED_PLACEMENT_UNCONFIRMED' }
    rt.host.shared.travelBed = { key: `travel_bed:${Date.now()}`, foot, head, life: rt.actualLifeId() }
    signal?.throwIfAborted()
    const t0 = Date.now()
    try { rt.requireIdle({ inventoryRequired: false }); await rt.interactions.useBed(foot) } catch {}
    const until = Date.now() + 6000
    while (!signal?.aborted && Date.now() < until && !(rt.host.shared.lastSpawnSet?.at > t0)) await new Promise(r => setTimeout(r, 200))
    signal?.throwIfAborted()
    const set = rt.host.shared.lastSpawnSet
    const confirmed = set?.at > t0 && set.position && Math.hypot(set.position.x - foot.x, set.position.z - foot.z) <= 3
    if (confirmed) { rt.host.shared.travelSpawn = { x: foot.x, z: foot.z, at: new Date().toISOString() }; rt.host.log(`長距離移動: リスポーン地点を (${foot.x}, ${foot.y}, ${foot.z}) に設定しました（サーバーの通知で確認）`) }
    else rt.host.log(`長距離移動: ベッドに触れましたが、リスポーン地点の設定を確認できません${set?.at > t0 ? `（通知 ${JSON.stringify(set.position)}）` : ''}`)
    // Take the bed back under this trip's own placement record.
    try { if (rt.working().sleeping) await rt.interactions.wakeBed?.(foot) } catch {}
    try {
      await mineTravelBed(foot, rt.host.shared.travelBed.key, signal)
      if (!isBed(foot)) rt.host.shared.travelBed = null
    } catch (error) { rt.host.log(`長距離移動: ベッドを回収できません: ${String(error.message ?? error).slice(0, 80)}`) }
    rt.host.log(`長距離移動: ベッド${bed() ? 'を回収しました（受信した持ち物で確認）' : 'の回収を確認できません'}`)
    return { ok: confirmed, recovered: !!bed() }
  }
  async function travelPlaceTable (signal) {
    signal?.throwIfAborted()
    if (rt.host.shared.botMode === 'player') return playerTravelCrafting().placeTable(signal)
    const items = () => rt.working().inventory?.items ?? []
    let t = items().find(i => i.name === 'minecraft:crafting_table')
    if (!t) return null
    if (t.slot > 8) { await rt.operations.inventory.equip(t.slot); t = items().find(i => i.name === 'minecraft:crafting_table' && i.slot <= 8) }
    signal?.throwIfAborted()
    if (!t) return null
    const p = rt.working().position, fx = Math.floor(p.x), fy = Math.round(p.y - 1.62), fz = Math.floor(p.z)
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]]) {
      const pos = { x: fx + dx, y: fy, z: fz + dz }, at = rt.host.world.getBlock(pos.x, pos.y, pos.z), below = rt.host.world.getBlock(pos.x, pos.y - 1, pos.z)
      if (at?.known !== true || at.name !== 'minecraft:air' || below?.known !== true || below.boundingBox !== 'block') continue
      try { await rt.interactions.placeCraftingTable({ position: pos, slot: t.slot }); return pos } catch {}
    }
    return null
  }
  function travelShulkerOwns (target, block) {
    const rec = rt.host.shared.travelShulker
    if (!rec || target?.ownershipKey !== rec.key || rec.life !== rt.actualLifeId()) return false
    if (!(target.x === rec.position.x && target.y === rec.position.y && target.z === rec.position.z)) return false
    return !block || block.name === rec.name || /^minecraft:(?:air|cave_air)$/.test(block.name ?? '')
  }
  async function travelSupplyBoxTake ({ chest: home, chestSlot, boxName, take = [] } = {}) {
    if (rt.quarryJob?.holdsWork()) throw new Error('露天掘りの作業中です。')
    if (longTravel?.status?.().busy) throw new Error('長距離移動の途中です。')
    if (rt.armorThreatNear()) throw new Error('攻撃が届く敵が近くにいます。')
    const say = m => rt.host.log(`補給箱: ${m}`)
    const items = () => rt.working().inventory?.items ?? []
    const sleep = ms => new Promise(r => setTimeout(r, ms))
    const wait = async (fn, ms) => { const until = Date.now() + ms; while (Date.now() < until) { if (fn()) return true; await sleep(200) } return fn() }
    const isAir = p => { const b = rt.host.world.getBlock(p.x, p.y, p.z); return b?.known === true && /^minecraft:(?:air|cave_air)$/.test(b.name ?? '') }
    // 1. the box out of the home chest
    await rt.operations.chest.open(home)
    await rt.operations.chest.withdrawItem({ chestSlot, count: 1, expectedName: boxName })
    try { rt.crafting.closeContainer() } catch {}
    let box = items().find(i => i.name === boxName)
    if (!box) throw new Error('箱を持ち物で確認できません。')
    if (box.slot > 8) { await rt.operations.inventory.equip(box.slot); box = items().find(i => i.name === boxName && i.slot <= 8) }
    if (!box) throw new Error('箱をホットバーへ移せません。')
    // 2. place it beside the bot (not on the chest cells)
    const p = rt.working().position, fx = Math.floor(p.x), fy = Math.round(p.y - 1.62), fz = Math.floor(p.z)
    let at = null
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, 1], [1, -1], [-1, -1]]) {
      const pos = { x: fx + dx, y: fy, z: fz + dz }, below = rt.host.world.getBlock(pos.x, pos.y - 1, pos.z), above = rt.host.world.getBlock(pos.x, pos.y + 1, pos.z)
      if (!isAir(pos) || below?.known !== true || below.boundingBox !== 'block' || /chest|shulker/.test(below.name ?? '') || !isAir({ x: pos.x, y: pos.y + 1, z: pos.z }) || above?.known !== true) continue
      try { await rt.operations.interactions.placeBlock({ position: pos, slot: box.slot }); if (await wait(() => rt.host.world.getBlock(pos.x, pos.y, pos.z)?.name === boxName, 3000)) { at = pos; break } } catch {}
    }
    if (!at) throw new Error('箱を置けません（置いた箱を受信できません）。')
    rt.host.shared.travelShulker = { key: `travel_box:${Date.now()}`, position: at, name: boxName, life: rt.actualLifeId() }
    say(`${boxName.replace('minecraft:', '')} を (${at.x}, ${at.y}, ${at.z}) に置きました`)
    // 3. open it and take the items
    const got = {}
    await rt.operations.chest.open(at)
    const snap = rt.operations.chest.snapshot(), slots = Array.isArray(snap.slots) ? snap.slots : []
    for (const want of take) {
      let left = want.count
      for (const sl of slots.filter(s => s?.name === want.name && s.count > 0)) {
        if (left <= 0) break
        const n = Math.min(left, sl.count)
        try { await rt.operations.chest.withdrawItem({ chestSlot: sl.slot, count: n, expectedName: want.name }); left -= n; got[want.name] = (got[want.name] ?? 0) + n } catch (error) { say(`取り出せません: ${String(error.message ?? error).slice(0, 60)}`); break }
      }
    }
    try { rt.crafting.closeContainer() } catch {}
    // 4. break it under this placement's record and recover it
    rt.host.shared.travelShulkerHold = { operationId: rt.host.shared.travelShulker.key, stage: 'break_to_recover' }
    try {
      rt.operations.mining.start([{ ...at, accessPreparation: 'owned_shulker', expectedName: boxName, ownershipKey: rt.host.shared.travelShulker.key }])
      if (!(await wait(() => isAir(at), 20000))) throw new Error('箱の破壊を受信できません。')
      const before = items().filter(i => i.name === boxName).length
      for (let i = 0; i < 3 && items().filter(x => x.name === boxName).length <= before - 0 && !items().some(x => x.name === boxName); i++) await rt.operations.quarry.pickupNear({ center: at, radius: 4, maxMs: 10000 })
      if (!(await wait(() => items().some(x => x.name === boxName), 5000))) throw new Error('箱の回収を受信した持ち物で確認できません。')
    } finally { rt.host.shared.travelShulkerHold = null }
    // 5. back into the home chest
    await rt.operations.chest.open(home)
    const back = items().find(i => i.name === boxName)
    await rt.operations.chest.depositItem({ sourceSlot: back.slot, count: 1, chestSlot, expectedName: boxName })
    try { rt.crafting.closeContainer() } catch {}
    rt.host.shared.travelShulker = null
    say(`取り出したもの: ${Object.entries(got).map(([k, v]) => `${k.replace('minecraft:', '')}×${v}`).join('・') || 'なし'}。箱はチェストへ戻しました（受信した持ち物で確認）`)
    return { ok: true, got }
  }
  async function travelMakeBoat (signal) {
    signal?.throwIfAborted()
    if (!rt.require('./travel/travel-boat-wood').makesBoat(rt.host.shared)) return { ok: false, reason: 'BOAT_UNUSED' }
    const items = () => rt.working().inventory?.items ?? []
    if (items().some(i => /_boat$/.test(i.name ?? '') && i.count > 0)) return { ok: true, have: true }
    if (!rt.longTravelLogAllowance()) return { ok: false, reason: 'NO_ALLOWANCE' }
    const now = Date.now(), memo = rt.host.shared.travelBoatMemo ??= { lastTry: 0 }
    if (now - memo.lastTry < 300000) return { ok: false, reason: 'RECENT' }
    memo.lastTry = now
    const LOGS = /^minecraft:([a-z_]+)_log$/
    const logs = () => items().filter(i => LOGS.test(i.name ?? '')).reduce((n, i) => n + i.count, 0)
    if (logs() < 3 && rt.require('./travel/travel-boat-wood').gatherBoatLogs(rt.host.shared)) { await rt.operations.quarry.prepGather({ logs: 3, maxMs: 120000, signal }) }
    if (signal?.aborted || logs() < 3) return { ok: false, reason: 'NO_LOGS' }
    const log = items().filter(i => LOGS.test(i.name ?? '')).sort((a, b) => b.count - a.count)[0]
    const wood = LOGS.exec(log.name)[1]
    rt.host.log(`長距離移動: ボートを作ります（${wood}）`)
    await rt.crafting.openInventory()
    try { signal?.throwIfAborted(); await rt.crafting.craft(`minecraft:${wood}_planks`, { times: 3 }); signal?.throwIfAborted(); await rt.crafting.craft('minecraft:crafting_table', { times: 1 }) } finally { try { rt.crafting.closeContainer() } catch {} }
    const table = items().find(i => i.name === 'minecraft:crafting_table' && i.slot <= 8) ?? items().find(i => i.name === 'minecraft:crafting_table')
    if (!table) return { ok: false, reason: 'NO_TABLE' }
    signal?.throwIfAborted()
    if (table.slot > 8) await rt.operations.inventory.equip(table.slot)
    signal?.throwIfAborted()
    const t = items().find(i => i.name === 'minecraft:crafting_table' && i.slot <= 8)
    const p = rt.working().position, fx = Math.floor(p.x), fy = Math.round(p.y - 1.62), fz = Math.floor(p.z)
    let placed = null
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]]) {
      signal?.throwIfAborted()
      const pos = { x: fx + dx, y: fy, z: fz + dz }, at = rt.host.world.getBlock(pos.x, pos.y, pos.z), below = rt.host.world.getBlock(pos.x, pos.y - 1, pos.z)
      if (at?.known !== true || !/^minecraft:air$/.test(at.name ?? '') || below?.known !== true || below.boundingBox !== 'block') continue
      try { await rt.interactions.placeCraftingTable({ position: pos, slot: t.slot }); placed = pos; break } catch {}
    }
    signal?.throwIfAborted()
    if (!placed) return { ok: false, reason: 'TABLE_NOT_PLACED' }
    await rt.interactions.openCraftingTable(placed)
    try { signal?.throwIfAborted(); await rt.crafting.craft(`minecraft:${wood}_boat`, { times: 1 }) } finally { try { rt.crafting.closeContainer() } catch {} }
    const ok = items().some(i => /_boat$/.test(i.name ?? '') && i.count > 0)
    rt.host.log(`長距離移動: ボート${ok ? 'を作りました（受信した持ち物で確認）' : 'を確認できません'}`)
    return { ok }
  }
  // Reconnect may use only a fresh, scoped moving checkpoint. A hot reload
  // hands over the full destination and progress without granting cancellation rights.
  let travelFileChecked = false
  const travelResumeTimer = setInterval(async () => {
    if (rt.disposed || rt.disposing) { clearInterval(travelResumeTimer); return }
    if (rt.raw().phase !== 'spawned' || rt.quarryJob?.holdsWork() || longTravel?.status?.().busy) return
    const shared = rt.host.shared, generation = shared.travelStopSequence
    if (!shared.longTravelResume && !travelFileChecked) {
      if (!process.env.NODE_TEST_CONTEXT && !shared.quarryRestoreDisabled && !scope()) return
      travelFileChecked = true
      if (!process.env.NODE_TEST_CONTEXT && !shared.quarryRestoreDisabled && scope()) {
        const doc = await storage.load(scope())
        if (rt.disposed || rt.disposing || generation !== shared.travelStopSequence || shared.longTravelResume || longTravel?.status?.().busy) return
        if (doc) shared.longTravelResume = { destination: doc.destination, doc, at: Date.now() }
      }
    }
    if (rt.host.shared.longTravelResume && !rt.require('./travel/travel-resume').resumeTrip(rt.host.shared)) rt.host.shared.longTravelResume = null
    const r = rt.host.shared.longTravelResume
    if (!r) { if (travelFileChecked) clearInterval(travelResumeTimer); return }
    if (Date.now() - r.at > 600000 || !resumable(r.doc, scope(), r.destination)) { shared.longTravelResume = null; clearInterval(travelResumeTimer); return }
    if (rt.raw().phase !== 'spawned' || rt.quarryJob?.holdsWork() || longTravel?.status?.().busy) return
    shared.longTravelResume = null
    clearInterval(travelResumeTimer)
    try {
      await rt.operations.quarry.travelTo({ destination: r.destination }, { handoff: r.doc, aborted: () => generation !== shared.travelStopSequence || shared.playerWanted === true })
      rt.host.log(`長距離移動: 移動を再開しました（目的地 ${r.destination.x}, ${r.destination.z}）`)
    } catch (error) { rt.host.log(`長距離移動: 再開に失敗しました: ${String(error.message ?? error).slice(0, 100)}`) }
  }, 2000)
  async function retireTravel () {
    clearInterval(travelResumeTimer)
    const t = longTravel?.status()
    if (t?.busy && t.destination && !t.cancelling && t.scope && t.scope === scope() && t.phase !== 'arrived' && t.phase !== 'stopped') {
      const doc = { destination: t.destination, scope: t.scope, startedAt: t.startedAt, legs: t.legs, timing: t.timing, phase: 'moving', savedAt: new Date().toISOString() }
      rt.host.shared.longTravelResume = { destination: t.destination, doc, at: Date.now() }
    }
    await longTravel?.cancel('RELOAD')
    await storage.drain()
  }
  travelResumeTimer.unref?.() // never keeps a process (or a test) alive
  rt.initialization?.onFailure(() => clearInterval(travelResumeTimer))
  function ensureLongTravel () {
    if (longTravel) return longTravel
    longTravel = rt.require('./travel/long-travel').createLongTravel({
      getState: rt.quarryState,
      getConfirmedState: rt.raw,
      generation: () => rt.host.shared.loadoutGeneration,
      rawContradicted: (state, raw) => contradicted !== null && contradicted === relayScope({ ...state, rawServerPositionUpdatedAt: raw.positionUpdatedAt }),
      // One line per pass (coordinator 2026-11-14: measure distance per hour and where the time goes).
      // Trails of arrived trips, walked again by the next trip between the same places (travel/travel-trail.js).
      trail: rt.require('./travel/travel-trail').createTravelTrail({
        load: () => { if (process.env.NODE_TEST_CONTEXT) return []; try { const doc = JSON.parse(rt.require('node:fs').readFileSync(trailFile(), 'utf8')); return doc?.realmId === String(rt.raw().realm?.id ?? '') ? doc.trails : [] } catch { return [] } },
        store: trails => { if (process.env.NODE_TEST_CONTEXT) return; const fsp = rt.require('node:fs/promises'), file = trailFile(); fsp.mkdir(rt.require('node:path').dirname(file), { recursive: true }).then(() => fsp.writeFile(file + '.tmp', JSON.stringify({ realmId: String(rt.raw().realm?.id ?? ''), trails }))).then(() => fsp.rename(file + '.tmp', file)).catch(() => {}) },
        log: message => rt.host.log(`長距離移動: ${message}`)
      }),
      record: async entry => { const f = rt.require('node:path').resolve(rt.__dirname, '..', '.local', 'long-travel', 'legs.jsonl'); await rt.require('node:fs/promises').mkdir(rt.require('node:path').dirname(f), { recursive: true }); await rt.require('node:fs/promises').appendFile(f, JSON.stringify(entry) + '\n') },
      chunkTravel: { start: input => { const a = input?.area; if (a && Number.isFinite(a.x1) && Number.isFinite(a.z1)) { const cx = a.x1 * 16 + 8, cz = a.z1 * 16 + 8, p = rt.quarryState().position; if (inDangerZone(cx, cz) && !(p && inDangerZone(p.x, p.z))) throw Object.assign(new Error('危険地帯の中のチャンクへは移動しません'), { code: 'CHUNK_TRAVEL_DANGER_ZONE' }) } return ensureChunkTravel().start(input) }, status: () => ensureChunkTravel().status(), cancel: reason => rt.cancelChunkMovement(reason ?? 'LONG_TRAVEL') },
      // Only a read request; the chunk travel itself uses received terrain only.
      requestTerrain: async (area, { signal } = {}) => { const st = rt.quarryState(); const y = Math.floor((st.position?.y ?? 65) - 1.62); return rt.requestQuarryTerrain({ config: { target: { chunks: [{ x: area.x1, z: area.z1 }] } }, yTop: Math.min(300, y + 12), yBottom: Math.max(-60, y - 12) }, { signal }) },
      stopWhenBlocked: () => rt.require('./travel/travel-blocked').stopsWhenBlocked(rt.host.shared),
      // The play mode lends its dig/stack/bridge walk and its way up (modes/mode-runtime.js sets it while it plays).
      detour: (destination, options) => rt.host.shared.travelDetour?.(destination, options) ?? null,
      inventoryReady: () => { try { return rt.inventoryStore.missing().length === 0 } catch { return false } },
      // Arrival counts only under open sky (live 12:13: 'arrived' in a cave at y-33).
      onSurface: feet => rt.require('./travel/open-sky').openSky((x, y, z) => rt.host.world.getBlock(x, y, z), feet),
      // Point legs: a walkable received point toward the destination (distance,
      // angle and height samples), previewed by the ordinary movement planner.
      // Between legs (2026-11-14): the night stop by the received clock, then food.
      beforeLeg: async ({ signal } = {}) => travelBeforeLeg(signal),
      findPoint: (feet, destination, options) => rt.require('./runtime/travel-relay-planner').findTravelPoint(rt, { travelDangerZones, travelClock, inDangerZone, travelLeafEscape }, feet, destination, options),
      walkTo: async (target, { signal, relayId } = {}) => {
        const cancelled = () => signal?.aborted ? { ok: false, code: 'LONG_TRAVEL_CANCELLED' } : null
        if (cancelled()) return cancelled()
        try { rt.requireIdle({ inventoryRequired: false }) } catch (error) { return { ok: false, code: 'CHUNK_TRAVEL_BUSY', message: String(error.message ?? error).slice(0, 120) } }
        // Carved step (2026-11-14): each cell by the ordinary mining, confirmed
        // by received air, before stepping up.
        if (Array.isArray(target.dig) && target.dig.length) {
          for (const cell of target.dig) {
            if (cancelled()) return cancelled()
            const air = () => { const b = rt.host.world.getBlock(cell.x, cell.y, cell.z); return b?.known === true && /^minecraft:(?:air|cave_air)$/.test(b.name ?? '') }
            if (air()) continue
            rt.host.log(`長距離移動: 段を掘ります (${cell.x},${cell.y},${cell.z}) ${String(cell.name ?? '').replace('minecraft:', '')}`)
            // Live 14:35: stone was refused with the wooden pickaxe in the bag.
            // Hold the best received pickaxe (stone-like) or shovel (soft) first.
            try { await travelHoldTool(cell.name) } catch {}
            if (cancelled()) return cancelled()
            try { rt.operations.mining.start([{ x: cell.x, y: cell.y, z: cell.z, travelStep: true }]) } catch (error) { (rt.host.shared.longTravelBadCells ??= new Set()).add(`${cell.x},${cell.z}`); return { ok: false, code: 'DIG_START_FAILED', message: String(error.message ?? error).slice(0, 120) } }
            const until = Date.now() + 30000
            while (!air()) {
              if (signal?.aborted) { try { rt.operations.mining.stop?.('LONG_TRAVEL_CANCELLED') } catch {} return { ok: false, code: 'LONG_TRAVEL_CANCELLED' } }
              if (Date.now() > until) return { ok: false, code: 'DIG_TIMEOUT', message: `(${cell.x},${cell.y},${cell.z})` }
              await new Promise(resolve => setTimeout(resolve, 250))
            }
          }
          try { rt.requireIdle({ inventoryRequired: false }) } catch (error) { return { ok: false, code: 'CHUNK_TRAVEL_BUSY', message: String(error.message ?? error).slice(0, 120) } }
        }
        const startHealth = rt.working().health
        const observed = rt.raw()
        const initialStamp = observed.positionUpdatedAt
        const startFeet = observed.position
        const scopeOf = state => JSON.stringify([state.profile, state.realm?.id, state.dimension, state.connectionId, state.startedAt, state.runtimeEntityId, typeof rt.actualLifeId === 'function' ? rt.actualLifeId() : state.lifecycle?.deathId])
        const scope = scopeOf(observed)
        // Empty-handed: sprint out of range while hunger allows it (> 6).
        const v = rt.host.shared.vitals?.hunger, hunger = Number.isFinite(v) ? v : v?.value
        const sprint = rt.working().emptyHandedPrep === true && Number.isFinite(hunger) && hunger > 6
        if (cancelled()) return cancelled()
        try { rt.startMotion('navigation', { x: target.x, y: target.y, z: target.z }, { allowWater: true, allowLowHealth: true, maxDistance: target.waterExit ? 4 : 16, ...(target.waterExit ? { waterExit: true } : sprint ? { sprint: true } : {}) }) } catch (error) { return { ok: false, code: 'POINT_START_FAILED', message: String(error.message ?? error).slice(0, 120) } }
        const ownSerial = rt.portableMovementSerial
        const ownedMovement = rt.movement
        const until = Date.now() + 60000
        let awaitingUntil = null
        const awaiting = m => ['completed', 'idle', 'awaiting_server_confirmation'].includes(m.phase) && m.running !== true
        for (;;) {
          await new Promise(resolve => setTimeout(resolve, 200))
          const raw = rt.raw()
          const stillOwned = ownedMovement === rt.movement && ownSerial === rt.portableMovementSerial
          if (signal?.aborted) { if (stillOwned) { try { ownedMovement?.stop?.('LONG_TRAVEL_CANCELLED') } catch {} } return { ok: false, code: 'LONG_TRAVEL_CANCELLED' } }
          if (!stillOwned || scope !== scopeOf(raw) || raw.dead || raw.isDead || raw.spawnPending) return { ok: false, code: 'CHUNK_TRAVEL_CONTEXT_CHANGED' }
          const st = rt.working(), m = rt.movement?.snapshot() ?? {}
          if (st.health < startHealth && st.emptyHandedPrep !== true) { try { rt.movement?.stop?.('damage') } catch {} return { ok: false, code: 'CHUNK_TRAVEL_DAMAGED' } }
          if (rt.require('./travel/bad-cell-reason').badCellReason(m.phase, m.reason)) { const bad = rt.host.shared.longTravelBadCells ??= new Set(); bad.add(`${Math.floor(target.x)},${Math.floor(target.z)}`); if (bad.size > 2000) bad.delete(bad.values().next().value) }
          // A step refused for a threat counts toward the same wait (live 2026-12-07 14:09-14:19 JST: drowned on the shore,
          // 「Movement frame guard rejected the proposed input [threat]」 and the trip went nowhere for ten minutes).
          if (['failed', 'stopped', 'replan_required'].includes(m.phase) && /frame guard/.test(String(m.reason ?? '')) && /threat/.test(String(rt.host.shared.waterGuardWhy ?? m.reason ?? ''))) rt.noteTravelThreatWait?.(true)
          if (['failed', 'stopped', 'replan_required'].includes(m.phase)) return { ok: false, code: m.phase === 'replan_required' || /replan|correction|stalled|ticks were missed/i.test(String(m.reason ?? '')) ? 'POINT_REPLAN' : 'POINT_WALK_FAILED', message: `${String(m.reason ?? m.phase).slice(0, 120)}${/frame guard/.test(String(m.reason)) && rt.host.shared.waterGuardWhy ? ` [${rt.host.shared.waterGuardWhy}]` : ''}` }
          if (awaiting(m)) {
            // A sent frame only predicts arrival. Wait briefly for a new raw
            // pose instead of using the working snapshot for persistent progress.
            awaitingUntil ??= Math.min(until, Date.now() + 2000)
            const fresh = raw.positionUpdatedAt != null && raw.positionUpdatedAt !== initialStamp && raw.positionSource !== 'client_prediction'
            if (fresh && raw.position && Math.hypot(raw.position.x - target.x, raw.position.z - target.z) <= 1.2 && Math.abs(raw.position.y - 1.62 - target.y) <= 1.6 &&
                (!target.waterExit || rt.require('./movement/water-ledges').observedDryStand((...cell) => rt.host.world.getBlock(...cell), { ...raw.position, y: raw.position.y - 1.62 }))) {
              if (startFeet && Math.hypot(raw.position.x - startFeet.x, raw.position.z - startFeet.z) >= 3) rt.noteTravelThreatWait?.(false)
              return { ok: true }
            }
            if (Date.now() >= awaitingUntil) {
              // Sandbox-only: one scoped read-only server witness when the
              // ordinary coordinate packet never confirmed a settled relay.
              const fallback = { ok: false, code: 'POINT_REPLAN', message: '中継点への到着をサーバー位置で確認できません' }
              if (Date.now() + 1500 > until || typeof relayId !== 'string' || !relayId ||
                // Without commands (player mode, or a world with cheats off) the witness sends none: it is the settle
                // witness (server-position-verifier.js), the Bot standing still with no correction received. Only the
                // command witness stays sandbox-only. Live 2026-12-30 JST: 「中継点への到着をサーバー位置で確認できません」
                // 10-22 times an hour all day, every relay of a trip ending in a replan.
                (rt.require('./runtime/automatic-commands').automaticCommands(rt.host)
                  ? !process.env.BOT_RELAY_WITNESS_REALM_ID || process.env.BOT_RELAY_WITNESS_REALM_ID !== String(raw.realm?.id) : false) ||
                target.waterExit || target.dig?.length || typeof rt.controlLocation?.confirm !== 'function') return fallback
              const { observedScope } = rt.require('./movement/server-position-verifier')
              const rawScope = r => {
                const life = typeof rt.actualLifeId === 'function' ? rt.actualLifeId() : r.lifecycle?.deathId
                if (r.lifecycle?.deathId != null && r.lifecycle.deathId !== life) return null
                return observedScope({ ...r, lifecycle: { ...r.lifecycle, deathId: life } })
              }
              const { observedDryStand } = rt.require('./movement/water-ledges')
              const working = rt.quarryState(), observed = observedScope(working), generation = rt.host.shared.loadoutGeneration
              const radius = 0.2, feetOf = p => p && [p.x, p.y, p.z].every(Number.isFinite) ? { x: p.x, y: p.y - 1.62, z: p.z } : null
              const distance = (a, b) => a && b ? Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) : Infinity
              const nearTarget = p => p && Math.hypot(p.x - target.x, p.z - target.z) + radius <= 1.2 && Math.abs(p.y - target.y) + radius <= 1.6
              const dry = p => observedDryStand((...cell) => rt.host.world.getBlock(...cell), p)
              const feet = feetOf(working.position), beforeRequest = raw.positionUpdatedAt, began = Date.now()
              if (!observed || rawScope(raw) !== observed || !Number.isSafeInteger(generation) || generation < 0 ||
                !nearTarget(feet) || !dry(feet) || !startFeet || distance(feetOf(startFeet), feet) < 1.5) return fallback
              let receipt
              try { receipt = await rt.controlLocation.confirm(feet, { signal, operationId: relayId, radius }) } catch {}
              const afterRaw = rt.raw(), after = rt.quarryState(), afterFeet = feetOf(after.position)
              const owned = ownSerial === rt.portableMovementSerial && ownedMovement === rt.movement
              if (signal?.aborted) return { ok: false, code: 'LONG_TRAVEL_CANCELLED' }
              if (!owned || scopeOf(afterRaw) !== scope || rawScope(afterRaw) !== observed || observedScope(after) !== observed ||
                rt.host.shared.loadoutGeneration !== generation || !awaiting(rt.movement?.snapshot() ?? {})) return { ok: false, code: 'CHUNK_TRAVEL_CONTEXT_CHANGED' }
              if (after.health < startHealth && after.emptyHandedPrep !== true) return { ok: false, code: 'CHUNK_TRAVEL_DAMAGED' }
              // A raw correction during the query takes precedence. A later
              // response for the previous predicted pose cannot be promoted.
              if ((afterRaw.positionUpdatedAt !== beforeRequest && distance(feetOf(afterRaw.position), feet) > radius) ||
                receipt?.serverConfirmed !== true || receipt.kind !== 'server_position_volume' || receipt.scope !== observed || receipt.radius !== radius ||
                typeof receipt.requestId !== 'string' || !receipt.requestId || !Number.isFinite(receipt.receivedAt) ||
                receipt.receivedAt < began || receipt.receivedAt > Date.now() || receipt.receivedAt > until || distance(receipt.feet, feet) > 0.015 ||
                distance(afterFeet, feet) > 0.03 || !nearTarget(receipt.feet) || !dry(afterFeet)) return fallback
              return { ok: true, relayProof: { confirmed: true, source: 'server_position_volume', feet: receipt.feet, radius,
                scope: observed, generation, observedAt: receipt.receivedAt, operationId: relayId, requestId: receipt.requestId } }
            }
          }
          if (Date.now() > until) { try { rt.movement?.stop?.('timeout') } catch {} return { ok: false, code: 'POINT_WALK_TIMEOUT' } }
        }
      },
      save: storage.save,
      log: (message, options) => rt.host.log(message, options)
    })
    return longTravel
  }
  function ensureChunkTravel () {
    if (rt.chunkTravel) return rt.chunkTravel
    let planner = null
    let lastReconciled = null
    const secondaryLayerPhases = new Set()
    function noteSecondaryLayer (phase, error) {
      try {
        if (error?.message !== 'Waterlogged/secondary collision layers are unsupported' || secondaryLayerPhases.has(phase)) return
        secondaryLayerPhases.add(phase)
        rt.host.log(`チャンク経路の副衝突層診断: ${phase}`, { level: 'DEBUG', category: 'movement' })
      } catch { /* Diagnostics must not alter planning or its error. */ }
    }
    rt.chunkTravel = rt.createChunkTravel({ getState: rt.quarryState, getBlock: (x, y, z) => rt.host.world.getBlock(x, y, z),
      getMovement: () => rt.require('./travel/chunk-travel-errors').movementStatus(rt.movement?.snapshot(), rt.chunkMoveLease?.guardFailure),
      generation: () => rt.host.shared.loadoutGeneration, jobIdentity: rt.chunkMoveJobIdentity, log: message => rt.host.log(message),
      routePointAllowed: (point, medium) => planner?.validateRoutePoint(point, medium) === true,
      planningOptions: state => {
        const { chunkTravelAvoidance } = rt.require('./travel/chunk-travel-threats')
        let out = chunkTravelAvoidance({ state, attackExposure: rt.combatAttackExposure, escapePaused: rt.escapePaused?.() === true })
        if (out?.code === 'NEARBY_THREAT' && rt.noteTravelThreatWait?.(true) === true) out = chunkTravelAvoidance({ state, attackExposure: rt.combatAttackExposure, escapePaused: true })
        return out
      },
      planRoute: async (target, options) => {
        if (!rt.idlePhysics) return { ready: false, reason: '移動に必要な地形が未受信です。' }
        planner ??= rt.createNavigator({ world: rt.host.world, version: rt.host.meta.version, allowWater: true,
          physics: rt.idlePhysics.withWorld(rt.host.world, { allowWater: true }), planningDistanceLimit: 48 })
        const st = rt.quarryState?.()
        const key = st ? JSON.stringify([st.connectionId, st.dimension, st.position?.x?.toFixed?.(2), st.position?.y?.toFixed?.(2), st.position?.z?.toFixed?.(2), st.rawServerPosition?.x?.toFixed?.(2), st.rawServerPosition?.y?.toFixed?.(2), st.rawServerPosition?.z?.toFixed?.(2)]) : null
        const nowMs = Date.now()
        if (!key || !lastReconciled || lastReconciled.key !== key || nowMs - lastReconciled.at >= 10000) {
          const rec = await rt.reconcilePlanningOrigin()
          lastReconciled = rec?.workingOk === true && key ? { key, at: Date.now() } : null
        }
        let phase = 'origin'
        try {
          const origin = rt.require('./movement/move-origin').planningOrigin({ fromServer: state => planner.physics.fromServer(state), getState: rt.quarryState, discardPrediction: rt.discardWorkingPrediction })
          phase = 'search'
          const result = planner.planAsync(origin, target, { ...options, maxDistance: 48, maxExpanded: 5000 })
          void result.then(undefined, error => noteSecondaryLayer('search', error))
          return result
        } catch (error) {
          noteSecondaryLayer(phase, error)
          throw error
        }
      },
      previewMove: (target, options) => {
        rt.verifyChunkMoveLease(rt.chunkMoveLease?.id)
        rt.motionOrigin = rt.working()
        return rt.movement?.preview(target, { ...options, allowWater: true, sprint: false, allowLowHealth: true })
      },
      startMove: (target, options) => {
        const owner = rt.verifyChunkMoveLease(options.operationId)
        rt.controlLocation.invalidate()
        rt.chunkMoveDepth++
        try {
          const { operationId, ...native } = options
          owner.guardFailure = null
          // User decision 2026-11-13: a dashboard move runs at any health above zero.
          const result = rt.startMotion('navigation', target, { ...native, allowWater: true, sprint: false, allowLowHealth: true })
          owner.startedMovement = rt.movement; owner.startedSerial = rt.portableMovementSerial; owner.stopped = false
          return result
        } finally { rt.chunkMoveDepth-- }
      },
      stopMove: (id, reason) => rt.stopChunkMovement(id, reason),
      confirmPosition: (feet, options) => rt.controlLocation.confirm(feet, options),
      acquire: async (id, options) => {
        rt.requireIdle({ inventoryRequired: false, chunkMoveHandoff: true })
        const doc = rt.quarryJob?.document() ?? rt.host.shared.quarryDocument
        if (rt.chunkMoveLease || rt.resetHeld() || rt.manualChestStorage?.isBusy() || rt.manualShulkerTask || rt.armorTask || rt.manualArmorOwner || rt.quarryRestoreTask ||
          rt.autonomy.snapshot().running || rt.depotMission?.isBusy() || doc && (!['IDLE', 'PAUSED', 'FINISHED'].includes(doc.state) || doc.persistence?.status === 'failed' ||
          doc.state !== 'FINISHED' && (doc.portableStorage || doc.supplyRestock || doc.egress?.operationId && !doc.surfaceReturnedAt))) throw Object.assign(new Error('現在の作業を終了してからBotを移動させてください。'), { code: 'CHUNK_MOVE_NOT_IDLE' })
        rt.chunkMoveLease = { id, scope: options.scope, signal: options.signal, generation: rt.host.shared.loadoutGeneration, job: rt.chunkMoveJobIdentity(), startedMovement: null, startedSerial: null, stopped: true }
        rt.controlLocation.invalidate()
        rt.loadoutReset?.cancel()
        rt.stopIdleStream()
        rt.idlePhysicsState = null
        await rt.idleSafety?.stop('選択チャンクへの移動')
        await rt.idleSafety?.drain()
        rt.verifyChunkMoveLease(id)
        if (!(await rt.ensureMovementLifeKnown())) throw Object.assign(new Error('Botの生存状態をまだ確認できていません。数秒待ってからもう一度お試しください。'), { code: 'MOVE_LIFE_UNKNOWN' })
        rt.verifyChunkMoveLease(id)
      },
      release: id => { if (rt.chunkMoveLease?.id === id) { rt.stopChunkMovement(id, 'CHUNK_MOVE_FINISHED'); rt.chunkMoveLease = null; rt.resumeSafety() } }
    })
    return rt.chunkTravel
  }
  return {
    travelBedOwns,
    travelShulkerOwns,
    get longTravel () { return longTravel },
    ensureChunkTravel,
    storage, retireTravel,
    ensureLongTravel,
    travelLeafEscape,
    travelNightPit,
    travelBeforeLeg,
    retreatFromHostiles,
    travelClock,
    travelPlaceTable,
    travelSupplyBoxTake
  }
}

module.exports = { createLongTravelRuntime }
