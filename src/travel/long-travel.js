'use strict'

// Long-distance travel, stage 1 (2026-11-14 user request: walk from spawn to a
// far quarry; "0,0 から 2000,2000 まで" without commands). The existing chunk
// travel (received terrain, verified walking, server position witness, 48 m)
// is repeated as legs toward a far destination over land:
// - each leg aims at the chunk about LEG_M ahead (then turned left/right by
//   growing angles when that leg cannot be walked: cliffs, water, unreceived);
// - the terrain of that chunk is requested and only received terrain is used
//   (the chunk travel itself refuses unknown footing);
// - arrival of every leg is the chunk travel's own server-confirmed position;
// - progress is saved after each leg, so a restart continues from where the
//   bot actually is (the received position is always the truth);
// - combat, eating and respawn stay the existing ones; damage ends a leg and
//   the next one starts after a short pause.
// Nothing here moves the bot by command or marks terrain as received.

const { randomUUID } = require('node:crypto')
const { setTimeout: delay } = require('node:timers/promises')
const { createTripCircle } = require('./trip-circle')
const { chunkErrorCode } = require('./chunk-travel-errors')
const { createTripProgress, feetOf } = require('./trip-progress')
const REPLANS = 3
const copy = value => structuredClone(value)
const finite = p => p && ['x', 'z'].every(k => Number.isFinite(p[k]))
const horizontal = (a, b) => Math.hypot(a.x - b.x, a.z - b.z)
const progressDistance = (a, b) => {
  const h = horizontal(a, b)
  return Number.isFinite(b?.y) && Number.isFinite(a?.y) ? Math.hypot(h, a.y - b.y) : h
}
// A destination with a height is reached only near that height. Live 2026-12-09 09:55-09:57 JST: the trip home ended
// 「目的地に着きました（残り 14m）」 on a mountain 51 m above the house's approach (15353, 131, 11529), the home walk
// measured the approach in 3D, found it far, and asked the trip again: 191 trips in two minutes, none moving.
const ARRIVE_DY = 10
const level = (feet, destination) => !Number.isFinite(destination?.y) || Math.abs(feet.y - destination.y) <= ARRIVE_DY
const fail = (code, message) => Object.assign(new Error(message ?? code), { code })

const LEG_M = 32
const ANGLES = [0, 25, -25, 50, -50, 75, -75, 100, -100]
const reasons = {
  LONG_TRAVEL_ARRIVED: '目的地に着きました',
  LONG_TRAVEL_BLOCKED: 'どの方向にも進めませんでした',
  LONG_TRAVEL_LEG_LIMIT: '区間数の上限に達しました',
  LONG_TRAVEL_NOT_ALIVE: '生存中の位置を確認できません',
  LONG_TRAVEL_CANCELLED: '移動を中断しました',
  LONG_TRAVEL_BUSY: 'ほかの移動の途中です',
  LONG_TRAVEL_NO_PROGRESS: '同じ場所から先へ進めていません',
  LONG_TRAVEL_STOPPED: '区間の前の処理で移動を終えました',
  LONG_TRAVEL_NIGHT_HOME: '夜のため、本拠点のベッドへ戻ります'
}

