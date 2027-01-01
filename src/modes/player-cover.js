'use strict'

// Player mode: out of an archer's line of fire when it cannot be fought.
// Without a bow the only answer to a skeleton is to walk up to it, and where
// no walk leads there the Bot stood in its sight and was shot (real Realm
// 2026-11-16 13:47 and 14:31 JST, and witches at 2026-11-17 03:38 and
// 06:14 JST, whose potions killed the Bot the same way: a skeleton 8-11 m away, the approach ended
// with 「No known bounded melee stance」, the flee found no step straight away
// from it, and three arrows killed the Bot each time).
// - Trigger: in play, no bow with arrows held, hit within the last four
//   seconds, and an archer between 4 m and 20 m with a clear line to the body
//   that is not known to be reachable on foot (those are fought).
// - It walks to the nearest place it can reach on foot (within eight blocks)
//   that no such archer sees: both the eye and the body centre there are
//   behind received blocks. Unreceived blocks are not cover.
// - While it walks, combat is told to stand down (shared.playerFlee, as for
//   the flee) and the autonomy is stopped. Behind cover combat fights as
//   before: an archer that comes round the corner is in sword reach.
// - No such place: said once in the log; tried again after ten seconds.
// - An archer it can walk to is fought only with a weapon in the received
//   inventory. Without one it is "cannot be fought" as well (live 2026-11-18
//   11:49:05-11:49:53 JST: just respawned, no sword yet, a witch 8-10 m away
//   on foot; this cover said "reachable", combat had nothing to swing, the
//   flee waits for health 10 without a weapon, and the Bot went from 19 to 1
//   in 22 s without a step, then died).
// - Who holds the input is decided in control-owner.js: with a weapon, no
//   walk starts while a fight is on, whichever enemy the fight is with, nor
//   while the flee holds the input. The run acquires the lease, sees the old
//   input returned (the work, the expedition's step and trip, a motion in
//   flight) before its first walk, and walks only while it still holds it.
// - "Walked to the place" is not "out of the line of fire": after each walk
//   the archers and the Bot are read again where they are now, and only a
//   body no archer sees counts. An archer that moved is planned for again;
//   an unread position or enemy list is not cover.
const { normalizeMode } = require('./bot-mode')
const { unarmed } = require('./player-flee')
const { MELEE_HOLD_M, unreached } = require('./melee-hold')
const { createControlOwner, holdOf } = require('./control-owner')
const { blocked: blockedResult, interrupted, completed, failed } = require('./return/return-result')

const ARCHER = /^minecraft:(?:skeleton|stray|bogged|pillager|witch|blaze|ghast)$/
const FLYER = /^minecraft:(?:ghast|blaze)$/
const FLYER_HIGH = 2.5
// A witch throws potions from close by, so it counts from sword reach (3 m).
const nearOf = actor => String(actor?.entityType ?? '') === 'minecraft:witch' ? 3 : NEAR_M
// Ghasts fire from beyond 20 m over open nether terrain.
const farOf = actor => String(actor?.entityType ?? '') === 'minecraft:ghast' ? 40 : FAR_M
const HIT_MS = 4000, NEAR_M = 4, FAR_M = 20, REACH_CELLS = 8, TRIES = 3
// One walk: at most 12.3 s once it has started (player-scaffold-ports.js walk).
const WALK_MS = 14000
// Hits that keep coming while no archer is in a straight line of sight: arrows arc over a rim the straight line meets.
// A bogged 10-11 m off and 3 m above shot the Bot in the base's dug ground from 16.6 to none in 49 s while every hit
// note said 「射線 unseen_by_2」 and no cover was taken (live 2026-12-11 21:56:38-21:57:26 JST, (15339, 69, 11523)).
// UNSEEN_HITS hits within UNSEEN_HITS_MS lay the wall, with the cell over the head, toward the nearest such archer.
const UNSEEN_HITS = 3, UNSEEN_HITS_MS = 8000
const hasBow = inventory => { const items = inventory?.items ?? []; return items.some(item => item?.name === 'minecraft:bow' && item.count > 0) && items.some(item => item?.name === 'minecraft:arrow' && item.count > 0) }
const eyeOf = actor => ({ x: actor.position.x, y: actor.position.y + (String(actor?.entityType ?? '') === 'minecraft:ghast' ? 2.0 : 1.6), z: actor.position.z })

