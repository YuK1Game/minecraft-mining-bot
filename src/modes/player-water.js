'use strict'

// Player mode: out of the water onto the nearest received ledge, reporting
// structured `return-result` outcomes and bounded failure memory.
const { normalizeMode } = require('./bot-mode')
const { ledges, wetColumn, observedDryStand } = require('../movement/water-ledges')
const { way } = require('../movement/water-swim')
const { createSupplyOutcomeTracker } = require('./supply-task-runner')

const CLOSE_M = 4, SETTLE_TICKS = 15, STUCK_MS = 15000, AGAIN_MS = 30000, EXIT_RETRY_MS = 10000, MOVED_M = 1, TRIES = 8, LEGS = 12, SAY_MS = 60000
const finite = p => !!p && [p.x, p.y, p.z].every(Number.isFinite)
const near = feet => ledge => Math.hypot(ledge.x - feet.x, ledge.z - feet.z) <= CLOSE_M
const wet = (getBlock, feet) => finite(feet) && wetColumn(getBlock, feet) !== null
// Out of breath with the head in water: the exit runs at once, past the 15 s stuck wait, the danger and the other
// owners, and holds the input against the fight (control-owner.js; rule 2: combat takes only a hostile in contact).
// A cobblestone lid over a water column in the base's dug ground drowned the Bot from 19.5 to none in 9 s while the
// fight evaded a creeper 4.7 m off 50 times and the safety could not move in water (live 2026-12-11 22:31:44-22:31:53
// JST, (15343, 73, 11521)). Below AIR_FRACTION of the breath bar.
const AIR_FRACTION = 0.5, AIR_AGAIN_MS = 2000, AIR_HOLD_MS = 20000
const WATER_NAME = /^minecraft:(?:flowing_)?water$/
const AIR_NAME = /^minecraft:(?:cave_|void_)?air$/
// Over the water column at (x, z) from the feet's height: the first cell that is not water, and whether it is air.
function columnTop (getBlock, x, y, z) {
  for (let top = y; top <= y + 8; top++) {
    const block = getBlock(x, top, z)
    if (!block || block.known === false) return null
    if (WATER_NAME.test(String(block.name ?? ''))) continue
    return { y: top, open: AIR_NAME.test(String(block.name ?? '')) && top > y }
  }
  return null
}
// A lid over the feet's own column (the 22:31 case: cobblestone over the water's top cell): the nearest column beside
// it, within two cells, that is water at the feet's or head's height and open to the air at its top. The exit tape
// jumps forward and stuck under the lid; the swim's way needs the cell over the surface open (live terrain read
// 2026-12-11 22:36 JST: every ledge refused from under the lid, ready from the open column one cell over).
function openColumnBeside (getBlock, feet) {
  const fx = Math.floor(feet.x), fy = Math.floor(feet.y + 0.001), fz = Math.floor(feet.z)
  const own = columnTop(getBlock, fx, fy, fz)
  if (!own || own.open) return null
  const found = []
  for (let dx = -2; dx <= 2; dx++) for (let dz = -2; dz <= 2; dz++) {
    if (!dx && !dz) continue
    const x = fx + dx, z = fz + dz
    const level = [fy, fy + 1].find(y => WATER_NAME.test(String(getBlock(x, y, z)?.name ?? '')))
    if (level === undefined) continue
    // The way there: the cells between (at most one, the diagonal's two sides) hold water at that height.
    if (Math.max(Math.abs(dx), Math.abs(dz)) === 2 && !WATER_NAME.test(String(getBlock(fx + Math.sign(dx), level, fz + Math.sign(dz))?.name ?? ''))) continue
    const top = columnTop(getBlock, x, level, z)
    if (top?.open) found.push({ x: x + 0.5, y: fy, z: z + 0.5, d: Math.hypot(dx, dz) })
  }
  found.sort((a, b) => a.d - b.d)
  return found[0] ? { x: found[0].x, y: found[0].y, z: found[0].z } : null
}

