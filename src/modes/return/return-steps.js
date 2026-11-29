'use strict'

// The stages of the return to the base (return-goal.js). Each stage reads the
// received state, does one piece with the ordinary operations and answers with
// a result (return-result.js); `next` names the stage to go to when it is not
// the one after. A stage whose precondition is gone sends the goal back to the
// stage that makes it (in water again: back to "surface").
const { completed, partial, blocked, failed, interrupted, cancelled } = require('./return-result')
const { low } = require('../low-block')
const { underCover } = require('../player-surface')
const { openAccess } = require('../../actions/open-face')
const { chestShut } = require('../chest-lid')
const { knownSlots } = require('../base-chests')
const { pairedChest: pairOf } = require('../chest-pair')
const { refreshCapacity, rememberFull } = require('./return-capacity')

const CHEST = 'minecraft:chest'
const ARRIVE_M = 20, REACH_M = 4, CLOSE_M = 6, FAR_M = 1024, MAX_BUILT = 3, EYE = 1.62, STANDS = 6
// A trip may take 2 s per metre, between 5 and 20 minutes, and goes on while it
// gets 8 m closer every 4 minutes (player-base.js history: live 2026-11-17 20:36 JST).
// More than this over or under the chest, "within 20 m" is not at the base: the
// way there is one that digs and stacks. A trip that ends with no way on within
// BUILD_M of the base is followed by the same.
const LEVEL_M = 6, BUILD_M = 48
const TRAVEL_MS = 300000, TRAVEL_MAX_MS = 1200000, STALL_MS = 240000, STALL_M = 8, MS_PER_M = 2000

const flat = (a, b) => Math.hypot(a.x - b.x, a.z - b.z)
const same = (a, b) => !!a && !!b && a.x === b.x && a.y === b.y && a.z === b.z
const area = (point, size) => point ? `${Math.floor(point.x / size)},${Math.floor(point.y / size)},${Math.floor(point.z / size)}` : '?'
// From the eyes to the middle of the chest: a chest high above or far below is not within reach.
const reach = (at, eye) => Math.hypot(at.x + 0.5 - eye.x, at.y + 0.5 - eye.y, at.z + 0.5 - eye.z)
const total = stacks => stacks.reduce((sum, stack) => sum + stack.count, 0)

// Cells to stand in beside the chest: received solid ground (not a chest or
// another low block) and two received open cells.
function standsBeside (getBlock, chest) {
  const out = []
  const open = (x, y, z) => { const found = getBlock(x, y, z); return found?.known === true && found.boundingBox !== 'block' && !/water|lava/.test(found.name ?? '') }
  const solid = (x, y, z) => { const found = getBlock(x, y, z); return found?.known === true && found.boundingBox === 'block' && !low(found) }
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1], [2, 0], [-2, 0], [0, 2], [0, -2], [1, 1], [-1, -1], [1, -1], [-1, 1]]) {
    for (const dy of [0, -1, 1]) {
      const x = chest.x + dx, y = chest.y + dy, z = chest.z + dz
      if (solid(x, y - 1, z) && open(x, y, z) && open(x, y + 1, z)) { out.push({ x: x + 0.5, y, z: z + 0.5 }); break }
    }
  }
  return out
}

