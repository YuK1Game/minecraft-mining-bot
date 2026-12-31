'use strict'

// The expedition's night: home, and into the bed of the house.
//
// While the expedition owns the work, the ordinary crew's night shelter
// (player-shelter.js) is not run: the food step went on hunting in the open
// after dusk (real Realm 2026-11-18 22:03-22:07 JST: beside the house a
// phantom, a skeleton and two creepers took health from 19.1 to 3.6 in nine
// hits; the creeper evasion found no retreat 62 times and the idle escape was
// cancelled 53 times). The house has a bed: it is the night's place while the house is whole or its repair is held
// (house/house-repair.js); a bed received as gone is asked for like any other thing of the house (dragon-home-use.js).
//
// From dusk by the received world clock (travel/night-stop.js), in the
// overworld part before the Nether: walk home, use the bed, and wait for the
// morning. The night counts as slept only by the received clock; when the bed
// cannot be used (monsters near, not yet dark enough) the Bot stays in the
// house and tries again after TRY_MS. An unknown clock is not a night.
// What the server answered is read and logged (house/bed-answer.js): a refusal ends the wait for the morning at once, and
// a Bot the server holds asleep while the night goes on (another player awake) waits for the morning in the bed, not
// out of it and back every TRY_MS. In the bed at morning it leaves the bed if the server has not woken it.
// Before a bed can take the night (no house yet, or a house its build still owns), the night is spent under a lid
// where the Bot stands (dragon-rest-pit.js `enterNight`), and the received morning lets it out.
const { dayPhase, homeward, SHELTER_AT } = require('../travel/night-stop')
const { bedOf, standByBed } = require('./house/house-spawn')
const { approachHome } = require('./dragon-early-home')
const { houseDuty } = require('./house/house-repair')
const { homeUse } = require('./dragon-home-use')
const { NIGHT } = require('./dragon-rest-pit')
const { inside: inHouse } = require('./house/house-exit')
const bedAnswer = require('./house/bed-answer')
const { overworldClock } = require('../runtime/world-clock')