function createPlayerWater ({ getMode, shared, agent, getPosition, getConfirmedPosition = null, getConfirmedStamp = () => null, reconcileExitOrigin = null, proveDryExit = null, getBlock, start, moving, getBreath = () => null, owner = null, stopWork = () => {}, scope = () => null, why = () => null, blocked = () => false, disposed = () => false, log = () => {}, now = Date.now, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)) }) {
  let shoreRetryAt = -Infinity, shoreChecks = null, unconfirmedLedge = null, shoreCheckRunning = false, shoreProof = null
  // The last received position, disproved by the server's witness (the Bot confirmed elsewhere since it was received): it
  // no longer says "in the water" until another position is received. A long trip stood 53 minutes on a dry bank, every
  // try refused 「水から上がれないため、長距離移動を始めません」, because the last position the server sent lay in the
  // lake 3 m off and nothing newer came while the Bot stood still (live 2026-12-24 08:36-09:29 JST, (206.6, 65, 161.5)).
  let disproved = null
  const receivedDisproved = () => disproved !== null && disproved.life === scope() && disproved.stamp != null && disproved.stamp === getConfirmedStamp()
  let busy = false, airAt = -Infinity, waitUntil = 0, since = null, anchor = null, said = -Infinity, lastExitFail = null
  const tracker = createSupplyOutcomeTracker({ taskId: 'water', shared, scope, now })
  const R = tracker.result
  const live = () => !disposed() && normalizeMode(getMode()) === 'player' && shared.playerWanted === true
  const settle = async () => { for (let i = 0; i < 40 && agent.settled?.() === false && !disposed(); i++) await sleep(200) }
  const restart = async () => { for (let attempt = 0; attempt < 5 && live(); attempt++) { try { await agent.start({ ...agent.objective }); return } catch { await sleep(2000) } } }

  // The head's cell is water and the breath bar, as received, is below AIR_FRACTION.
  function drowning (feet = getPosition()) {
    if (!finite(feet)) return false
    let breath = null
    try { breath = getBreath() } catch { return false }
    if (!(Number.isFinite(breath?.current) && Number.isFinite(breath?.maximum) && breath.maximum > 0) || breath.current > breath.maximum * AIR_FRACTION) return false
    const head = getBlock(Math.floor(feet.x), Math.floor(feet.y + 1.62), Math.floor(feet.z))
    return head?.known !== false && WATER_NAME.test(String(head?.name ?? ''))
  }

  async function runStep () {
    if (!live() || busy) return null
    const feet = getPosition()
    if (!wet(getBlock, feet)) { since = null; anchor = null; return null }
    const urgent = drowning(feet)
    if (!urgent) {
      if (!anchor || Math.hypot(feet.x - anchor.x, feet.z - anchor.z) > MOVED_M) { anchor = { x: feet.x, z: feet.z }; since = now(); return null }
      if (now() - since < STUCK_MS || now() < waitUntil || blocked()) return null
    } else if (now() - airAt < AIR_AGAIN_MS) return null
    if (urgent) airAt = now()
    const found = ledges(getBlock, feet)[0] ?? way(getBlock, feet)?.shore
    if (!urgent) waitUntil = now() + AGAIN_MS
    const cellKey = `${Math.floor(feet.x / 4)},${Math.floor(feet.z / 4)}`
    if (!found && !(urgent && openColumnBeside(getBlock, feet))) {
      none()
      const outcome = R.blocked('WATER_NO_SHORE', { kind: 'terrain_received' }, { detail: '上がれる岸が見つかりません' })
      tracker.record(outcome, { stage: 'scan', target: cellKey })
      return outcome
    }
    busy = true
    let lease = null, expeditionEnded = false
    try {
      if (urgent && owner) { const got = owner.acquire('air', { ms: AIR_HOLD_MS, armed: false }); lease = got.acquired ? got.lease : null }
      log(urgent ? `プレイヤーモード: 頭が水の中で息が続かないため、戦いや作業より先に${found ? `岸 (${Math.floor(found.x)}, ${found.y}, ${Math.floor(found.z)})` : '上の開いた水面'} へ上がります` : `プレイヤーモード: 水の中で止まっているため、岸 (${Math.floor(found.x)}, ${found.y}, ${Math.floor(found.z)}) へ上がります`)
      agent.stop('水から上がります。')
      if (urgent) { try { expeditionEnded = stopWork() === true } catch { /* The exit runs all the same. */ } } else await settle()
      const out = await exit(() => !live(), { urgent })
      const outcome = out.ok
        ? R.completed('WATER_EXITED', { evidence: { shore: found } })
        : out.reason === 'INTERRUPTED'
          ? R.interrupted('WATER_INTERRUPTED')
          : R.failed(out.reason === 'NO_LEDGE' ? 'WATER_NO_LEDGE' : 'WATER_EXIT_FAILED', { detail: out.reason ?? '不明' })
      tracker.record(outcome, { stage: 'exit', target: cellKey })
      return outcome
    } finally {
      lease?.release()
      busy = false
      // The expedition starts its own step again; the autonomy is not started under it.
      if (!expeditionEnded) await restart()
    }
  }

  async function tick () {
    const outcome = await runStep()
    if (outcome?.status === 'interrupted') return false
    return tracker.toTickBoolean(outcome)
  }

  function none () {
    if (now() - said < SAY_MS) return
    said = now()
    log('プレイヤーモード: 水の中で止まっていますが、受信した水面の先に上がれる岸が見つかりません')
  }

  async function swim (aborted, { close = false, urgent = false } = {}) {
    let stalls = 0
    for (let leg = 0; leg < LEGS; leg++) {
      const feet = getPosition()
      if (!wet(getBlock, feet) || (close ? ledges(getBlock, feet).some(near(feet)) : ledges(getBlock, feet).length)) return { ok: true }
      const ahead = !urgent && !drowning(feet) && require('./stronghold/swim-shore').forwardSwim(shared, getBlock, feet)
      const far = ahead || way(getBlock, feet)
      if (!far) { none(); return { ok: false, reason: 'NO_LEDGE' } }
      if (aborted() || disposed()) return { ok: false, reason: 'INTERRUPTED' }
      if (leg === 0) log(`プレイヤーモード: 岸 (${Math.floor(far.shore.x)}, ${far.shore.y}, ${Math.floor(far.shore.z)}) まで水面を約 ${far.cells} マス泳ぎます`)
      let refused = null
      try { start(far.leg, { allowWater: true, allowLowHealth: true, waterExit: true, maxDistance: 12 }) } catch (error) { refused = String(error?.message ?? error).slice(0, 80) }
      if (!refused) {
        await sleep(300)
        for (let i = 0; i < 75 && moving() && !disposed() && !aborted(); i++) await sleep(200)
        // The swim ends 'awaiting_server_confirmation' when the prediction reaches the cell, before the server's
        // position follows: measured at once, every leg read as no progress (live 2026-12-09 22:04-22:05 JST).
        for (let i = 0; i < SETTLE_TICKS && !disposed() && !aborted() && Math.hypot(getPosition().x - feet.x, getPosition().z - feet.z) < 1; i++) await sleep(200)
      }
      if (aborted() || disposed()) return { ok: false, reason: 'INTERRUPTED' }
      const after = getPosition()
      if (Math.hypot(after.x - feet.x, after.z - feet.z) >= 1) { stalls = 0; continue }
      if (++stalls >= 2) {
        const reason = refused ?? why() ?? '泳いでも進みませんでした'
        log(`プレイヤーモード: 岸へ泳げません（${reason}）`)
        return { ok: false, reason }
      }
      await sleep(1000)
    }
    return { ok: false, reason: 'SWIM_LIMIT' }
  }

  const proofRadius = 0.12, proofLifeMs = 1500
  const { shoreStand, shortGap, shoreProbe } = require('./shore-stand')
  const dryProofVolume = p => shoreStand(getBlock, p)
  const validShoreProof = () => {
    const work = getPosition()
    return shoreProof !== null && shoreProof.life === scope() && shoreProof.rawStamp === getConfirmedStamp() &&
      now() >= shoreProof.at && now() - shoreProof.at <= proofLifeMs && finite(work) &&
      Math.hypot(work.x - shoreProof.working.x, work.y - shoreProof.working.y, work.z - shoreProof.working.z) <= 0.025 &&
      Math.hypot(work.x - shoreProof.feet.x, work.y - shoreProof.feet.y, work.z - shoreProof.feet.z) <= proofRadius &&
      dryProofVolume(shoreProof.feet)
  }
  const confirmedDry = () => {
    if (validShoreProof()) return true
    const working = getPosition()
    if (typeof getConfirmedPosition !== 'function') return !wet(getBlock, working)
    const received = getConfirmedPosition()
    return finite(working) && finite(received) &&
      Math.hypot(working.x - received.x, working.y - received.y, working.z - received.z) <= 0.6 &&
      observedDryStand(getBlock, received)
  }
  async function finishExit (aborted) {
    // Do not start another ledge or declare success while only the working pose is dry.
    for (let n = 0; n <= 10; n++) {
      if (aborted() || disposed()) return { ok: false, reason: 'INTERRUPTED' }
      if (confirmedDry()) {
        log('プレイヤーモード: 水から上がりました')
        since = null; anchor = null; lastExitFail = null; unconfirmedLedge = null; shoreChecks = null
        return { ok: true }
      }
      if (wet(getBlock, getPosition())) break
      if (n < 10) await sleep(200)
    }
    return { ok: false, reason: 'DRY_POSITION_UNCONFIRMED' }
  }
  async function exit (aborted = () => false, { urgent = false, besideTried = false } = {}) {
    let feet = getPosition()
    if (aborted() || disposed()) return { ok: false, reason: 'INTERRUPTED' }
    if (!wet(getBlock, feet)) {
      if (confirmedDry()) {
        lastExitFail = null; unconfirmedLedge = null; shoreChecks = null
        return { ok: false, reason: 'NOT_IN_WATER' }
      }
      const hold = await finishExit(aborted)
      if (hold.reason !== 'DRY_POSITION_UNCONFIRMED' || typeof reconcileExitOrigin !== 'function') return hold
      const before = scope()
      const current = () => before != null && before === scope() && !aborted() && live() && !moving() &&
        !wet(getBlock, getPosition()) && wet(getBlock, getConfirmedPosition?.())
      // A predicted bank does not release the trip. Ask only once per retry window,
      // and only while the received position still indicates a wet cell.
      if (shoreCheckRunning || !current() || now() - shoreRetryAt < EXIT_RETRY_MS) return hold
      const seen = getConfirmedPosition()
      const bank = getPosition()
      if (!finite(bank)) return hold
      const cell = [before, Math.floor(seen.x), Math.floor(seen.y), Math.floor(seen.z),
        Math.floor(bank.x), Math.floor(bank.y), Math.floor(bank.z)].join(':')
      if (shoreChecks?.cell !== cell) shoreChecks = { cell, count: 0 }
      if (shoreChecks.count >= 3) return hold
      shoreChecks.count++
      shoreCheckRunning = true; shoreRetryAt = now()
      try {
        const checked = await reconcileExitOrigin(current)
        if (checked?.workingOk === true && checked?.receivedOk === false && scope() === before) disproved = { life: before, stamp: getConfirmedStamp() }
        let at = getPosition()
        const stamp = getConfirmedStamp()
        const mayProbe = checked?.workingOk === true && checked?.receivedOk === false || shortGap(checked, at, seen)
        const eligible = mayProbe && typeof proveDryExit === 'function' && stamp != null && current()
        let query = eligible ? shoreProbe(getBlock, at) : null
        if (!query && eligible && !urgent) {
          const sameLife = () => before === scope() && !aborted() && live()
          const moved = await require('./shore-stand').alongBank({ getBlock, getPosition, at: { ...at }, start, moving, blocked,
            prove: proveDryExit, sameLife, current: () => current() && stamp === getConfirmedStamp(), now, sleep })
          if (moved && current() && stamp === getConfirmedStamp()) {
            at = getPosition()
            query = shoreProbe(getBlock, at)
          }
        }
        if (query) {
          const started = now()
          const proof = await proveDryExit(query, { radius: proofRadius, current })
          const latest = getPosition()
          if (current() && stamp === getConfirmedStamp() && finite(latest) && proof?.serverConfirmed === true &&
            proof.kind === 'server_position_volume' && proof.radius === proofRadius && finite(proof.feet) &&
            Number.isFinite(proof.receivedAt) && proof.receivedAt >= started && proof.receivedAt <= now() && now() - proof.receivedAt <= proofLifeMs &&
            Math.hypot(proof.feet.x - query.x, proof.feet.y - query.y, proof.feet.z - query.z) <= 0.01 &&
            Math.hypot(proof.feet.x - latest.x, proof.feet.y - latest.y, proof.feet.z - latest.z) <= proofRadius &&
            Math.hypot(latest.x - at.x, latest.y - at.y, latest.z - at.z) <= 0.015 && dryProofVolume(proof.feet)) {
            shoreProof = { life: before, rawStamp: stamp, at: proof.receivedAt, feet: { ...proof.feet }, working: { ...latest } }
            disproved = { life: before, stamp }
            log('プレイヤーモード: 岸の安全な足場と現在位置をサーバーの応答で確認しました')
          }
        }
      } catch { /* No proof: hold the trip without sending movement. */ } finally { shoreCheckRunning = false }
      if (aborted() || disposed() || scope() !== before) return { ok: false, reason: 'INTERRUPTED' }
      if (confirmedDry()) return finishExit(aborted)
      feet = getPosition()
      if (!wet(getBlock, feet)) return hold
    }
    // Under a lid: first along under it to the open column beside, then the ordinary exit from there.
    const beside = urgent && !besideTried ? openColumnBeside(getBlock, feet) : null
    if (beside) {
      log(`プレイヤーモード: 真上がふさがれた水の中のため、上の開いた横の列 (${Math.floor(beside.x)}, ${beside.y}, ${Math.floor(beside.z)}) へ移ります`)
      // The swim (waterExit: the ordinary walk refuses a start with no footing, and its strict guard stops in water near a
      // threat). Its arrival is 0.7 m short of the target, still half under the lid: again until within 0.3 m (an offline
      // run on the 22:31 terrain stood free of the lid after the second swim, 25 ticks, and an exit was ready from there).
      for (let swim = 0; swim < 3; swim++) {
        const here = getPosition()
        if (!finite(here) || Math.hypot(here.x - beside.x, here.z - beside.z) <= 0.3) break
        if (aborted() || disposed()) return { ok: false, reason: 'INTERRUPTED' }
        try { start(beside, { allowWater: true, allowLowHealth: true, waterExit: true, maxDistance: 4 }) } catch { break }
        await sleep(300)
        for (let i = 0; i < 20 && moving() && !disposed() && !aborted(); i++) await sleep(200)
        if (aborted() || disposed()) return { ok: false, reason: 'INTERRUPTED' }
      }
      return exit(aborted, { urgent, besideTried: true })
    }
    if (!urgent && lastExitFail && now() - lastExitFail.at < EXIT_RETRY_MS &&
      Math.hypot(feet.x - lastExitFail.x, feet.z - lastExitFail.z) < MOVED_M &&
      Math.abs(feet.y - lastExitFail.y) < MOVED_M) {
      return { ok: false, reason: lastExitFail.reason }
    }
    let found = ledges(getBlock, feet).slice(0, TRIES)
    // A ledge 5 m off is in reach but the exit's tape seldom stands on it (live 2026-12-09 22:20-22:32 JST: 30 times
    // 「水から上がれません（… Water exit tape did not stand on the ledge within its tick bound）」 5 m from the shore,
    // under the edge of an oak's leaves): swim up beside a ledge first, and fall back on the far ledges only when no swim
    // leads nearer.
    if (found.length && !found.some(near(feet))) {
      const swum = await swim(aborted, { close: true, urgent })
      if (swum.reason === 'INTERRUPTED') return swum
      if (swum.ok && !wet(getBlock, getPosition())) return finishExit(aborted)
      const after = ledges(getBlock, getPosition()).slice(0, TRIES)
      if (after.length) found = after
    }
    if (!found.length) {
      const swum = await swim(aborted, { urgent })
      if (!swum.ok) {
        if (swum.reason !== 'INTERRUPTED') { lastExitFail = { x: feet.x, y: feet.y, z: feet.z, at: now(), reason: swum.reason }; shared.waterTroubleAt = now() }
        return swum
      }
      if (!wet(getBlock, getPosition())) return finishExit(aborted)
      found = ledges(getBlock, getPosition()).slice(0, TRIES)
      if (!found.length) { none(); lastExitFail = { x: feet.x, y: feet.y, z: feet.z, at: now(), reason: 'NO_LEDGE' }; return { ok: false, reason: 'NO_LEDGE' } }
    }
    const reasons = []
    if (unconfirmedLedge?.scope === scope() && now() - unconfirmedLedge.at < AGAIN_MS && found.length > 1) {
      const i = found.findIndex(p => p.x === unconfirmedLedge.atFeet.x && p.y === unconfirmedLedge.atFeet.y && p.z === unconfirmedLedge.atFeet.z)
      if (i >= 0) found.push(found.splice(i, 1)[0])
    }
    for (let index = 0; index < found.length; index++) {
      if (index > 0) await sleep(0)
      if (aborted() || disposed()) return { ok: false, reason: 'INTERRUPTED' }
      const ledge = found[index]
      try { await start(ledge, { allowWater: true, allowLowHealth: true, waterExit: true, maxDistance: 4 }) } catch (error) { reasons.push(String(error?.message ?? error).slice(0, 80)); continue }
      await sleep(300)
      for (let i = 0; i < 50 && moving() && !disposed() && !aborted(); i++) await sleep(200)
      if (!wet(getBlock, getPosition())) {
        const out = await finishExit(aborted)
        if (out.reason === 'DRY_POSITION_UNCONFIRMED') unconfirmedLedge = { atFeet: ledge, at: now(), scope: scope() }
        return out
      }
      reasons.push(why() ?? '上がれませんでした')
    }
    const reason = [...new Set(reasons)].slice(0, 2).join(' / ') || '不明'
    lastExitFail = { x: feet.x, y: feet.y, z: feet.z, at: now(), reason }
    shared.waterTroubleAt = now()
    log(`プレイヤーモード: 水から上がれません（${reason}）`)
    return { ok: false, reason }
  }

  return {
    tick,
    runStep,
    exit,
    needed: () => !validShoreProof() && (wet(getBlock, getPosition()) || (typeof getConfirmedPosition === 'function' && !receivedDisproved() && wet(getBlock, getConfirmedPosition()))),
    confirmedDry,
    drowning: () => drowning(),
    status: () => ({ active: busy, reason: busy ? '水から上がっています。' : null, lastOutcome: tracker.last() })
  }
}

module.exports = { createPlayerWater, wet, ledges, openColumnBeside }