// Archers that see the body standing with its feet at `feet` (eye or centre).
function exposedTo (feet, archers, sight) {
  const eye = { x: feet.x, y: feet.y + 1.62, z: feet.z }, centre = { x: feet.x, y: feet.y + 0.9, z: feet.z }
  return archers.filter(actor => sight(eyeOf(actor), eye) !== false || sight(eyeOf(actor), centre) !== false)
}

// The nearest walkable cells (in walking order) that none of the archers sees.
function coverCells ({ feet, cells, archers, sight, limit = TRIES }) {
  const found = []
  const home = { x: Math.floor(feet.x), y: Math.floor(feet.y + 0.001), z: Math.floor(feet.z) }
  for (const cell of cells) {
    if (cell.x === home.x && cell.y === home.y && cell.z === home.z) continue
    if (Math.max(Math.abs(cell.x - home.x), Math.abs(cell.z - home.z)) > REACH_CELLS) continue
    if (exposedTo({ x: cell.x + 0.5, y: cell.y, z: cell.z + 0.5 }, archers, sight).length) continue
    found.push(cell)
    if (found.length >= limit) break
  }
  return found
}

// Fallback when open terrain (e.g. a nether ledge) has no fully occluded cell:
// safe walkable cells that put distance between us and flying shooters.
function retreatCells ({ feet, cells, archers, limit = TRIES }) {
  if (!archers.length) return []
  const home = { x: Math.floor(feet.x), y: Math.floor(feet.y + 0.001), z: Math.floor(feet.z) }
  const dist = (p, a) => Math.hypot(a.position.x - p.x, a.position.y - p.y, a.position.z - p.z)
  const minHere = Math.min(...archers.map(a => dist(feet, a)))
  const scored = []
  for (const cell of cells) {
    if (cell.x === home.x && cell.y === home.y && cell.z === home.z) continue
    if (Math.max(Math.abs(cell.x - home.x), Math.abs(cell.z - home.z)) > REACH_CELLS) continue
    const p = { x: cell.x + 0.5, y: cell.y, z: cell.z + 0.5 }
    const gain = Math.min(...archers.map(a => dist(p, a))) - minHere
    if (gain < 1.5) continue
    scored.push({ cell, gain })
  }
  scored.sort((a, b) => b.gain - a.gain)
  return scored.slice(0, limit).map(item => item.cell)
}