const TRY_MS = 30000, SLEEP_MS = 12000, POLL_MS = 500
// The walk home after dusk. Farther than NIGHT_WALK_M from the bed it is not begun, and HOME_WALK_MS after this night's
// first look (`dragonNight.homeWalk`) it ends outside the house: the night is spent under a lid where the Bot stands, as
// before the first bed. Until then the long trip that carries it digs no night pit on the way (`shared.travelNightHome`,
// travel/night-stop.js `homeward`): the bed is the night's place. Where no lid can be made then, the walk home goes on,
// marked the same way: unmarked, its trip held for a pit of its own that could not be made there either (live
// 2026-12-24 19:53:34-19:59:52 JST, 39 m from the bed at (219, 93, 99) below the house: 「ここに夜の穴を作れません:
// OPEN_WALL:minecraft:air」 eight times, the Bot standing in the open for six minutes). A record of an earlier night is replaced: the
// received day time has gone back since, or more than NIGHT_GAP_MS have passed (a night is about 10 minutes, the next
// one begins 20 minutes after this one).
// Live 2026-12-24 17:15:03-17:21:31 JST, the first night with the starter's bed (229, 118, 130): 「夜のため、本拠点へ
// 戻ります。」, then the trip home dug its own night pit 35 m from the bed (「夜の穴: … (226, 114, 94) へ移って掘ります」)
// and the night passed in it, unslept.
const NIGHT_WALK_M = 64, HOME_WALK_MS = 120000, NIGHT_GAP_MS = 15 * 60000
// The walk home begins before dusk, by the way to the bed: early enough to be in the house before the bed can be used
// (SLEEP_AT, the first received time Bedrock lets a player sleep in clear weather), LEAVE_PER_M received ticks a metre
// across or half a metre up or down (the slopes here: 25 m across and 11 m up took about 1600 ticks), with
// LEAVE_MARGIN to spare; never before LEAVE_EARLIEST, never after dusk (SHELTER_AT), and at dusk as before when farther
// than NIGHT_WALK_M or with no bed. Once this night's walk has begun it holds until the morning, wherever the walk takes
// the Bot. Live 2026-12-24 22:11-22:13 JST: the walk home began at dusk 25 m from the bed and 11 m below it, the Bot was
// shot by a skeleton beside the house at the received time 13617 and killed at 22:12:59 (health 19.3 to 0 in under a
// minute); respawned at the bed, it slept at once and the night passed (22:13:29).
const SLEEP_AT = 12542, LEAVE_PER_M = 40, LEAVE_MARGIN = 400, LEAVE_EARLIEST = 10000
// Earlier than any walk home begins (`leaveAt`): the last night is over.
const DAY_BEFORE = 8000
const bedFor = house => house?.origin && houseDuty(house) !== 'build' ? bedOf(house.origin) : null
// Once the first scout has left for the gate its path back from the
// field kitchen already leads home. Allow the dusk walk to start a
// little earlier on this trip; the two-minute walk limit stays the same.
function firstScout (record) {
  const n = record?.nether
  return record?.stage === 'nether' && record.early?.reserveReady && n?.homeGate &&
    n.departure?.from === 'overworld' && !n.roundTrip && !n.gate && !n.returning
}
// The gate is lit and nobody has left for it yet: the kit (gold boots, food) is still gathered from home. Live 2027-01-01
// 04:18-04:28 JST: out of the house for food at the received time 11290, the Bot spent the night in a pit 27 m from the
// bed, and so the night before.
const kitting = record => {
  const n = record?.nether
  return record?.stage === 'nether' && !!n?.homeGate && !n.departure && !n.gate && !n.roundTrip && !n.returning
}
// A previous life's departure does not make the current supply search
// a gate crossing. The Nether loot is still a goal after re-entry.
function refitting (record) {
  const n = record?.nether, life = record?.lastLife
  // A second loss while mining or gathering in the overworld replaces
  // the Nether death record without starting a new gate crossing.
  const loss = record?.lastDeath
  const refitLoss = loss?.dimension === 'nether' || (loss?.dimension === 'overworld' && loss.stage === 'nether')
  // A health retreat can end in death before the portal. Keep the
  // recorded intent for the portal owner, but let this new life sleep.
  const interruptedReturn = record?.recovery?.dimension === 'nether' && record.recovery.rearm &&
    record.recovery.lootChecked && loss?.dimension === 'nether'
  return record?.stage === 'nether' && refitLoss &&
    !!n?.homeGate && n.roundTrip === true && (!n.returning || interruptedReturn) && life?.deathId != null &&
    (!n.departure || n.departure.deathId !== life.deathId || n.departure.connectionId !== life.connectionId)
}
const preparingEnd = record => record?.stage === 'stronghold' && record.nether?.finished === true &&
  record.nether.roundTrip && !record.nether.departure && !record.nether.returning &&
  !record.stronghold?.departed && !record.stronghold?.surface && !record.stronghold?.kitReady
const LOCAL_KIT_M = 96, END_GATHER_M = 192
const walkLimit = record => preparingEnd(record) ? END_GATHER_M : firstScout(record) || refitting(record) ? LOCAL_KIT_M : NIGHT_WALK_M