function createLongTravel ({ getState, getConfirmedState = getState, generation, rawContradicted, chunkTravel, requestTerrain = null, findPoint = null, walkTo = null, detour = null, inventoryReady = null, beforeLeg = null, record = null, trail = null, onSurface = null, save = async () => {}, log = () => {}, now = Date.now, sleep = (ms, { signal } = {}) => delay(ms, undefined, { signal }),
  legM = LEG_M, arriveM = 20, chunkTries = 3, stopWhenBlocked = false, blockedBackoffMs = 10000, maxLegs = 600, maxFailuresInRow = 6, damagePauseMs = 3000, legWaitMs = 25000, pollMs = 250 } = {}) {
  if (typeof getState !== 'function' || typeof chunkTravel?.start !== 'function' || typeof chunkTravel?.status !== 'function') throw new TypeError('Long travel needs getState and chunk travel')
  let run = null, task = null, relaySequence = 0
  // Whether a trip with no way on in any direction ends with the reason. A
  // function is asked each time (in player mode the job that asked for the
  // trip decides what comes next; user 2026-11-18: 「永遠にルート探す仕様は辞めてください」).
  const stops = () => typeof stopWhenBlocked === 'function' ? stopWhenBlocked() === true : stopWhenBlocked === true
  const status = () => run ? copy({ operationId: run.operationId, scope: run.scope, cancelling: run.controller.signal.aborted, saveFailed: !!run.saveFailed, timing: run.timing ?? {}, busy: !!task, phase: run.phase, destination: run.destination, remaining: run.remaining, legs: run.legs, failures: run.failures, reason: run.reason, message: run.message, startedAt: run.startedAt, lastLegAt: run.lastLegAt })
    : { operationId: null, busy: false, phase: 'idle', destination: null, remaining: null, legs: 0, failures: 0, reason: null, message: null }
  const say = text => { run.message = text; try { log(`長距離移動: ${text}`) } catch {} }
  function chunkAhead (feet, destination, angleDeg, distanceM) {
    const heading = Math.atan2(destination.z - feet.z, destination.x - feet.x) + angleDeg * Math.PI / 180
    const d = Math.min(distanceM, horizontal(feet, destination))
    const p = { x: feet.x + Math.cos(heading) * d, z: feet.z + Math.sin(heading) * d }
    return { x1: Math.floor(p.x / 16), z1: Math.floor(p.z / 16) }
  }
  async function waitChunkTravel (signal) {
    const until = now() + legWaitMs
    for (;;) {
      if (signal.aborted) throw fail('LONG_TRAVEL_CANCELLED')
      const s = chunkTravel.status()
      if (!s.busy) return s
      if (now() > until) { try { await chunkTravel.cancel?.('LONG_TRAVEL_LEG_WAIT') } catch {} return { ...s, phase: 'failed', error: { code: 'LONG_TRAVEL_LEG_WAIT' } } }
      try { await sleep(pollMs, { signal }) } catch (error) { if (signal.aborted) throw fail('LONG_TRAVEL_CANCELLED'); throw error }
    }
  }
  async function leg (area, signal, progress) {
    if (typeof requestTerrain === 'function') { try { await requestTerrain(area, { signal }) } catch {} }
    if (signal.aborted) throw fail('LONG_TRAVEL_CANCELLED')
    // The requested area's received footing and the planner's section witness
    // decide readiness. Unrelated world updates must not add a 0.9–6 s pause
    // before every fallback leg. Unknown terrain remains a planner refusal.
    const start = progress.begin()
    let operation
    try { operation = await chunkTravel.start({ area }) } catch (error) { return { ok: false, code: error.code ?? 'CHUNK_TRAVEL_START_FAILED', message: String(error.message ?? error).slice(0, 160) } }
    const s = await waitChunkTravel(signal)
    if (s.phase === 'arrived' && s.serverConfirmed === true) {
      return progress.accept(start, operation?.operationId, area, s)
    }
    // Record the mapped wait reason only for this completed operation. Never
    // copy free-form detail or a newer operation's result into a previous leg.
    const causeCode = s.error?.causeCode
    const ownWait = s.phase === 'failed' && s.error?.code === 'CHUNK_TRAVEL_BUSY' &&
      typeof operation?.operationId === 'string' && operation.operationId && operation.operationId === s.operationId &&
      typeof causeCode === 'string' && causeCode !== 'CHUNK_TRAVEL_BUSY' && chunkErrorCode({ code: causeCode }) === 'CHUNK_TRAVEL_BUSY'
    return { ok: false, code: s.error?.code ?? s.phase ?? 'CHUNK_TRAVEL_FAILED', message: s.error?.message ?? null,
      ...(ownWait ? { causeCode } : {}) }
  }
  // Where the time goes (coordinator 2026-11-14): every pass is split into
  // waiting / hold (night, food) / plan / walk / walk_fail / chunk / chunk_fail /
  // backoff, kept in run.timing (ms) and saved with the trip.
  const add = (cat, ms) => { run.timing ??= {}; run.timing[cat] = (run.timing[cat] ?? 0) + Math.max(0, ms) }
  const timedSleep = async (cat, ms) => {
    const t = now(), signal = run.controller.signal
    try { await sleep(ms, { signal }) } catch (error) {
      if (signal.aborted) throw fail('LONG_TRAVEL_CANCELLED')
      throw error
    }
    add(cat, now() - t)
  }
  async function loop (signal) {
    let stuckAt = null, stuckCount = 0, lastLife = null
    let candidateScope = null
    const tried = new Set(), circle = createTripCircle()
    const progress = createTripProgress({ getState, getConfirmedState, generation, rawContradicted, now })
    let replans = 0, begun = false
    function observeLife (state) {
      const life = state.lifecycle?.deathId ?? null
      if (lastLife !== null && life !== null && life !== lastLife) { run.deaths = (run.deaths ?? 0) + 1; say(`死亡しました（${run.deaths}回目）。リスポーンのあと続けます`); if (run.deaths > 5) throw fail('LONG_TRAVEL_DEATH_LIMIT', '死亡が5回を超えたため停止しました') }
      lastLife = life
      return life
    }
    while (!signal.aborted) {
      let state = getState(), feet = feetOf(state), repeated = null
      if (state?.phase !== 'spawned' || state.dead || !feet || !(state.health > 0)) { run.phase = 'waiting'; await timedSleep('waiting', 1000); continue }
      // Deaths during one trip (decision 2026-11-14): five are continued after
      // the normal respawn; the sixth stops the trip with the reason.
      let life = observeLife(state)
      // After a respawn the armour/offhand arrive a little later; the empty-hand
      // judgement (and its exceptions) waits for the complete received inventory.
      if (typeof inventoryReady === 'function' && inventoryReady() !== true) { run.phase = 'waiting'; await timedSleep('waiting', 500); continue }
      // Between legs (2026-11-14): the runtime may eat/hunt or stop for the night
      // (received clock). A hold keeps the trip paused without counting a failure.
      if (typeof beforeLeg === 'function') {
        let r = null
        const t0 = now()
        try { r = await beforeLeg({ signal }) } catch (error) { r = { hold: true, phase: 'waiting', message: `区間の前の処理に失敗しました: ${String(error.message ?? error).slice(0, 100)}`, waitMs: 5000 } }
        add(r?.hold ? `hold_${r.phase ?? 'waiting'}` : 'food', now() - t0)
        if (signal.aborted) continue
        // The preparation may end the trip where it stands (the night near the house bed): stopped, not failed.
        if (r?.stop) throw fail(r.code ?? 'LONG_TRAVEL_STOPPED', r.message)
        if (r?.hold) { run.phase = r.phase ?? 'waiting'; if (r.message && r.message !== run.message) say(r.message); await timedSleep(`hold_${r.phase ?? 'waiting'}`, r.waitMs ?? 1000); continue }
        repeated = r?.repeated
        // Preparation can retreat, gather food or survive a respawn. Runtime
        // states are snapshots; refresh every movement prerequisite after it.
        state = getState(); feet = feetOf(state)
        if (state?.phase !== 'spawned' || state.dead || !feet || !(state.health > 0)) { run.phase = 'waiting'; await timedSleep('waiting', 1000); continue }
        life = observeLife(state)
        if (typeof inventoryReady === 'function' && inventoryReady() !== true) { run.phase = 'waiting'; await timedSleep('waiting', 500); continue }
      }
      // Plan from the working pose, but the expedition's stall detector, trail
      // and leg records must never see predicted movement as progress.
      const before = progress.read(state), confirmed = before?.exact
      if (!before) { run.phase = 'waiting'; await timedSleep('waiting', pollMs); continue }
      if (!begun && confirmed) { begun = true; try { trail?.begin(confirmed, run.destination, state.dimension ?? null) } catch {} }
      run.remaining = before.remaining(run.destination)
      if (confirmed && run.remaining <= arriveM && level(confirmed, run.destination) && (typeof onSurface !== 'function' || onSurface(confirmed) === true)) { run.phase = 'arrived'; run.reason = 'LONG_TRAVEL_ARRIVED'; try { trail?.arrive(confirmed) } catch {}; say(`${reasons.LONG_TRAVEL_ARRIVED}（残り ${run.remaining}m・${run.legs}区間）`); await persist(); return }
      if (run.legs >= maxLegs) throw fail('LONG_TRAVEL_LEG_LIMIT')
      run.phase = 'moving'
      const passStart = now(), remainingBefore = run.remaining, fromFeet = before.rounded
      let via = null
      let moved = false, last = null
      // Rough terrain (live 2026-11-14 09:53: a ravine by the water) needs
      // shorter legs: each direction is tried at full and then half length.
      const tries = ANGLES.flatMap(angle => [[angle, legM], [angle, Math.max(12, Math.round(legM / 2))]])
      // Keep failed directions across passes until every candidate has a turn.
      // A global terrain revision is not a reset: requesting another chunk
      // changes it too and would starve later directions again. Every actual
      // attempt still plans against the current received terrain.
      const scope = JSON.stringify([state.profile ?? null, state.realm?.id == null ? null : String(state.realm.id), state.dimension ?? null, state.connectionId ?? null, state.runtimeEntityId == null ? null : String(state.runtimeEntityId), life,
        Math.floor(feet.x), Math.floor(feet.y + 1e-6), Math.floor(feet.z)])
      if (scope !== candidateScope) { candidateScope = scope; tried.clear() }
      const candidates = new Map()
      for (const [angle, length] of tries) {
        const area = chunkAhead(feet, run.destination, angle, length)
        if (area.x1 === Math.floor(feet.x / 16) && area.z1 === Math.floor(feet.z / 16) && run.remaining > length) continue
        candidates.set(`${area.x1},${area.z1}`, area)
      }
      if ([...candidates.keys()].every(key => tried.has(key))) tried.clear()
      // Point legs first (live 2026-11-14 09:58: whole target chunks had no known
      // footing while nearer points toward the destination were walkable): the
      // runtime finds a walkable received point toward the destination and walks
      // there by the ordinary movement; arrival is the received position.
      if (typeof findPoint === 'function' && typeof walkTo === 'function') {
        let point = null, planningChanged = false
        const tp = now()
        // A trail an earlier trip walked between the same places is walked again first (travel-trail.js).
        let trailPoint = null
        try { trailPoint = trail?.next(feet, run.destination, state.dimension ?? null) ?? null } catch {}
        if (trailPoint && circle.looped(trailPoint)) {
          try { trail?.failed(trailPoint) } catch {}
          trailPoint = null
        }
        if (trailPoint) point = trailPoint
        else try { point = await findPoint(feet, run.destination, { signal, repeated, rejectPoint: candidate => circle.looped(candidate) }) } catch (error) {
          if (error?.code === 'RELAY_PLAN_BUDGET') last = { ok: false, code: error.code, message: error.message }
          planningChanged = ['NAVIGATION_CONTEXT_CHANGED', 'NAVIGATION_TERRAIN_CHANGED', 'COARSE_ROUTE_STALE'].includes(error?.code)
        }
        add('plan', now() - tp)
        if (signal.aborted) throw fail('LONG_TRAVEL_CANCELLED')
        // A yielded search may outlive its position, life or terrain. Re-enter
        // from fresh observations; old chunk candidates and digging must wait.
        if (planningChanged) { run.phase = 'waiting'; await timedSleep('waiting', pollMs); continue }
        // A relay point in a column where walks have already gone round is not walked to again: it leads straight back
        // to the place the dig-and-stack way had just left, five times in 2.5 min (live 2026-12-11 14:26:36-14:29:03
        // JST, (15366, 11529) ⇄ (15364, 80, 11523), 30 m from the old mine (15358, 11501)). The pass goes to the detour.
        if (point && circle.looped(point)) {
          last = { ok: false, code: 'POINT_LOOP' }
          say(`中継点 (${Math.floor(point.x)}, ${Math.floor(point.z)}) は歩きが何度も戻った場所のため、歩かずにほかの道を試します`)
          if (circle.spent(before.point ? horizontal(before.point, run.destination) + before.radius : null) && stops()) throw fail('LONG_TRAVEL_NO_PROGRESS')
        } else if (!point && !last) say("歩ける中継点が見つかりません"); else if (point) {
          const tw = now()
          const relayId = run.operationId + ':relay:' + (++relaySequence), relayStart = progress.begin()
          const result = await walkTo(point, { signal, relayId })
          via = 'point'
          if (signal.aborted) throw fail('LONG_TRAVEL_CANCELLED')
          const relayProof = result?.relayProof
          const relayVerified = result?.ok && relayProof && progress.acceptRelay(relayStart, relayId, point, relayProof, before, run.destination)
          const reached = result?.ok && !relayProof ? progress.read()?.exact : null
          const changedColumn = reached && before.column && (Math.floor(reached.x) !== Math.floor(before.column.x) || Math.floor(reached.z) !== Math.floor(before.column.z))
          const arrivedInColumn = reached && Math.round(horizontal(reached, run.destination)) <= arriveM && level(reached, run.destination) &&
            (typeof onSurface !== 'function' || onSurface(reached) === true)
          // A walk that ends in a column for the third time has gone round (trip-circle.js): it did not advance the trip.
          const times = relayVerified ? circle.arrived(relayProof.feet) : changedColumn && !arrivedInColumn ? circle.arrived(reached) : 0
          // Moving up and down inside one column does not advance the trip.
          // Reuse the chunk and detour search from the newly received pose.
          moved = !!(relayVerified || changedColumn || arrivedInColumn) && !circle.round(times)
          if (!moved && point.trail && (!reached || before.column)) try { trail?.failed(point) } catch {}
          add(moved ? 'walk' : 'walk_fail', now() - tw)
          if (circle.round(times)) {
            last = { ok: false, code: 'POINT_LOOP' }
            // A relay proved by the settle witness leaves `reached` null: reading it ended the trip with an exception.
            const ended = relayVerified ? relayProof.feet : reached
            say(`歩きが同じ場所 (${Math.floor(ended.x)}, ${Math.floor(ended.z)}) へ ${times} 回戻りました。歩く道では近づけないため、ほかの道を試します（残り ${Math.round(horizontal(ended, run.destination))}m）`)
            if (circle.spent(horizontal(ended, run.destination)) && stops()) throw fail('LONG_TRAVEL_NO_PROGRESS')
          } else if (!moved && reached && !before.column) {
            // The first exact packet after an uncertain start is a valid
            // replanning origin, not proof that a column was crossed.
            last = { ok: false, code: 'POINT_REPLAN', freshOrigin: true }
          } else if (!moved) {
            last = result?.ok ? { ok: false, code: 'POINT_SAME_COLUMN' } : result ?? { ok: false, code: 'POINT_WALK_FAILED' }
            say(`中継点 (${point.x},${point.y},${point.z}) へ歩けませんでした（${last.code}${last.message ? ': ' + last.message : ''}）`)
          }
        }
      }
      // Coordinator 2026-11-14: chunk fallbacks took 21.7 of 60 minutes; at most
      // chunkTries of them per pass, then back to the relay-point search.
      let chunkTried = 0
      // A correction on every walk is not a walk to plan again: after REPLANS in a row the pass goes on to the other ways.
      if (!moved && last?.code === 'POINT_REPLAN' && !last.freshOrigin) { if (++replans >= REPLANS) { replans = 0; last = { ok: false, code: 'POINT_REPLAN_REPEATED' } } } else if (via === 'point') replans = 0
      // A walk that went round needs another kind of way, not one more walk: straight to the detour.
      if (!moved && last?.code !== 'POINT_REPLAN' && last?.code !== 'POINT_LOOP') for (const [key, area] of candidates) {
        if (chunkTried >= chunkTries) break
        if (tried.has(key)) continue
        tried.add(key)
        chunkTried++
        const tl = now()
        const result = await leg(area, signal, progress)
        add(result.ok ? 'chunk' : 'chunk_fail', now() - tl)
        via = 'chunk'
        if (signal.aborted) throw fail('LONG_TRAVEL_CANCELLED')
        if (result.ok) {
          // A chunk leg that ends in one column for the third time has gone round as a walk does (trip-circle.js).
          // Live 2026-11-30 13:50-13:52 JST: in a pit at y 60 the relay walk went two blocks up and was corrected back
          // (POINT_REPLAN), the chunk leg walked 4.3 m back to (15311, 60, 11522), every five seconds; each leg counted
          // as moved and the trip's own way on was never asked.
          const endpoint = progress.read(), at = endpoint?.column, times = at ? circle.arrived(at) : 0
          if (circle.round(times)) {
            last = { ok: false, code: 'CHUNK_LOOP' }
            say(`区間の移動が同じ場所 (${Math.floor(at.x)}, ${Math.floor(at.z)}) へ ${times} 回戻りました。歩く道では近づけないため、ほかの道を試します（残り ${endpoint.remaining(run.destination)}m）`)
            if (circle.spent(horizontal(at, run.destination) + endpoint.radius) && stops()) throw fail('LONG_TRAVEL_NO_PROGRESS')
            break
          }
          moved = true; break
        }
        last = result
        if (result.recheck) break
        // No route was tested while another owner held input or the planning
        // context was changing. Retain that candidate for the next attempt.
        if (['CHUNK_TRAVEL_DAMAGED', 'CHUNK_TRAVEL_BUSY', 'CHUNK_TRAVEL_CONTEXT_CHANGED'].includes(result.code)) tried.delete(key)
        if (result.code === 'CHUNK_TRAVEL_DAMAGED') { say(`被弾したため一時停止し、${damagePauseMs / 1000}秒後に続けます`); await timedSleep('backoff', damagePauseMs); break }
        if (result.code === 'CHUNK_TRAVEL_BUSY' || result.code === 'CHUNK_TRAVEL_CONTEXT_CHANGED') { await timedSleep('backoff', 2000); break }
      }
      // No walk led on: the trip's own way on (dig, stack, bridge, or up from a cave; travel-detour.js) before the pass counts as failed.
      if (!moved && !last?.recheck && typeof detour === 'function' && !['CHUNK_TRAVEL_DAMAGED', 'CHUNK_TRAVEL_BUSY', 'CHUNK_TRAVEL_CONTEXT_CHANGED', 'POINT_REPLAN'].includes(last?.code)) {
        const td = now()
        let went = null
        const from = feetOf(getConfirmedState())
        try { went = await detour(run.destination, { signal, code: last?.code ?? null }) } catch {}
        add(went?.ok ? 'detour' : 'detour_fail', now() - td)
        if (signal.aborted) throw fail('LONG_TRAVEL_CANCELLED')
        if (went?.ok) {
          const landed = feetOf(getConfirmedState())
          const changed = from && landed && Math.hypot(from.x - landed.x, from.y - landed.y, from.z - landed.z) > 0.05
          const repeatedShore = went.code === 'DETOUR_DRIED' && landed && circle.round(circle.arrived(landed))
          if (changed && !repeatedShore) { moved = true; via = 'detour' }
          else last ??= { ok: false, code: repeatedShore ? 'DETOUR_SHORE_LOOP' : 'DETOUR_POSITION_UNCONFIRMED' }
        } else if (went?.code) {
          last ??= went
        }
      }
      const mark = progress.read(), after = mark?.exact, remainingAfter = mark?.remaining(run.destination) ?? null
      // One line per pass: times, received positions and the distance left.
      try { await record?.({ start: new Date(passStart).toISOString(), end: new Date(now()).toISOString(), ms: now() - passStart, via, moved, code: moved ? null : last?.code ?? null, ...(via === 'chunk' && !moved && last?.causeCode ? { causeCode: last.causeCode } : {}), from: fromFeet, to: mark?.rounded ?? null, remainingBefore, remainingAfter, ...(mark?.radius ? { remainingRadius: mark.radius } : {}) }) } catch {}
      // Damage, combat holding control or a changed connection is not a
      // blocked direction: wait and try again without counting it.
      // A server position correction mid-walk (water) only needs a new plan from
      // the corrected position (live 2026-11-14 10:35).
      const soft = !moved && ['CHUNK_TRAVEL_DAMAGED', 'CHUNK_TRAVEL_BUSY', 'CHUNK_TRAVEL_CONTEXT_CHANGED', 'POINT_REPLAN'].includes(last?.code)
      if (soft) { run.reason = last.code; continue }
      if (moved) {
        run.legs++; run.failures = 0; run.lastLegAt = new Date(now()).toISOString()
        if (after) try { trail?.step(after) } catch {}
        run.remaining = remainingAfter
        run.lastPosition = mark?.rounded ?? null
        if (run.legs % 5 === 1) say(`進行中: 残り ${run.remaining}m・${run.legs}区間目`)
        await persist()
      } else {
        run.failures++
        run.reason = last?.code ?? null
        say(`区間を進めませんでした（${last?.code ?? '不明'}${last?.message ? `: ${String(last.message).slice(0, 80)}` : ''}）。${run.failures}回目`)
        if (run.failures >= maxFailuresInRow) {
          if (stops()) throw fail('LONG_TRAVEL_BLOCKED', `${reasons.LONG_TRAVEL_BLOCKED}（最後の理由: ${last?.code ?? '不明'}）`)
          // Coordinator 2026-11-14: the trip does not stop by itself; it backs off
          // and tries again (the terrain and the threats change meanwhile).
          say(`${reasons.LONG_TRAVEL_BLOCKED}。${blockedBackoffMs / 1000}秒後にもう一度試します（最後の理由: ${last?.code ?? '不明'}）`)
          run.failures = 0
          await timedSleep('backoff', blockedBackoffMs)
          continue
        }
        await timedSleep('backoff', 1500)
      }
      // Progress guard: the received position must keep getting closer (including vertical climb toward destination.y).
      const here = mark?.point ? Math.round((progressDistance(mark.point, run.destination) + mark.radius) / 8) : null
      if (here != null && here === stuckAt) { if (++stuckCount >= 12) { if (stops()) throw fail('LONG_TRAVEL_NO_PROGRESS'); say(`${reasons.LONG_TRAVEL_NO_PROGRESS}。${blockedBackoffMs / 1000}秒後にもう一度試します`); stuckCount = 0; await timedSleep('backoff', blockedBackoffMs) } } else { stuckAt = here; stuckCount = 0 }
    }
    throw fail('LONG_TRAVEL_CANCELLED')
  }
  async function persist () {
    try {
      await save(copy({ destination: run.destination, legs: run.legs, remaining: run.remaining, lastPosition: run.lastPosition ?? null,
        phase: run.phase, reason: run.reason, cancelReason: run.cancelReason, startedAt: run.startedAt, timing: run.timing ?? {}, savedAt: new Date(now()).toISOString() }), run.scope)
      run.saveFailed = false
    } catch (error) {
      if (!run.saveFailed) try { log('長距離移動: 進捗を保存できません。再接続時の再開地点を確認してください。', { level: 'WARN', category: 'system', code: error?.code }) } catch {}
      run.saveFailed = true
    }
  }
  function start ({ destination, resume = null, scope = null } = {}) {
    if (task) throw fail('LONG_TRAVEL_BUSY', reasons.LONG_TRAVEL_BUSY)
    if (!finite(destination)) throw fail('LONG_TRAVEL_DESTINATION_INVALID', '目的地の座標が不正です')
    const controller = new AbortController()
    // A saved journey keeps its start time, never the previous caller's
    // authority to cancel it. The operation identity is new on every start.
    run = { operationId: randomUUID(), scope, destination: { x: destination.x, y: Number.isFinite(destination.y) ? destination.y : null, z: destination.z }, legs: resume?.legs ?? 0, failures: 0, remaining: null, phase: 'starting', reason: null, message: null,
      startedAt: resume?.startedAt ?? new Date(now()).toISOString(), lastLegAt: null, controller, timing: { ...(resume?.timing ?? {}) } }
    say(`出発: 目的地 (${Math.round(destination.x)}, ${Math.round(destination.z)})${resume ? `（${run.legs}区間目から再開）` : ''}`)
    task = loop(controller.signal).catch(async error => {
      run.phase = error.code === 'LONG_TRAVEL_CANCELLED' ? 'cancelled' : 'stopped'
      try { trail?.end() } catch {}
      run.reason = error.code ?? 'LONG_TRAVEL_FAILED'
      say(`停止: ${error.message && error.message !== run.reason ? String(error.message).slice(0, 160) : reasons[run.reason] ?? String(error.message ?? error).slice(0, 120)}（残り ${run.remaining ?? '?'}m・${run.legs}区間）`)
      await persist()
    }).finally(() => { task = null })
    return status()
  }
  async function cancel (reason = 'LONG_TRAVEL_CANCELLED') {
    if (!run || !task) return status()
    if (!run.controller.signal.aborted) run.cancelReason = reason
    run.controller.abort(fail('LONG_TRAVEL_CANCELLED'))
    try { await chunkTravel.cancel?.(reason) } catch {}
    try { await task } catch {}
    return status()
  }
  return { start, cancel, status, chunkAhead }
}

module.exports = { createLongTravel }