function createPlayerCover ({ getMode, shared, agent = null, hold = null, getState, hostiles, sight, cells, walk, place = null, blocked = () => false, disposed = () => false, log = () => {}, now = Date.now, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)), owner = createControlOwner({ shared, now, sleep }) }) {
  let busy = false, restUntil = 0, last = null, saidAt = -Infinity
  // The times of the last hits read (shared.recentDamageNoPrimary.at), newest last.
  const hits = []
  // Why the last tick did not run, for the hit note (damage-note.js).
  let skip = null
  const inPlay = () => !disposed() && normalizeMode(getMode()) === 'player' && shared.playerWanted === true
  // What can still send when a run takes the input, and how each is asked to stop (control-owner.js handoff; cover-ports.js).
  const input = hold ?? holdOf({ work: { on: () => agent.running(), stop: reason => agent.stop(reason) }, fight: { on: () => owner.held() } })
  const isArcher = actor => ARCHER.test(String(actor.entityType ?? '')) || actor.tridentThrower === true
  // Where the Bot and the archers are now, from received data; null while either is not read.
  function view () {
    const state = getState(), seen = hostiles()
    if (!(state?.health > 0) || !state.position || state.inventory == null || !Array.isArray(seen)) return null
    const feet = { x: state.position.x, y: state.position.y - 1.62, z: state.position.z }
    const range = actor => Math.hypot(actor.position.x - feet.x, actor.position.y - feet.y, actor.position.z - feet.z)
    const within = seen.filter(actor => actor?.position && isArcher(actor) && range(actor) <= farOf(actor))
    return { state, feet, range, within, far: within.filter(actor => range(actor) > nearOf(actor)), seenBy: exposedTo(feet, within, sight) }
  }

  // The body's two cells beside the feet on the archer's side (the longer axis toward it), body cell first so the head
  // cell has a block under it. Returns how many blocks were laid.
  // A shooter flying more than FLYER_HIGH over the feet also gets the cell over the head-high one on its side.
  // A placement refused because a hit moved the body (「操作中にプレイヤー位置が30cmを超えて変わりました」) is tried again once
  // from where the body is now: the wall cells were the old feet's, and 「間にブロックを 0 個」 followed while a ghast's
  // fireballs took 13.8 → 3.9 (live 2026-12-11 03:10:44-03:10:49 JST, nether (1952, 56, 1818)).
  const wallOf = (feet, archer, high = false) => {
    const dx = archer.position.x - feet.x, dz = archer.position.z - feet.z
    const [sx, sz] = Math.abs(dx) >= Math.abs(dz) ? [Math.sign(dx) || 1, 0] : [0, Math.sign(dz) || 1]
    const base = { x: Math.floor(feet.x) + sx, y: Math.floor(feet.y + 0.001), z: Math.floor(feet.z) + sz }
    const wall = [base, { ...base, y: base.y + 1 }]
    if (high || archer.position.y - feet.y > FLYER_HIGH) wall.push({ ...base, y: base.y + 2 })
    return wall
  }
  async function wallUp (feet, archer, lease, high = false) {
    let wall = wallOf(feet, archer, high), laid = 0, again = true
    for (let i = 0; i < wall.length; i++) {
      if (disposed() || lease.lost()) break
      let ok = false
      try { ok = await place(wall[i], lease) === true } catch { ok = false }
      if (ok) { laid++; continue }
      const now = again ? view() : null
      if (!now) continue
      const moved = Math.hypot(now.feet.x - feet.x, now.feet.z - feet.z) >= 0.3 || Math.abs(now.feet.y - feet.y) >= 0.5
      if (!moved) continue
      again = false
      const shooter = now.within.find(actor => actor.runtimeId === archer.runtimeId) ?? archer
      wall = wallOf(now.feet, shooter, high); feet = now.feet; i = -1; laid = 0
    }
    return laid
  }

  async function layWall (name, feet, archer, lease, distance, unseen = false) {
    let laid = await wallUp(feet, archer, lease, unseen)
    // The side already stands (a hole's rim): an arrow that still comes falls from above, so the cell over the head is laid.
    if (unseen && !laid && !disposed() && !lease.lost()) {
      try { if (await place({ x: Math.floor(feet.x), y: Math.floor(feet.y + 0.001) + 2, z: Math.floor(feet.z) }, lease) === true) laid = 1 } catch {}
    }
    const after = view()
    restUntil = now() + (unseen ? (laid ? 3000 : 10000) : laid && after && !after.seenBy.length ? 2000 : 5000)
    last = laid && after && !after.seenBy.length ? completed('WALLED', { evidence: { lease: lease.id, laid, unseen } }) : failed('NO_COVER', { evidence: { lease: lease.id, laid, unseen } })
    log(unseen ? `プレイヤーモード: 見通しの外の ${name}（${distance.toFixed(1)}m）から撃たれ続けているため、その側と頭の上の横にブロックを ${laid} 個置きました` : `プレイヤーモード: ${name}（${distance.toFixed(1)}m）の射線から外れられる場所がないため、間にブロックを ${laid} 個置きました${last.code === 'WALLED' ? '（射線が切れました）' : ''}`)
    return last.code === 'WALLED'
  }

  // The blazes' pit by the spawner (nether/blaze-post.js) is the one covered place there: a cover walk cut the walks
  // into it short and would take the Bot out of it (live 2026-12-10 05:05:47 and 05:07:45 JST, 「射線から外れます」).
  // Stood down while the Bot stands in the pit (marked within 3 s) or walks in or digs it (gateRetreat, nether).
  const blazePost = () => {
    const inside = Number(shared.netherBlazePost?.inside?.at ?? NaN)
    if (now() - inside >= 0 && now() - inside <= 3000) return true
    const lidded = Number(shared.netherGhastPit?.inside?.at ?? NaN) // the same for the pit under a ghast (nether/ghast-pit.js)
    if (now() - lidded >= 0 && now() - lidded <= 3000) return true
    if (!(Number(shared.gateRetreat?.until ?? 0) > now())) return false
    try { return getState?.()?.dimension === 'nether' } catch { return false }
  }
  // In the pearl hunt's hole (nether/pearl-post.js) or pushed to its edge: the wall is laid there, never a walk out of
  // it. Live 2027-01-02 06:49:14 JST a ghast's fireball came in, the walk led out among fifteen zombified piglins and
  // the Bot was dead seven seconds later.
  const inHole = (state, feet) => state.dimension === 'nether' && (shared.netherPearlPost?.cells ?? []).some(c =>
    Math.hypot(c.x + 0.5 - feet.x, c.z + 0.5 - feet.z) <= 1.5 && Math.abs(c.y - feet.y) <= 1.1)
  async function tick () {
    const reason = busy ? 'busy' : !inPlay() ? 'not_playing' : now() < restUntil ? 'rest' : shared.travelNight?.cover ? 'night_pit' : blazePost() ? 'blaze_post' : blocked() ? 'blocked' : null
    if (reason) { skip = reason; return false }
    const hitAt = Number(shared.recentDamageNoPrimary?.at ?? NaN)
    if (!(now() - hitAt >= 0 && now() - hitAt <= HIT_MS)) { skip = 'no_recent_hit'; return false }
    if (!hits.includes(hitAt)) { hits.push(hitAt); if (hits.length > 8) hits.shift() }
    const first = view()
    if (!first) { skip = 'state_unknown'; return false }
    const { state, feet, range } = first
    const bowHeld = hasBow(state.inventory)
    const armed = !unarmed(state.inventory)
    // An archer within the sword's few steps of an armed Bot is fought, not walked away from (melee-hold.js): a witch
    // 3.7 m off was 「近づけない」 for want of a fight that had just been cut short.
    const near = armed ? first.far.filter(actor => first.range(actor) > MELEE_HOLD_M || unreached(shared, actor, now())) : first.far
    const seenNear = near.length ? exposedTo(feet, near, sight) : []
    // With a bow and arrows, combat answers ordinary shooters. A flying shooter
    // beyond bow range (> 32 m) cannot be answered with a bow, so still take cover.
    const archers = bowHeld ? seenNear.filter(actor => FLYER.test(String(actor.entityType ?? '')) && range(actor) > 32) : seenNear
    if (bowHeld && !archers.length) { skip = 'bow'; return false }
    if (!archers.length) {
      skip = !near.length ? 'no_archer_4_20m' : `unseen_by_${near.length}`
      const repeated = hits.filter(at => now() - at >= 0 && now() - at <= UNSEEN_HITS_MS).length >= UNSEEN_HITS
      if (bowHeld || !near.length || !repeated || typeof place !== 'function') return false
      const shooter = [...near].sort((a, b) => range(a) - range(b))[0]
      const got = owner.acquire('cover', { ms: WALK_MS, armed })
      if (!got.acquired) { skip = got.code === 'FIGHT_ON' ? 'fighting' : got.code.toLowerCase(); return false }
      const lease = got.lease
      skip = null
      busy = true
      try {
        const taken = await owner.handoff(lease, input, { reason: '見通しの外の弓の敵との間にブロックを置きます。' })
        if (!taken.ok) { restUntil = now() + 1000; last = interrupted(taken.code, { evidence: { lease: lease.id } }); return false }
        return await layWall(String(shooter.entityType ?? '').replace(/^minecraft:/, ''), feet, shooter, lease, range(shooter), true)
      } finally { lease.release(); busy = false }
    }
    const flyer = archers.some(actor => FLYER.test(String(actor.entityType ?? '')))
    // An armed fight that is on, or another walk, keeps the input (control-owner.js). Check and record are one step.
    const got = owner.acquire('cover', { ms: WALK_MS, armed })
    if (!got.acquired) { skip = got.code === 'FIGHT_ON' ? 'fighting' : got.code === 'INPUT_HELD' ? (got.holder.who === 'flee' ? 'fleeing' : `${got.holder.who}_walking`) : got.code.toLowerCase(); return false }
    const lease = got.lease
    skip = null
    busy = true
    try {
      const name = String(archers[0].entityType).replace(/^minecraft:/, '')
      const initialCells = [...cells(state.position)]
      const held = inHole(state, feet)
      const coverFound = held ? [] : coverCells({ feet, cells: initialCells, archers: bowHeld ? archers : near, sight, limit: 1 })
      const retreatFound = !held && !coverFound.length && flyer ? retreatCells({ feet, cells: initialCells, archers, limit: 1 }) : []
      if (!coverFound.length && !retreatFound.length) {
        // No cover to walk to: the cover is laid instead, two blocks on the side the archer shoots from. A skeleton 6 m
        // off and 3 m below, out of the sword's reach and with nowhere to step behind, shot the Bot from 7 health to
        // none in 30 s while it stood (live 2026-12-08 17:53:54-17:54:24 JST, (15358, 76, 11541)).
        // A ghast too (live 2026-12-09 19:11:44-19:12:31 JST, nether (1951, 67, 1517) over lava: no cover cell, the walks
        // refused, 「射線から外れられる場所が近くにありません」 four times, fireballs 16 → 0 while it stood).
        if (typeof place === 'function') {
          const taken = await owner.handoff(lease, input, { reason: '弓の敵との間にブロックを置きます。' })
          if (taken.ok) return await layWall(name, feet, archers[0], lease, range(archers[0]))
        }
        restUntil = now() + 10000
        last = failed('NO_COVER', { evidence: { lease: lease.id } })
        log(`プレイヤーモード: ${name} の射線から外れられる場所が近くにありません（${range(archers[0]).toFixed(1)}m）`)
        return false
      }
      // The work, the expedition's step and trip and a motion in flight are stopped, and seen stopped, first.
      const taken = await owner.handoff(lease, input, { reason: '弓の敵の射線から外れます。' })
      if (!taken.ok) {
        last = taken.code === 'HANDOFF_INCOMPLETE' ? blockedResult(taken.code, { kind: 'owner_released' }, { evidence: { lease: lease.id, holding: taken.holding } }) : interrupted(taken.code, { evidence: { lease: lease.id } })
        restUntil = now() + 1000
        if (now() - saidAt >= 10000) { saidAt = now(); log(taken.code === 'HANDOFF_INCOMPLETE' ? `プレイヤーモード: 前の操作（${taken.holding.join('・')}）がまだ入力を持っているため、射線から外れる歩きを始めません（HANDOFF_INCOMPLETE、操作権 ${lease.id}）` : `プレイヤーモード: 射線から外れる歩きをやめました（${taken.code}、操作権 ${lease.id}）`) }
        return false
      }
      log(`プレイヤーモード: ${armed ? '近づけない' : '武器がなく戦えない'} ${name}（${range(archers[0]).toFixed(1)}m）に撃たれているため、射線から外れます`)
      const tried = new Set()
      let stillSeen = null
      for (let attempt = 0; attempt < TRIES && inPlay(); attempt++) {
        // The archers move: each walk is planned from where they and the Bot are now.
        const here = view()
        if (!here) { last = failed('COVER_UNKNOWN', { evidence: { lease: lease.id } }); break }
        const hereCells = [...cells(here.state.position)]
        const activeArchers = bowHeld ? here.within.filter(actor => FLYER.test(String(actor.entityType ?? '')) && here.range(actor) > 32) : here.within
        const targetArchers = activeArchers.length ? activeArchers : here.within
        const coverPool = coverCells({ feet: here.feet, cells: hereCells, archers: targetArchers, sight, limit: TRIES + tried.size })
        const retreatPool = !coverPool.length && flyer ? retreatCells({ feet: here.feet, cells: hereCells, archers: targetArchers, limit: TRIES + tried.size }) : []
        const usedRetreat = !coverPool.length && retreatPool.length > 0
        const cell = (coverPool.length ? coverPool : retreatPool).find(found => !tried.has(`${found.x},${found.y},${found.z}`))
        if (!cell) break
        tried.add(`${cell.x},${cell.y},${cell.z}`)
        if (!lease.renew(WALK_MS)) { last = interrupted(lease.lost() ?? 'LEASE_RELEASED', { evidence: { lease: lease.id } }); return false }
        let arrived = false
        try { arrived = await walk({ x: cell.x + 0.5, y: cell.y, z: cell.z + 0.5 }, lease, { sprint: true }) === true } catch { arrived = false }
        // Judged by where the Bot and the archers are now, not by the arrival: a walk cut short
        // may have left the line of fire, and one that arrived may stand in a new one.
        const after = view(), code = lease.lost()
        // A run that lost the input ends here; what it walked stays walked, and the next run reads the state anew.
        if (code) {
          last = interrupted(code, { progress: { walks: attempt + 1 }, evidence: { lease: lease.id, covered: after ? after.seenBy.length === 0 : null } })
          if (now() - saidAt >= 10000) { saidAt = now(); log(`プレイヤーモード: 射線から外れる歩きをやめました（${code}、操作権 ${lease.id}）`) }
          return false
        }
        const backedOff = usedRetreat && arrived && after && targetArchers.length > 0 && Math.min(...targetArchers.map(a => Math.hypot(a.position.x - after.feet.x, a.position.y - after.feet.y, a.position.z - after.feet.z))) >= Math.min(...targetArchers.map(a => here.range(a))) + 1.2
        if (after && (!after.seenBy.length || backedOff)) {
          restUntil = now() + 2000
          last = completed(after.within.length ? 'COVERED' : 'ARCHER_GONE', { progress: { walks: attempt + 1 }, evidence: { lease: lease.id, arrived, archers: after.within.length } })
          log(after.within.length ? 'プレイヤーモード: 射線から外れました' : 'プレイヤーモード: 撃っていた弓の敵が近くにいなくなりました')
          return true
        }
        if (!after) { last = failed('COVER_UNKNOWN', { evidence: { lease: lease.id } }); break }
        stillSeen = arrived ? String(after.seenBy[0].entityType ?? '').replace(/^minecraft:/, '') : null
      }
      restUntil = now() + 5000
      if (last?.code !== 'COVER_UNKNOWN') last = failed(stillSeen ? 'STILL_EXPOSED' : 'COVER_NOT_REACHED', { progress: { walks: tried.size }, evidence: { lease: lease.id } })
      log(last.code === 'COVER_UNKNOWN' ? 'プレイヤーモード: 位置か敵の受信がなく、射線から外れたか確かめられません' : stillSeen ? `プレイヤーモード: 歩いた先でも ${stillSeen} の射線が通っています` : 'プレイヤーモード: 射線から外れる場所へ歩けませんでした')
      // No walk led out of the line of fire: the wall is laid from where the Bot stands now (the input is still held).
      // Over lava every walk was refused for its prediction and the Bot stood in a ghast's fire (live 2026-12-09 19:11:44).
      const still = last.code !== 'COVER_UNKNOWN' && typeof place === 'function' && !lease.lost() ? view() : null
      const shooter = still?.seenBy?.[0]
      if (shooter) {
        const walked = last
        if (await layWall(String(shooter.entityType ?? '').replace(/^minecraft:/, ''), still.feet, shooter, lease, still.range(shooter))) return true
        // Nothing laid: the walk's own answer stands.
        if (!last?.evidence?.laid) last = walked
      }
      return false
    } finally { lease.release(); busy = false }
  }

  return { tick, status: () => ({ active: busy, reason: busy ? '弓の敵の射線から外れています。' : null, skip, last }) }
}

module.exports = { createPlayerCover, coverCells, retreatCells, exposedTo }