// On the surface at home the first frame is still a construction job.
// Leave the portal crossing and underground obsidian search untouched.
function homeNightStage (record, shared, feet) {
  if (record?.stage === 'early') return true
  const n = record?.nether
  // After the last load of pearls the supply walks still start at home.
  // The actual stronghold trip and the labelled mine work keep their owners.
  if (preparingEnd(record) && shared?.expeditionStarterOnly && n.homeGate && feet) {
    const bed = bedFor(shared.playerHouse)
    if (bed && Math.hypot(feet.x - bed.x - 0.5, feet.z - bed.z - 0.5) > LOCAL_KIT_M) {
      const phase = dayPhase(overworldClock(shared, 'overworld'))
      if (!phase.known || phase.shelter && !walkBegun(shared, phase, Date.now())) return false
    }
    return !!bed && Math.abs(feet.y - bed.y) <= 12 &&
      Math.hypot(feet.x - n.homeGate.x - 0.5, feet.z - n.homeGate.z - 0.5) > 4 &&
      Math.hypot(feet.x - bed.x - 0.5, feet.z - bed.z - 0.5) <= walkLimit(record)
  }
  if (record?.stage !== 'nether' || !shared?.expeditionStarterOnly || !record.early?.outfitted ||
      !n?.site || !feet || (n.returning || n.gate || n.roundTrip) && !refitting(record)) return false
  if (n.homeGate || n.departure) {
    if (!(firstScout(record) || refitting(record) || kitting(record)) || Math.hypot(n.homeGate.x + 0.5 - feet.x, n.homeGate.z + 0.5 - feet.z) <= 4) return false
  }
  const bed = bedFor(shared.playerHouse)
  // On a hill the ground 50 m from the bed lies 16 below it: the night of a refit was spent in a pit there (live
  // 2026-12-31 18:00:10 JST, (-13, 95, 45), bed at 110). The mine and the obsidian search are far deeper.
  return !!bed && feet.y - bed.y <= 12 && bed.y - feet.y <= 28 &&
    Math.hypot(n.site.x - bed.x, n.site.z - bed.z) <= NIGHT_WALK_M &&
    Math.hypot(feet.x - bed.x - 0.5, feet.z - bed.z - 0.5) <= walkLimit(record)
}
function leaveAt (feet, bed, limit = NIGHT_WALK_M) {
  const across = feet && bed ? Math.hypot(feet.x - bed.x - 0.5, feet.z - bed.z - 0.5) : Infinity
  if (!(across <= limit) || !Number.isFinite(feet.y)) return SHELTER_AT
  const ticks = LEAVE_MARGIN + LEAVE_PER_M * (across + 2 * Math.abs(feet.y - bed.y))
  // Allow twelve more ticks per metre beyond the local supply radius,
  // while still well before dusk. The shorter errands keep their time.
  const extra = limit === END_GATHER_M ? Math.max(0, Math.round((across - LOCAL_KIT_M) * 12)) : 0
  return Math.min(SHELTER_AT, Math.max(LEAVE_EARLIEST - extra, Math.round(SLEEP_AT - ticks)))
}
// This night's walk home has begun (`dragonNight.homeWalk`, replaced as described above).
const walkBegun = (shared, phase, now) => { const walk = shared?.dragonNight?.homeWalk; return !!walk && phase.dayTime >= walk.dayTime && now - walk.at <= NIGHT_GAP_MS }
// Whether the received clock says the Bot is to be home now.
function homeTime ({ phase, feet, bed, shared, record, now = Date.now() }) {
  if (phase?.known !== true) return false
  return phase.shelter === true || phase.dayTime >= leaveAt(feet, bed, walkLimit(record)) || walkBegun(shared, phase, now)
}
const waiting = reason => ({ phase: 'waiting', reason })
// In the house until morning: a wait on purpose, with a name and the ledger's limit (goal/goal-ledger.js WAITS.DAWN).
const dawn = reason => ({ phase: 'waiting', reason, wait: { code: 'DAWN' } })