function createReturnSteps ({ goal, ports, flow }) {
  const { getBlock, getPosition, getFeet, getInventory, policy, moves, chests } = ports
  const { ok, interrupter, say, now, sleep } = flow
  const g = goal // read through a function: the runner replaces the goal object
  const isChest = at => { const found = getBlock(at.x, at.y, at.z); return found?.known === true && found.name === CHEST }
  const gone = at => { const found = getBlock(at.x, at.y, at.z); return found?.known === true && found.name !== CHEST }
  const aborted = () => !ok() || !!interrupter()
  // Why a step ended without its end condition, when it was not its own failure.
  const stopped = code => !ok() ? cancelled('RETURN_CANCELLED') : interrupter() ? interrupted(code, { detail: interrupter() }) : null
  const inList = (list, at) => list.some(entry => same(entry, at))
  const received = at => getBlock(at.x, at.y, at.z)?.known === true
  // To `target` by a route that digs and stacks; true when `done` holds for the cell the Bot then stands in.
  const built = async (target, done) => {
    if (typeof moves.build !== 'function') return false
    let out = null
    try { out = await moves.build({ x: target.x, y: target.y, z: target.z }, { done, aborted }) } catch { out = null }
    return out?.ok === true
  }
  // The cells the Bot stands in and on are received.
  const standingCells = () => { const feet = getFeet(); if (!feet) return []; const x = Math.floor(feet.x), y = Math.floor(feet.y + 0.05), z = Math.floor(feet.z); return [-1, 0, 1].map(dy => ({ x, y: y + dy, z })) }
  const unseen = at => blocked('TERRAIN_UNKNOWN', { kind: 'terrain_received', timeoutMs: 10000, terrainCells: [{ x: at.x, y: at.y, z: at.z }] }, { evidence: { chest: at, state: { at: area(getFeet(), 16) } } })
  // Why the open click cannot be sent from here (too far, or no clear line to
  // the chest), by the open operation's own preview; null when it can.
  const away = at => chests.hands.access ? chests.hands.access(at) : reach(at, getPosition()) > REACH_M ? 'CONTAINER_NOT_IN_REACH' : null
  const read = pos => getBlock(pos.x, pos.y, pos.z)
  const opensFrom = (stand, at) => !openAccess(read, { x: stand.x, y: stand.y + EYE, z: stand.z }, at)
  const listed = (list, at) => { if (!inList(list, at)) list.push({ x: at.x, y: at.y, z: at.z }) }
  // The halves of a large chest are one container: what is known of one half
  // (full, would not open, could not be got to) holds for the other.
  const either = (list, at) => { const pair = pairOf(getBlock, at, chests.hands.contents); return inList(list, at) || (!!pair && inList(list, pair)) }
  // The received slots of a chest: its own, or those of the other half of a large chest (base-chests.js).
  const slotsOf = at => knownSlots(getBlock, chests.hands.contents, at)
  const capacity = () => ({ getBlock, contents: chests.hands.contents, cargo: policy.cargo() })
  // A chest under a whole block does not open (chest-lid.js): it is not walked to,
  // not clicked and not counted as a failure. Said once for each chest.
  const told = new Set()
  const shut = at => {
    const by = chestShut(getBlock, at, chests.hands.contents)
    if (by && !told.has(`${at.x},${at.y},${at.z}`)) { told.add(`${at.x},${at.y},${at.z}`); say(`チェスト (${at.x}, ${at.y}, ${at.z}) は、真上 (${by.at.x}, ${by.at.y}, ${by.at.z}) の ${String(by.name).replace('minecraft:', '')} でふたが開かないため使いません`) }
    return !!by
  }

  // The base is the chests standing there, not the one cell on record. When the
  // chest on record is gone, another chest of the base takes its place on the
  // record; a new one is made only when none stands (live 2026-11-19 18:26 JST:
  // the chest on record had been blown up, four chests stood in the house 10 m
  // away, and every trip ended 「拠点のチェストを作る木がありません」).
  async function moved (at) {
    const next = [...chests.spares(), ...(chests.all?.() ?? [])].find(other => !same(other, at) && isChest(other) && !shut(other)) ?? null
    if (!next) { say('拠点のチェストがなくなっていたため、作り直します'); return null }
    say(`拠点のチェスト (${at.x}, ${at.y}, ${at.z}) がなくなっていたため、拠点に立っているチェスト (${next.x}, ${next.y}, ${next.z}) を使います`)
    const recorded = typeof policy.record === 'function' ? await policy.record(next) : null
    return recorded ?? { x: next.x, y: next.y, z: next.z }
  }

  async function observe () {
    if (aborted()) return stopped('OBSERVE_INTERRUPTED')
    const position = getPosition()
    if (!position) return blocked('POSITION_UNKNOWN', { kind: 'time', ms: 5000 })
    if (!getInventory()) return blocked('INVENTORY_UNKNOWN', { kind: 'inventory_update', timeoutMs: 30000 })
    // Right after a reconnection the position is there before the terrain: nothing
    // is decided from blocks that are not received (live 2026-11-18 03:28:43 JST,
    // 2.3 s before the world was joined: "under the open sky" at y -49, "near the
    // base" 131 m under it, three walks refused within 20 ms).
    const terrainCells = standingCells()
    if (!terrainCells.length || !terrainCells.every(received)) return blocked('TERRAIN_UNKNOWN', { kind: 'terrain_received', timeoutMs: 10000, terrainCells }, { evidence: { state: { at: area(position, 16) } } })
    // The base is in the overworld: from another dimension the goal is held until the dimension changes.
    const dimension = ports.dimension?.()
    if (typeof dimension === 'string' && dimension !== 'overworld') return { ...failed('BASE_IN_OTHER_DIMENSION', { detail: dimension, evidence: { state: { dimension } } }), hold: true }
    const cargo = policy.cargo()
    g().remaining = { stacks: cargo.length, items: total(cargo) }
    // Nothing to bank and nothing to take out (a death took it all): the goal is met as it stands.
    if (!cargo.length && !policy.restockWanted()) return { ...completed('NOTHING_TO_BANK'), next: 'replan' }
    return completed('OBSERVED', { evidence: { cargo: g().remaining } })
  }

  // Under the open sky and on dry land: where a long trip can start.
  async function surface () {
    if (aborted()) return stopped('CLIMB_INTERRUPTED')
    const here = () => getPosition()
    if (underCover(getBlock, here())) {
      say('地上へ出ます')
      let out = null
      try { out = await moves.climb(aborted) } catch (error) { out = { ok: false, reason: String(error?.message ?? error).slice(0, 80) } }
      if (aborted()) return stopped('CLIMB_INTERRUPTED')
      if (underCover(getBlock, here())) {
        const code = String(out?.code ?? out?.reason ?? '')
        return stopped('CLIMB_INTERRUPTED') ?? (/COMBAT|INTERRUPT/.test(code) ? interrupted('CLIMB_INTERRUPTED', { detail: code }) : failed('CLIMB_FAILED', { detail: out?.reason ?? code, evidence: { state: { at: area(here(), 8), why: code.slice(0, 40) } } }))
      }
    }
    if (moves.water.needed()) {
      let out = null
      try { out = await moves.water.exit(aborted) } catch (error) { out = { ok: false, reason: String(error?.message ?? error).slice(0, 80) } }
      if (aborted()) return stopped('WATER_EXIT_INTERRUPTED')
      // Out of the water counts by the received position only; a land trip does not start from the water.
      if (moves.water.needed()) return stopped('WATER_EXIT_INTERRUPTED') ?? blocked('WATER_EXIT_FAILED', { kind: 'position_changed' }, { detail: out?.reason, evidence: { state: { at: area(here(), 4) } } })
    }
    return completed('READY_TO_TRAVEL')
  }

  async function travel () {
    if (aborted()) return stopped('TRAVEL_INTERRUPTED')
    const goalNow = g(), position = getPosition()
    if (!position) return blocked('POSITION_UNKNOWN', { kind: 'time', ms: 5000 })
    let base = goalNow.base
    if (base && flat(base, position) > FAR_M) { say(`拠点 (${base.x}, ${base.z}) が ${FAR_M}m より遠いため、ここに新しい拠点を作ります`); goalNow.base = base = null }
    if (!base) return { ...completed('NO_BASE_YET'), next: 'container' }
    // On the way round to another side of the base, being near it is not the end.
    if (!goalNow.detour && flat(base, position) <= ARRIVE_M) return completed('NEAR_BASE', { evidence: { distance: Math.round(flat(base, position)) } })
    if (underCover(getBlock, position) || moves.water.needed()) return { ...completed('START_LOST'), next: 'surface' }
    // From inside the starter house: out through its door first (house/house-exit.js).
    if (moves.house.inside()) {
      let left = false
      try { left = await moves.house.leave() } catch { left = false }
      if (aborted()) return stopped('HOUSE_EXIT_INTERRUPTED')
      if (moves.house.inside()) return stopped('HOUSE_EXIT_INTERRUPTED') ?? failed('HOUSE_EXIT_FAILED', { detail: left, evidence: { state: { at: area(position, 2) } } })
    }
    // A way round (return-runner.js): to a point beside the straight line first, then on to the base from there.
    if (goalNow.detour && flat(goalNow.detour, getPosition()) <= ARRIVE_M + 4) goalNow.detour = null
    const round = goalNow.detour, to = round ?? base
    const from = flat(to, getPosition())
    say(round ? `回り道の地点 (${to.x}, ${to.z}) へ移動しています（残り ${Math.round(from)}m）` : `拠点 (${base.x}, ${base.y}, ${base.z}) へ移動しています（残り ${Math.round(from)}m）`)
    let trip
    try { trip = await moves.travel.to({ destination: { x: to.x, z: to.z } }, { aborted }) } catch (error) {
      return stopped('TRAVEL_INTERRUPTED') ?? blocked(typeof error?.code === 'string' ? error.code : 'TRAVEL_START_REFUSED', { kind: 'owner_released', timeoutMs: 10000 }, { detail: error?.message, evidence: { state: { at: area(getPosition(), 16) } } })
    }
    if (!ok()) return stopped('TRAVEL_INTERRUPTED')
    trip = trip ?? moves.travel.status()
    const sameTrip = current => current?.startedAt === trip?.startedAt && current?.operationId === trip?.operationId && JSON.stringify(current?.destination) === JSON.stringify(trip?.destination)
    const until = now() + Math.min(TRAVEL_MAX_MS, Math.max(TRAVEL_MS, from * MS_PER_M))
    let best = from, bestAt = now()
    while (!aborted() && now() < until && now() - bestAt < STALL_MS && moves.travel.status()?.busy) {
      await sleep(1000)
      if (aborted()) break
      const left = flat(to, getPosition())
      if (left < best - STALL_M) { best = left; bestAt = now() }
    }
    const interruption = stopped('TRAVEL_INTERRUPTED')
    const why = moves.travel.status()?.reason ?? null
    // A fight stops this trip before replanning it. Cleanup is allowed only
    // for this still-current goal and trip, never a newer owner's journey.
    if (ok() && moves.travel.status()?.busy && sameTrip(moves.travel.status())) { try { await moves.travel.cancel() } catch {} }
    if (aborted()) return stopped('TRAVEL_INTERRUPTED')
    if (interruption) return interruption
    const left = flat(to, getPosition()), moved = from - left
    if (round) {
      goalNow.detour = null
      const cut = stopped('TRAVEL_INTERRUPTED')
      if (cut) return cut
      return moved >= STALL_M ? partial('DETOUR_WALKED', { progress: { moved: Math.round(moved) } }) : failed('DETOUR_NO_PROGRESS', { detail: why, evidence: { reason: why, state: { at: area(getPosition(), 16), why } } })
    }
    if (left <= ARRIVE_M) return completed('NEAR_BASE', { progress: { moved: Math.round(moved) }, evidence: { distance: Math.round(left) } })
    const cut = stopped('TRAVEL_INTERRUPTED')
    if (cut) return { ...cut, progress: { moved: Math.round(moved) } }
    // Closer by a real distance: the rest of the way is planned again from here.
    if (moved >= STALL_M) return partial('TRAVEL_SHORT', { progress: { moved: Math.round(moved) }, remaining: { distance: Math.round(left) }, evidence: { reason: why } })
    // No way on by walking, and the base is near: a route that digs and stacks (movement/build-route.js).
    if (left <= BUILD_M && await built(base, cell => flat(cell, base) <= ARRIVE_M - 4 && Math.abs(cell.y - base.y) <= LEVEL_M) && flat(base, getPosition()) <= ARRIVE_M) return completed('NEAR_BASE', { progress: { moved: Math.round(from - flat(base, getPosition())) }, evidence: { distance: Math.round(flat(base, getPosition())), by: 'build_route' } })
    if (aborted()) return stopped('TRAVEL_INTERRUPTED')
    return failed('TRAVEL_NO_PROGRESS', { remaining: { distance: Math.round(left) }, detail: why, evidence: { reason: why, state: { at: area(getPosition(), 16), why } } })
  }

  // "Arrived" (within 20 m) is not "at the chest": the end is a place the open
  // click can be sent from (within reach, with a clear line to the chest).
  // Hops over received ground, the house's porch walk, the door, then the
  // cells beside the chest, the ones the chest opens from first. When none of
  // them works from inside the house, out through the door and once more
  // (live 2026-11-18 03:16 JST: the chests outside the south wall were tried
  // from inside, 「視線が遮られているか、未取得です」 every time).
  async function approach () {
    if (aborted()) return stopped('APPROACH_INTERRUPTED')
    const goalNow = g(), at = goalNow.target ?? goalNow.base
    if (!at) return { ...completed('NO_BASE_YET'), next: 'container' }
    // The trip ends by the base chest, so "too far" is measured from it as well: a
    // chosen chest behind the base is walked to from here (live 2026-11-18 17:18 JST:
    // 17 m from the base chest and 21 m from the chosen one, TOO_FAR and NEAR_BASE
    // answered each other without end).
    if (goalNow.base && flat(goalNow.base, getPosition()) > ARRIVE_M && flat(at, getPosition()) > ARRIVE_M) return { ...completed('TOO_FAR'), next: 'travel' }
    if (!received(at)) return unseen(at)
    if (gone(at)) {
      if (same(at, goalNow.base)) goalNow.base = await moved(at)
      goalNow.target = null
      return { ...completed('CHEST_GONE'), next: 'container' }
    }
    // Blocked from above since it was chosen (or the base's own chest): another one is chosen.
    if (shut(at)) { goalNow.target = null; return { ...completed('CHEST_SHUT'), next: 'container' } }
    if (moves.water.needed()) return { ...completed('START_LOST'), next: 'surface' }
    // Arrived by the flat distance only, far over or under the chest (live
    // 2026-11-18 15:30:43 JST: 17 m from it and 14 blocks over it, on ground
    // with no walk down): the way to its level digs and stacks.
    // The nearest cell can be on the other side of the house wall. A built
    // route needs to end where the existing open click can see the chest.
    const beside = cell => opensFrom({ x: cell.x + 0.5, y: cell.y, z: cell.z + 0.5 }, at)
    let tried = false
    const byBuild = async () => { if (tried || !away(at) || aborted()) return; tried = true; await built(at, beside) }
    if (Math.abs((getFeet()?.y ?? at.y) - at.y) > LEVEL_M) await byBuild()
    if (aborted()) return stopped('APPROACH_INTERRUPTED')
    if (away(at) && flat(at, getPosition()) > CLOSE_M) { try { await moves.approach(at, CLOSE_M) } catch {} }
    if (aborted()) return stopped('APPROACH_INTERRUPTED')
    if (away(at) && flat(at, getPosition()) > CLOSE_M && !aborted()) { try { await moves.porchWalk() } catch {} }
    if (aborted()) return stopped('APPROACH_INTERRUPTED')
    if (away(at) && !aborted()) { try { await moves.door() } catch {} }
    if (aborted()) return stopped('APPROACH_INTERRUPTED')
    const stands = async () => {
      const all = standsBeside(getBlock, at)
      for (const stand of [...all.filter(stand => opensFrom(stand, at)), ...all.filter(stand => !opensFrom(stand, at))].slice(0, STANDS)) {
        if (aborted() || !away(at)) return
        if (flat(stand, getFeet()) <= 0.45 && Math.abs(stand.y - getFeet().y) < 0.6) continue
        try { await moves.walk(stand) } catch {}
      }
    }
    await stands()
    if (aborted()) return stopped('APPROACH_INTERRUPTED')
    if (away(at) && !aborted() && moves.house.inside()) {
      try { await moves.house.leave() } catch {}
      if (aborted()) return stopped('APPROACH_INTERRUPTED')
      if (!moves.house.inside()) await stands()
    }
    // No walk got there: a route that digs and stacks, then the cells beside the chest once more.
    if (away(at) && !tried && !moves.house.inside()) { await byBuild(); if (!aborted()) await stands() }
    if (aborted()) return stopped('APPROACH_INTERRUPTED')
    const why = away(at)
    if (!why) return completed('AT_CHEST', { evidence: { chest: at, distance: Math.round(reach(at, getPosition()) * 10) / 10 } })
    return stopped('APPROACH_INTERRUPTED') ?? failed('CHEST_UNREACHED', { detail: why, remaining: { distance: Math.round(reach(at, getPosition())) }, evidence: { chest: at, state: { at: area(getFeet(), 4), why } } })
  }

  // A chest whose received slots show room; a new one when every known chest
  // is full (by its received slots) or would not open from beside it.
  async function container () {
    if (aborted()) return stopped('CONTAINER_INTERRUPTED')
    const goalNow = g()
    refreshCapacity(goalNow, capacity())
    // Only taking out: no chest with room is needed, and none is built.
    if (!policy.cargo().length && getInventory()) return { ...completed('NOTHING_TO_STORE'), next: 'verify' }
    // The base's chest, the house's second one, the one in use, and any other standing near the Bot.
    if (goalNow.base && !received(goalNow.base)) return unseen(goalNow.base)
    if (goalNow.base && gone(goalNow.base)) { goalNow.base = await moved(goalNow.base); if (aborted()) return stopped('CONTAINER_INTERRUPTED') }
    const known = goalNow.base ? [goalNow.base, ...chests.spares(), ...(goalNow.target ? [goalNow.target] : []), ...(chests.near?.() ?? [])].filter((at, index, all) => all.findIndex(other => same(other, at)) === index) : []
    const full = at => either(goalNow.full, at)
    const usable = known.filter(at => isChest(at) && !chests.pending?.(at) && !shut(at) && !full(at) && !either(goalNow.unopened, at) && !either(goalNow.unreached, at))
    for (const at of usable) {
      if (aborted()) return stopped('CONTAINER_INTERRUPTED')
      if (full(at)) continue // the other half of one found full just now
      if (away(at)) { goalNow.target = at; return { ...completed('CHEST_CHOSEN'), next: 'approach' } }
      const seen = await chests.hands.inspect(at, { aborted, cargo: () => policy.cargo() })
      if (aborted()) return stopped('CONTAINER_INTERRUPTED')
      if (seen.status !== 'completed') return { ...seen, evidence: { ...seen.evidence, chest: at, state: { at: area(getFeet(), 4) } } }
      if (seen.evidence?.room > 0) { goalNow.target = at; return completed('CHEST_HAS_ROOM', { evidence: seen.evidence }) }
      if (seen.evidence?.mayMerge && !either(goalNow.mergeTried ?? [], at)) {
        goalNow.mergeTried = [...(goalNow.mergeTried ?? []), { x: at.x, y: at.y, z: at.z }]
        goalNow.target = at
        return completed('CHEST_CHOSEN', { evidence: seen.evidence })
      }
      say(`チェスト (${at.x}, ${at.y}, ${at.z}) は満杯です（受信した空き 0 枠）`)
      rememberFull(goalNow, at, capacity())
    }
    // A chest it could not get to is not replaced by a new one somewhere else:
    // the place is planned again later. Only where a chest was opened and
    // its received slots showed it full is a new one made beside it.
    if (known.some(at => isChest(at) && either(goalNow.unreached, at)) && !known.some(at => isChest(at) && full(at))) return failed('CHEST_UNREACHED', { retry: { kind: 'position_changed' }, evidence: { state: { at: area(getFeet(), 4) } } })
    // No chest has room and none can be made, and the kit is wanted from these
    // chests: it is taken first. The wood for the new chest may be in them, and
    // what is taken out makes room (live 2026-11-18 16:20-16:39 JST: two goals
    // to take the diamonds out ended held for a chest, with nothing taken).
    if ((!policy.canBuild() || goalNow.built >= MAX_BUILT) && goalNow.kit !== 'done' && policy.restockWanted()) { goalNow.kit = 'taking'; return { ...completed('KIT_BEFORE_STORE'), next: 'verify' } }
    // Wood held, but the house is being built or mended, or a chest just set
    // down is still to be received: that is no lack of wood, and the goal
    // wakes when it is over (live 2026-11-24 17:06 JST: 8 logs held, held as
    // NO_CHEST_MATERIAL while the house repair ran; woken only by time).
    const held = !policy.canBuild() ? policy.buildHeld?.() ?? null : null
    if (held) return failed(held, { retry: { kind: 'build_free' }, detail: held === 'HOUSE_WORK' ? '家の建築・修理の間は新しいチェストを置きません'
      : held === 'WATERGUARD_STORAGE_LIMIT' ? '設計済み30組の収納が満杯です。既存の荷物を整理する必要があります'
        : held === 'WATERGUARD_STORAGE_GROWTH' ? '設計内の次のラージチェストを増設してから収納します' : '未完成チェストの記録をまだ読めていません' })
    if (!policy.canBuild()) return failed('NO_CHEST_MATERIAL', { retry: { kind: 'supplies_changed' }, detail: !goalNow.base ? '拠点のチェストを作る木がありません' : goalNow.full.length ? '拠点のチェストが満杯で、新しいチェストを作る木がありません' : '使えるチェストがなく、新しいチェストを作る木がありません' })
    if (goalNow.built >= MAX_BUILT) return failed('CHEST_LIMIT', { retry: { kind: 'supplies_changed' } })
    // The maker answers with a chest standing near the Bot when there is one
    // it was not told to skip; only a chest that was not there before counts as built.
    const skip = [...goalNow.full, ...goalNow.unopened, ...goalNow.unreached]
    let stood = chests.near?.() ?? []
    let made = await chests.make({ full: skip, aborted })
    if (aborted()) return stopped('CONTAINER_INTERRUPTED')
    const out = !made && goalNow.base ? chests.porch() : null
    // No room for a chest here (inside the house): out through the door to the porch, and there.
    if (out && !aborted()) {
      if (moves.house.inside()) { try { await moves.house.leave() } catch {} }
      if (aborted()) return stopped('CONTAINER_INTERRUPTED')
      try { await moves.approach(out.stand, 1.5) } catch {}
      if (aborted()) return stopped('CONTAINER_INTERRUPTED')
      stood = chests.near?.() ?? []
      made = await chests.make({ full: skip, avoid: out.avoid, aborted })
      if (aborted()) return stopped('CONTAINER_INTERRUPTED')
    }
    if (!made) return stopped('CONTAINER_INTERRUPTED') ?? failed('CHEST_PLACE_FAILED', { retry: { kind: 'position_changed' }, evidence: { state: { at: area(getFeet(), 4) } } })
    const fresh = !inList(stood, made)
    if (fresh) goalNow.built++
    const recorded = await policy.record(made)
    if (aborted()) return stopped('CONTAINER_INTERRUPTED')
    goalNow.base = recorded
    goalNow.target = { x: made.x, y: made.y, z: made.z }
    // Placed or found, it is opened from a place it opens from, like any other chest.
    const code = fresh ? 'CHEST_PLACED' : 'CHEST_FOUND'
    return away(goalNow.target) ? { ...completed(code, { evidence: { chest: goalNow.target } }), next: 'approach' } : completed(code, { evidence: { chest: goalNow.target } })
  }

  async function store () {
    if (aborted()) return stopped('STORE_INTERRUPTED')
    const goalNow = g(), at = goalNow.target
    if (!at || !isChest(at)) { goalNow.target = null; return { ...completed('CHEST_GONE'), next: 'container' } }
    if (!getInventory()) return blocked('INVENTORY_UNKNOWN', { kind: 'inventory_update', timeoutMs: 30000 })
    if (!policy.cargo().length) return completed('NOTHING_LEFT')
    const out = await chests.hands.deposit(at, () => policy.cargo(), { aborted })
    if (!ok()) return stopped('STORE_INTERRUPTED')
    const moved = out.progress?.confirmedTransferred ?? 0
    // Counted once, here, whatever the rest of the answer says.
    if (moved > 0) { goalNow.progress.banked += moved; goalNow.progress.lastAt = now(); goalNow.progress.last = `${moved} 個を (${at.x}, ${at.y}, ${at.z}) に収納` }
    if (aborted()) return { ...stopped('STORE_INTERRUPTED'), progress: out.progress, evidence: out.evidence }
    if (out.code === 'CONTAINER_FULL') {
      rememberFull(goalNow, at, capacity())
      goalNow.target = null
      return { ...(moved > 0 ? partial : completed)('CONTAINER_FULL', { progress: out.progress, remaining: out.remaining, evidence: { ...out.evidence, chest: at } }), next: 'container' }
    }
    // Pushed away or the line to the chest closed since the approach: another place to stand.
    const moveOn = ['CONTAINER_NOT_IN_REACH', 'CONTAINER_NOT_VISIBLE'].includes(out.code) ? { next: 'approach' } : {}
    return { ...out, ...moveOn, evidence: { ...out.evidence, chest: at, state: { at: area(getFeet(), 4) } } }
  }

  // Nothing left to bank (by the received inventory), then the kit restocked.
  async function verify () {
    if (aborted()) return stopped('RESTOCK_INTERRUPTED')
    const goalNow = g()
    if (!getInventory()) return blocked('INVENTORY_UNKNOWN', { kind: 'inventory_update', timeoutMs: 30000 })
    const cargo = policy.cargo()
    goalNow.remaining = { stacks: cargo.length, items: total(cargo) }
    // The kit before the cargo (container): what cannot be stored yet stays held.
    const first = goalNow.kit === 'taking'
    if (cargo.length && !first) return { ...failed('CARGO_REMAINS', { remaining: goalNow.remaining, evidence: { chest: goalNow.target, state: { items: goalNow.remaining.items } } }), next: goalNow.target ? 'store' : 'container' }
    // Every chest of the base that may hold what is wanted: its received
    // slots show it, or it was not opened yet. One that does not open from
    // here is walked to first, once (live 2026-11-18 05:11 JST: after a
    // death the kit was wanted from a chest the Bot did not stand beside;
    // nothing was opened, three times, every ten minutes).
    let why = null
    // The other chests standing at the base come after these (base-chests.js):
    // the chest on record changes each time one fills up, and what was banked
    // earlier lies in the ones before it.
    const candidates = [goalNow.target, goalNow.base, ...chests.spares(), ...(chests.all?.() ?? [])].filter((entry, index, all) => entry && all.findIndex(other => same(other, entry)) === index)
    if (chests.hands.take) {
      goalNow.visited = goalNow.visited ?? []
      // Not opened yet (neither half of a large chest): it may hold the diamonds while they are short.
      const may = at => { const slots = slotsOf(at); return slots ? policy.restock(slots).length > 0 : policy.lacking ? policy.lacking() : policy.restockWanted() }
      for (const at of candidates) {
        if (aborted()) return stopped('RESTOCK_INTERRUPTED')
        if (!isChest(at) || shut(at) || either(goalNow.unopened, at) || either(goalNow.unreached, at) || !may(at)) continue
        // Once a chest was acted on, it is no reason for another trip by itself until its slots are received.
        chests.tried?.(at)
        if (away(at)) {
          if (inList(goalNow.visited, at) || either(goalNow.unreached, at)) continue
          listed(goalNow.visited, at); goalNow.target = at
          return { ...completed('KIT_CHEST_CHOSEN', { evidence: { chest: at } }), next: 'approach' }
        }
        const out = chests.hands.withdraw ? await chests.hands.withdraw(at, policy.restock, { aborted }) : { status: 'completed', progress: { confirmedTransferred: await chests.hands.take(at, policy.restock, { aborted }) } }
        if (!ok()) return stopped('RESTOCK_INTERRUPTED')
        const taken = out.progress?.confirmedTransferred ?? 0
        if (taken > 0) { goalNow.progress.taken += taken; goalNow.progress.lastAt = now(); goalNow.progress.last = `${taken} 個を取り出し` }
        // What was taken out may have made room: the chest is looked at again.
        if (taken > 0 && first) {
          const pair = pairOf(getBlock, at, chests.hands.contents)
          goalNow.full = goalNow.full.filter(other => !same(other, at) && !(pair && same(other, pair)))
          if (goalNow.mergeTried) goalNow.mergeTried = goalNow.mergeTried.filter(other => !same(other, at) && !(pair && same(other, pair)))
        }
        if (aborted()) return { ...stopped('RESTOCK_INTERRUPTED'), progress: out.progress, evidence: out.evidence }
        // A transfer can invalidate inventory after this stage's entry check.
        // Wait for fresh receipts before opening or taking anything else.
        if (!getInventory()) return blocked('TRANSFER_UNCONFIRMED', { kind: 'inventory_update', timeoutMs: 30000 }, { progress: out.progress, evidence: out.evidence, detail: out.detail })
        if (out.hold === true || out.evidence?.transfer?.rejectionProof || out.status === 'blocked' || out.status === 'interrupted' || out.status === 'cancelled') return out
        // Never in silence: which chest did not give, and why.
        if (out.status !== 'completed') {
          if (['CONTAINER_OPEN_REFUSED', 'CONTAINER_CONTENTS_UNKNOWN'].includes(out.code)) listed(goalNow.unopened, at)
          else if (['CONTAINER_NOT_IN_REACH', 'CONTAINER_NOT_VISIBLE', 'CHEST_UNREACHED'].includes(out.code)) listed(goalNow.unreached, at)
          why = why ?? out
          say(`チェスト (${at.x}, ${at.y}, ${at.z}) から取り出せませんでした（${out.code}${out.detail ? `: ${out.detail}` : ''}）`)
        }
      }
    }
    if (aborted()) return stopped('RESTOCK_INTERRUPTED')
    if (!getInventory()) return blocked('INVENTORY_UNKNOWN', { kind: 'inventory_update', timeoutMs: 30000 })
    // Once per evaluation: back to the chests with what is held now.
    if (first) { goalNow.kit = 'done'; if (policy.cargo().length) return { ...completed(goalNow.progress.taken ? 'KIT_TAKEN' : 'KIT_NOT_TAKEN'), next: 'container' } }
    // Existing confirmed progress does not erase a failure to take stock that
    // is still known to be here. Missing stock does not create an endless
    // acquisition goal: only existing requests, or a wholly empty trip, wait.
    const stocked = candidates.some(at => isChest(at) && policy.restock(slotsOf(at) ?? []).length > 0)
    if (stocked || (!goalNow.progress.taken && !goalNow.progress.banked && policy.restockWanted())) {
      if (why) return { ...why, evidence: { ...why.evidence, state: { at: area(getFeet(), 4) } } }
      return { ...failed('RESTOCK_UNCONFIRMED', { evidence: { chest: goalNow.base, state: { at: area(getFeet(), 4) } } }), hold: true }
    }
    return completed('RETURN_DONE', { progress: { banked: goalNow.progress.banked, taken: goalNow.progress.taken } })
  }

  return { observe, surface, travel, approach, container, store, verify }
}

module.exports = { createReturnSteps, standsBeside, pairOf, ARRIVE_M, REACH_M, FAR_M }