async function nightHome (ctx, { clock, rest = null, approach = approachHome, now = ctx.now ?? Date.now, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)) } = {}) {
  const house = ctx.shared.playerHouse
  const night = () => homeTime({ phase: dayPhase(clock()), feet: ctx.getFeet?.(), bed: bedFor(house), shared: ctx.shared, record: ctx.memory, now: now() })
  // Under the night's lid (dragon-rest-pit.js): until the received clock says morning, then out. An unknown clock
  // keeps the Bot under it, as the long trip's night pit does. Out of the pit's column (a death, a fall, the fight)
  // the record is only cleared, and the night is looked at again from where the Bot stands.
  if (rest?.sleeping?.()) { const phase = dayPhase(clock()); return phase.known && phase.resume || rest.under?.() === false ? rest.leave('morning') : { ...dawn(NIGHT), way: 'pit' } }
  const inBed = ctx.shared.dragonNight?.inBed
  if (!night()) {
    const time = dayPhase(clock()).dayTime
    if (!inBed && !bedFor(house) && time >= 10500 && time < SHELTER_AT && !ctx.shared.travelNight?.cover) {
      const preparing = await require('./house/starter-sleep').starterSleep(ctx, { clock, sleepAt: SLEEP_AT, now, sleep })
      if (preparing) return preparing
    }
    delete ctx.shared.dragonNight?.homeWalk
    // By day the last evening's yield is spent. A night slept brings the next dusk in about ten minutes, inside
    // NIGHT_GAP_MS: the trip of the third evening was taken for the second's and dug its pit 33 m from the bed (live
    // 2026-12-31 16:50:56 and 17:03:03 JST).
    if (time < DAY_BEFORE) delete ctx.shared.dragonNight?.tripYield
    if (inBed) {
      delete ctx.shared.dragonNight.inBed
      ctx.log?.('プレイヤーモード: 本拠点のベッドの中で朝になりました（受信した時計で確認）')
      if (bedAnswer.answerSince(ctx.shared, inBed.at).asleep) { try { await ctx.operations.interactions.wakeBed(inBed.bed) } catch { /* Woken already. */ } }
    }
    return null
  }
  // Asleep by the server's word: the night is waited in the bed. Woken (a hit, a reconnect), the night goes on below.
  if (inBed) {
    const answer = bedAnswer.answerSince(ctx.shared, inBed.at)
    if (answer.asleep) return { ...dawn('夜のため、本拠点のベッドの中で朝を待ちます。'), way: 'bed' }
    delete ctx.shared.dragonNight.inBed
    ctx.log?.(`プレイヤーモード: 本拠点のベッドから起きました（${bedAnswer.describe(answer)}）。家の中で朝を待ちます`)
  }
  // Already under a lid (the long trip's pit, dug before this step came to the night): the night is waited out in it, and
  // the morning opens it (player-shelter.js, travel/pit-tool.js `openLid`).
  if (ctx.shared.travelNight?.cover && rest?.under?.() === true) return { ...dawn(NIGHT), way: house?.origin ? 'under' : 'pit' }
  // A house being repaired still has its bed: the night is slept there, not spent outside on the repair (live
  // 2026-11-28: the repair ran on most nights, the night was never slept, and phantoms with the night's skeletons and
  // zombies killed the Bot by the house twelve times, 03:39-03:47 and 12:45-12:48 JST among them). A house never
  // built yet, or one whose build still owns it, has no bed to sleep in: the night is spent under a lid where the Bot
  // stands (dragon-rest-pit.js `enterNight`); the bed's own block is checked below.
  const bed = bedFor(house)
  if (!bed) {
    const sleeping = await require('./house/starter-sleep').starterSleep(ctx, { clock, sleepAt: SLEEP_AT, now, sleep })
    if (sleeping || ctx.cancelled()) return sleeping
    return rest ? rest.enterNight() : null
  }
  const state = ctx.shared.dragonNight ??= {}
  const { dayTime } = dayPhase(clock()), walk = state.homeWalk
  if (!walk || dayTime < walk.dayTime || now() - walk.at > NIGHT_GAP_MS) state.homeWalk = { at: now(), dayTime }
  const allowance = preparingEnd(ctx.memory) ? Math.max(0, LEAVE_EARLIEST - state.homeWalk.dayTime) * 50 : 0
  const walkEnds = state.homeWalk.at + HOME_WALK_MS + allowance, feet = ctx.getFeet?.()
  const away = feet ? Math.hypot(feet.x - bed.x - 0.5, feet.z - bed.z - 0.5) : null
  let late = false
  if (rest && away !== null && (away > walkLimit(ctx.memory) || now() >= walkEnds && !inHouse(house.origin, feet))) {
    const pit = await rest.enterNight()
    // Far, the night is the pit's or the work's, as before the first bed; late, with no pit here, the walk home goes on.
    if (pit || away > walkLimit(ctx.memory)) return pit && { ...pit, way: 'under' }
    late = true
  }
  const returning = await require('./mining/mine-controller').beforeSurfaceSupply(ctx)
  if (returning) return waiting('夜のため、確認済みのはしごで採掘場の入口へ戻ります。' + (returning.result?.detail ?? ''))
  if (state.mobAt != null && state.mobAt === state.triedAt && now() - state.triedAt < TRY_MS && dayTime >= SLEEP_AT) {
    const indoors = await require('./house/night-expedition').nightExpedition(ctx, state, approach)
    if (indoors) return indoors
  }
  // Late, the whole of this walk is the walk home; the next look tries a lid again where the Bot then stands.
  if (now() < walkEnds || late) ctx.shared.travelNightHome = { until: late ? Infinity : walkEnds }
  let home = false
  try { home = await approach(ctx, bed) } finally { delete ctx.shared.travelNightHome }
  if (!home) return waiting('夜のため、本拠点へ戻ります。')
  const block = ctx.getBlock(bed.x, bed.y, bed.z)
  if (ctx.shared.waterguardAutoBuild === true && block?.known === true && !/bed$/.test(block.name)) {
    homeUse(ctx, 'bed')
    return null // The same expedition owns the bed's repair before sleeping.
  }
  // Received as something else: the bed's repair is asked for; this night is waited out in the house.
  if (block?.known === true && !/bed$/.test(block.name)) homeUse(ctx, 'bed')
  // Home before the bed can be used: no use (it would be answered tile.bed.noSleep), the wait is in the house.
  const early = dayPhase(clock()).dayTime
  if (block?.known === true && /bed$/.test(block.name) && early >= LEAVE_EARLIEST && early < SLEEP_AT) {
    const meal = await require('./house/dusk-cook').duskCook(ctx, { clock, sleepAt: SLEEP_AT, approach, walk: state.homeWalk })
    if (!meal && preparingEnd(ctx.memory) && dayPhase(clock()).dayTime < SLEEP_AT - 300) {
      const room = await require('./house/night-expedition').duskStash(ctx, state.homeWalk)
      if (room) return room
    }
    return meal ?? dawn('暗くなる前に本拠点へ戻りました。眠れる時刻まで家の中で待ちます。')
  }
  if (block?.known !== true || !/bed$/.test(block.name) || now() - (state.triedAt ?? -Infinity) < TRY_MS) return dawn('夜のため、本拠点の中で朝を待ちます。')
  state.triedAt = now()
  delete state.mobAt
  delete state.workMisses
  const use = ctx.operations.interactions
  // From beside the bed (house/house-spawn.js `standByBed`): arrived home means within 4 m of it, a click's reach, and the
  // server's own reach for sleeping is shorter (「ベッドが遠い（tile.bed.tooFar）」, live 2026-12-24 20:01:25 JST).
  await standByBed({ getBlock: ctx.getBlock, foot: bed, getFeet: () => ctx.getFeet?.(), walk: stand => ctx.hands.walk(stand), previewUse: at => use.previewUseBed(at), aborted: () => ctx.cancelled() })
  if (ctx.cancelled()) return waiting('夜のため、本拠点の中で朝を待ちます。')
  const asked = now()
  try { await use.useBed(bed) } catch (error) {
    ctx.log?.(`プレイヤーモード: 本拠点のベッドを使えません（${String(error?.message ?? error).slice(0, 80)}）。家の中で朝を待ちます`)
    return dawn('夜のため、本拠点の中で朝を待ちます。')
  }
  ctx.goal?.wait?.('DAWN')
  const until = now() + SLEEP_MS
  while (now() < until && night() && !ctx.cancelled() && !bedAnswer.answerSince(ctx.shared, asked).refused) await sleep(POLL_MS)
  const answer = bedAnswer.answerSince(ctx.shared, asked)
  if (!night()) {
    ctx.log?.('プレイヤーモード: 本拠点のベッドで眠り、朝になりました（受信した時計で確認）')
    return waiting('朝になりました。作業に戻ります。')
  }
  if (answer.asleep && !ctx.cancelled()) {
    state.inBed = { at: asked, bed }
    ctx.log?.(`プレイヤーモード: 本拠点のベッドで眠りましたが、朝になりません（${bedAnswer.describe(answer)}）。ベッドの中で朝を待ちます`)
    return { ...dawn('夜のため、本拠点のベッドの中で朝を待ちます。'), way: 'bed' }
  }
  // Not asleep (monsters near, not yet dark enough, no answer): out of the bed, so that combat can act; the house is the
  // shelter.
  try { await use.wakeBed(bed) } catch { /* Not in the bed. */ }
  let near = ''
  if (answer.said.includes('tile.bed.notSafe')) {
    state.mobAt = state.triedAt
    try { near = '・' + bedAnswer.describeBlockers(bedAnswer.blockers(ctx.runtime?.hostiles?.(), bed)) } catch { /* Only words. */ }
  }
  ctx.log?.(`プレイヤーモード: 本拠点のベッドを使いましたが、朝になりません（${bedAnswer.describe(answer)}${near}）。家の中で朝を待ちます`)
  return dawn('夜のため、本拠点の中で朝を待ちます。')
}

// Another step's long trip at dusk (mode-runtime.js `travel`, which cancels it): given up, so that this night step walks
// home to the bed. Only within NIGHT_WALK_M of a bed this step would sleep in, not under a lid already, not the walk
// home itself (`homeward`), and once a night (`dragonNight.tripYield`, replaced as `homeWalk` is): a trip of the same
// night after it digs its night pit as before. Returns the distance to the bed when the trip is to end.
// Live 2026-12-24 18:11:10 JST: a trip 49 m from the bed (229, 118, 130) dug its own night pit at the received time
// 11616 (「夜の穴: 足元に掘れないため … (277, 115, 107) へ移って掘ります」) before this step ran, and the night passed
// in it (18:11-18:21 JST), the bed unused.
function tripYields (shared, { feet, clock, record, now = Date.now() } = {}) {
  const phase = dayPhase(clock)
  if (!phase.known || !feet || homeward(shared, now) || shared.travelNight?.cover) return null
  const bed = bedFor(shared.playerHouse)
  if (!bed || !homeTime({ phase, feet, bed, shared, record, now })) return null
  const away = Math.hypot(feet.x - bed.x - 0.5, feet.z - bed.z - 0.5)
  if (away > walkLimit(record)) return null
  const state = shared.dragonNight ??= {}, last = state.tripYield
  if (last && phase.dayTime >= last.dayTime && now - last.at <= NIGHT_GAP_MS) return null
  state.tripYield = { at: now, dayTime: phase.dayTime }
  return { away }
}

// The expedition's trips ask this while they run (mode-runtime.js `travel`): true ends the trip. Only where the night
// step would take the night (the overworld part before the Nether, out of the mine), by the received clock.
function duskEndsTrip ({ ctx, runtime, shared, feet, log = () => {}, now = Date.now() } = {}) {
  if (runtime?.raw?.()?.dimension !== 'overworld' || !homeNightStage(ctx?.memory, shared, feet)) return false
  const clock = runtime.travel?.()?.travelClock?.(), phase = dayPhase(clock)
  if (!homeTime({ phase, feet, bed: bedFor(shared?.playerHouse), shared, record: ctx.memory, now }) || require('./mining/mine-location').insideAnyMine(ctx, ctx.memory)) return false
  const ends = tripYields(shared, { feet, clock, record: ctx.memory, now })
  if (ends) log(`遠征: 暗くなるため、長距離移動をやめて本拠点のベッドへ戻ります（ベッドまで ${Math.round(ends.away)}m）`)
  return !!ends
}

// What of a death's recovery goes before the night (dragon-runtime.js, dragon-recovery.js). The drops lie five minutes
// where the Bot fell: until they are looked at (`lootChecked`) and while they are picked up (`lootRecovery`), the
// recovery goes first. Its walk back to the reserve chest does not: the bed stands by that chest, and the walk goes on
// in the morning. It held the night once: the house's chest answered 「予備のラージチェストの54枠を受信できません
// （CONTAINER_LIFE_UNCONFIRMED）」 from 18:24 to 18:39 JST, and the night of 18:31-18:41 JST was spent by that chest, the
// bed beside it unused (live 2026-12-24).
// With `at` ({ shared, feet, clock, now }), after a death at night with the Bot by the bed (where it respawned), one try
// of the bed goes before the drops (`sleepsFirst`): a night slept passes at once, the drops lie on (they age by the
// server's ticks only, and the morning the clock jumps to costs them none), and the walk back is made by day. Unslept (a
// refusal, no answer, another player awake), the drops go first as before, at the latest SLEEP_FIRST_MS after the death.
// Live 2026-12-25 08:32:36 JST: killed by zombies by the shaft's top 17 m from the bed at the received time 16232, the
// Bot respawned by the bed, went back for its drops at once with nothing in its hands, and a skeleton shot it dead on the
// way (08:33:12, 「武器がなく戦えない skeleton」); respawned again it slept at once (08:33:40) and the night passed, and the
// drops (stone pickaxes, two iron ingots, a bucket) were not found again.
const SLEEP_FIRST_MS = 60000, SLEEP_FIRST_M = 8
function sleepsFirst (record, { shared, feet, clock, now = Date.now() } = {}) {
  const death = record?.recovery?.at ?? record?.lootRecovery?.at, loot = record?.lootRecovery
  if (!Number.isFinite(death) || !(now - death >= 0 && now - death <= SLEEP_FIRST_MS) || loot?.tried?.length || loot?.pending) return false
  const phase = dayPhase(clock), bed = bedFor(shared?.playerHouse)
  if (!phase.known || !phase.shelter || phase.dayTime < SLEEP_AT || !bed || !feet) return false
  if (!(Math.hypot(feet.x - bed.x - 0.5, feet.z - bed.z - 0.5) <= SLEEP_FIRST_M && Math.abs(feet.y - bed.y) <= 3)) return false
  return !(shared.dragonNight?.triedAt >= death)
}
function remoteRefit (record, feet) {
  const loot = record?.lootRecovery, recovery = record?.recovery
  if (!feet || !loot?.position || loot.dimension !== 'overworld' || !preparingEnd(record) ||
      !recovery?.rearm || !recovery.lootChecked || !Number.isFinite(loot.at) || recovery.at !== loot.at ||
      loot.pending || loot.tried?.length) return false
  return Math.hypot(feet.x - loot.position.x, feet.z - loot.position.z) > require('./dragon-recovery').WALK_BACK_M
}
const recoveryHoldsNight = (record, at = null) => (
  !!record?.lootRecovery && !(refitting(record) && record.lootRecovery.dimension === 'nether') && !remoteRefit(record, at?.feet) ||
  !!record?.recovery && !record.recovery.gather && !record.recovery.lootChecked
) && !(at && sleepsFirst(record, at))

// Whose the night is (dragon-runtime.js `legacyNeeded`). From dusk by the received clock, in the overworld part before
// the Nether, out of its mines and within NIGHT_WALK_M of a bed this step sleeps in, the night is the expedition's own,
// also while the starter jobs (the autonomy's first tools and walks to trees) have the player: their long trip dug its
// own pit 7 m from the bed (「夜の穴: 足元に掘れないため … (236, 117, 130) へ移って掘ります」 at the received time
// 11639), and the expedition waited for that trip until the morning (「待ち OWNER は期限切れ」, live 2026-12-24
// 18:51:08-19:01:34 JST). In the bed or under its own lid the night stays the expedition's until the morning lets the
// Bot out. Farther from the bed, the starter jobs keep their own night under a lid, as before.
// Asked by every `owns()`, also while the runtime is still being built (mode-runtime.js reads the owner when it is
// attached mid-recovery): it reads the received clock from `shared` (runtime/world-clock.js), never the travel runtime,
// and anything it cannot read is no night of the expedition's. Reading `runtime.travel()` there threw 「Cannot access
// 'travelRuntime' before initialization」, and the hot reload kept the old code (live 2026-12-24 19:27:33 JST).
function nightTakes ({ record, runtime, shared, feet, getBlock = null }) {
  try {
    const dimension = runtime?.raw?.()?.dimension
    if (dimension !== 'overworld' || !homeNightStage(record, shared, feet)) return false
    const pit = shared?.travelNight
    if (shared?.dragonNight?.inBed || pit?.cover && pit.owner === 'dragon' && pit.reason === 'night') return true
    const bed = bedFor(shared?.playerHouse)
    if (!feet || !bed || !homeTime({ phase: dayPhase(overworldClock(shared, dimension)), feet, bed, shared, record })) return false
    if (Math.hypot(feet.x - bed.x - 0.5, feet.z - bed.z - 0.5) > walkLimit(record)) return false
    return !require('./mining/mine-location').insideAnyMine({ runtime, shared, getFeet: () => feet, getBlock }, record)
  } catch { return false }
}

// Every long trip at dusk asks this before it digs its own night pit (long-travel-runtime.js travelBeforeLeg, through
// `shared.travelNightYield`): where the night is the expedition's (`nightTakes`), the trip ends instead, whoever's it
// is, and the night step walks home to the bed. As `tripYields` says, once a night, not the walk home itself, not under a
// lid already; not while the death's drops hold the night (`recoveryHoldsNight`), and not once the night step has begun
// this night's walk (`homeWalk`): late, its walk home goes on unmarked and its trip may take a pit of its own, as before.
// Returns the line the trip ends with, or null.
function nightYield ({ record, runtime, shared, feet, getBlock = null, now = Date.now() }) {
  if (!feet || recoveryHoldsNight(record, { feet })) return null
  const clock = overworldClock(shared, runtime?.raw?.()?.dimension), phase = dayPhase(clock), walk = shared?.dragonNight?.homeWalk
  if (walk && phase.dayTime >= walk.dayTime && now - walk.at <= NIGHT_GAP_MS) return null
  if (!nightTakes({ record, runtime, shared, feet, getBlock })) return null
  const ends = tripYields(shared, { feet, clock, record, now })
  return ends ? `暗くなるため、移動をやめて本拠点のベッドへ戻ります（ベッドまで ${Math.round(ends.away)}m）` : null
}

module.exports = { nightHome, tripYields, duskEndsTrip, recoveryHoldsNight, nightTakes, nightYield, homeNightStage, leaveAt, homeTime, TRY_MS, SLEEP_AT, SLEEP_FIRST_MS }
