'use strict'

// The expedition's wait for health, under a lid.
//
// Badly hurt, the ordinary play digs the long trip's covered pit and rests in it (player-shelter.js). While the
// expedition owns the work that shelter is not run, and the expedition's own wait for health (dragon-heal.js)
// stood in the open: a hit sent it a few steps from the nearest enemy, then it ate and waited where it stood
// (real Realm 2026-11-23 09:35:41-09:38:11 JST, a held goal on open ground at noon: a phantom took 3.1 five
// times — 13.7 → 10.6, 9.0 → 5.9, 8.9 → 5.8, 8.8 → 5.7, 5.7 → 2.6 —, meanwhile it moved 60 m west to a skeleton,
// a zombie and a creeper, and it died with its diamond sword and pickaxe. Between the swoops nothing stood
// within 10 m, and hunger was 19).
// - In: overworld, health under REST_BELOW, something feeds the wait (a meal now, or hunger that regenerates),
//   no hostile within CALM_M, not in the house (its roof is the shelter) and not through a block of the house. The pit is planned where
//   it stands or at the nearest cell it can walk to within NEAR cells (travel/night-stop.js planPit: three down,
//   walls and floor received solid) and dug by the long trip's pit (every step by received terrain). A try that
//   did not end under a lid is not repeated for RETRY_MS.
// - Inside, the wait and its meals go on whatever stands above (dragon-heal.js).
// - Out: the wait is over, or nothing feeds it. The record is cleared first (the shared climb stops while a pit
//   is recorded), then straight up through the lid by the shared climb (the pillar fills the pit again). Left
//   under the lid, the lid is mined and the ordinary ways out of a hole go on.
// The record is the long trip's (shared.travelNight) with reason 'rest' and owner 'dragon'. While the expedition
// owns the work the ordinary shelter leaves such a pit alone (mode-runtime.js); when the ordinary play works
// again it keeps and leaves it by its own rules.
const { REST_BELOW } = require('./player-shelter')
const { planPit, inPit } = require('../travel/night-stop')
const { openLid } = require('../travel/pit-tool')
const { inside: inHouse } = require('./house/house-exit')
const { createHouseProtection } = require('../safety/house-protection')

const CALM_M = 10, NEAR = 5, RETRY_MS = 30000, SAY_MS = 60000, LID_POLLS = 175
const REST = '体力回復のため、ふたをした穴の中で待ちます。'
const NIGHT = '夜のため、ふたをした穴の中で朝を待ちます。'
const text = value => String(value ?? '').replace(/[\p{C}§]/gu, ' ').slice(0, 120)

// A pit the expedition dug, for whatever wait: the ordinary shelter leaves it alone (mode-runtime.js).
const owned = shared => { const pit = shared?.travelNight; return !!pit?.cover && pit.owner === 'dragon' }
// The expedition's own rest pit, and nothing else's.
const resting = shared => owned(shared) && shared.travelNight.reason === 'rest'
// The expedition's night under a lid, before it has a bed to sleep in (dragon-night.js).
const nightPit = shared => owned(shared) && shared.travelNight.reason === 'night'

// Where the pit can be dug: here, else the nearest cell of `cells` (what it can walk to). null: nowhere near.
function pitSite ({ getBlock, feet, cells = null, house = null, plot = null }) {
  if (!feet || ![feet.x, feet.y, feet.z].every(Number.isFinite)) return null
  const overlay = createHouseProtection(() => house)
  const built = cell => overlay(getBlock(cell.x, cell.y, cell.z), cell.x, cell.y, cell.z)?.houseBlock === true
  // The first dry floor is already valuable before the bed and storage
  // receipts register playerHouse. Keep its supports intact too.
  const floor = plot?.constructionStage === 'starter' && plot.blueprint === 'waterguard-storage-rooftop'
    ? require('./house/waterguard-starter-blueprint').plan(plot).floor : []
  const fits = at => {
    if (inHouse(house?.origin, at)) return false
    if (floor.some(s => s.position.x === Math.floor(at.x) && s.position.z === Math.floor(at.z))) return false
    const plan = planPit(getBlock, at)
    return plan.ready === true && ![...plan.dig, plan.cover].some(built)
  }
  const here = { x: Math.floor(feet.x) + 0.5, y: Math.round(feet.y), z: Math.floor(feet.z) + 0.5 }
  if (fits(here)) return { ...here, walk: false }
  const near = [...(cells?.values?.() ?? cells ?? [])]
    .filter(cell => Math.max(Math.abs(cell.x + 0.5 - here.x), Math.abs(cell.z + 0.5 - here.z)) <= NEAR && Math.abs(cell.y - here.y) <= 2)
    .map(cell => ({ x: cell.x + 0.5, y: cell.y, z: cell.z + 0.5 }))
    .sort((a, b) => Math.hypot(a.x - here.x, a.z - here.z) - Math.hypot(b.x - here.x, b.z - here.z))
  const found = near.find(fits)
  return found ? { ...found, walk: true } : null
}

// ctx: the step's ports. health / hostileDistance: () => the received values. dig(signal): the long trip's pit.
// climb(): the shared way up to the open sky. night(): the received clock says night where a night is spent under a lid
// (dragon-runtime.js: the overworld).
function createRest ({ ctx, health, hostileDistance = () => null, dig = null, climb = null, night = () => false, now = Date.now, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)) }) {
  const shared = ctx.shared
  const log = line => ctx.log?.(line)
  const inside = () => resting(shared)

  // One look of the wait in the open. fed: a meal can be eaten now, or the hunger regenerates.
  async function enter ({ fed }) {
    const pit = shared.travelNight ??= { cover: null, pitTried: 0 }
    const hp = health(), far = hostileDistance()
    if (typeof dig !== 'function' || pit.cover || fed !== true || !(Number.isFinite(hp) && hp > 0 && hp < REST_BELOW)) return null
    if (Number.isFinite(far) && far <= CALM_M) return null
    if (now() - (pit.dragonTriedAt ?? -Infinity) < RETRY_MS) return null
    // Under its own roof the house is the shelter: no pit, and no walk out of the door for one.
    if (inHouse(shared.playerHouse?.origin, ctx.getFeet())) return null
    const site = pitSite({ getBlock: ctx.getBlock, feet: ctx.getFeet(), cells: ctx.cells?.(), house: shared.playerHouse, plot: shared.playerWaterguard?.origin })
    if (!site) {
      if (now() - (pit.dragonSaidAt ?? -Infinity) >= SAY_MS) { pit.dragonSaidAt = now(); log(`遠征: 体力 ${hp.toFixed(1)} ですが、近くに回復の穴を作れる場所がありません。このまま回復を待ちます`) }
      return null
    }
    pit.dragonTriedAt = now()
    if (site.walk) {
      let walked = false
      try { walked = await ctx.walk({ x: site.x, y: site.y, z: site.z }) !== false } catch { walked = false }
      if (!walked || ctx.cancelled()) return null
    }
    let result = null
    try { result = await dig(ctx.signal) } catch (error) { result = { ok: false, reason: error?.message ?? error } }
    // A lid that stands is recorded even when the step was cancelled meanwhile: the Bot is under it.
    if (result?.ok && result.cover) {
      Object.assign(pit, { cover: result.cover, reason: 'rest', owner: 'dragon' })
      log(`遠征: 体力 ${hp.toFixed(1)} のため、ふたをした穴の中で回復を待ちます`)
      return { phase: 'recovering', reason: REST }
    }
    log(`遠征: 回復の穴を作れませんでした（${text(result?.reason)}）。このまま回復を待ちます`)
    return null
  }

  // In the column of the recorded lid, below its top (travel/night-stop.js `inPit`).
  const inColumn = lid => inPit(lid, ctx.getFeet())

  // The night where it stands, whatever its health, while no bed of its own can take the night (dragon-night.js).
  // Before the first bed the expedition stayed in the open from dusk to dawn: on the new world without a fixed day
  // the Bot died 15 times in nine hours, 12 of them to skeletons' arrows, and the cobblestone for its first home
  // fell with it each time (live 2026-12-24 04:25-13:50 JST). Nothing near is asked to be calm: going under is the
  // way out of the night's enemies, and the fight still takes the Bot whenever one is in reach.
  // A house whose build owns it is no shelter yet (it may have no wall or roof): from inside its plot the pit is dug
  // at the nearest cell outside it that the Bot can walk to (`pitSite`).
  async function enterNight () {
    const pit = shared.travelNight ??= { cover: null, pitTried: 0 }
    if (typeof dig !== 'function' || pit.cover) return null
    if (now() - (pit.dragonNightTriedAt ?? -Infinity) < RETRY_MS) return null
    pit.dragonNightTriedAt = now()
    const site = pitSite({ getBlock: ctx.getBlock, feet: ctx.getFeet(), cells: ctx.cells?.(), house: shared.playerHouse, plot: shared.playerWaterguard?.origin })
    if (!site) {
      if (now() - (pit.dragonNightSaidAt ?? -Infinity) >= SAY_MS) { pit.dragonNightSaidAt = now(); log('遠征: 夜ですが、近くに夜の穴を作れる場所がありません。場所を変えてまた試します') }
      return null
    }
    if (site.walk) {
      let walked = false
      try { walked = await ctx.walk({ x: site.x, y: site.y, z: site.z }) !== false } catch { walked = false }
      if (!walked || ctx.cancelled()) return null
    }
    let result = null
    try { result = await dig(ctx.signal) } catch (error) { result = { ok: false, reason: error?.message ?? error } }
    if (result?.ok && result.cover) {
      // A pit dug is no failed try: when the Bot is out of it again (a death, a fall), the next is dug at once.
      Object.assign(pit, { cover: result.cover, reason: 'night', owner: 'dragon', dragonNightTriedAt: null })
      log('遠征: 夜のため、ふたをした穴の中で朝を待ちます')
      return { phase: 'waiting', reason: NIGHT, wait: { code: 'DAWN' }, way: 'pit' }
    }
    log(`遠征: 夜の穴を作れませんでした（${text(result?.reason)}）`)
    return null
  }

  // At night the wait's own pit is not left into the dark, healed or with nothing left to eat: the wait goes on under
  // the lid until the received morning, as the night pit's does. Only a hurt inside it ('hurt') leaves at once, and a
  // Bot no longer in the pit's column only clears its record. Live 2026-12-24 17:38:19 JST: left at health 18.2 with the
  // clock near 20000, hit outside down to 6.4 by 17:40:39, and dead to skeletons' arrows at 17:41:11.
  const keeps = (why = 'healed') => (why === 'healed' || why === 'unfed') && resting(shared) && inColumn(shared.travelNight.cover) && night() === true

  // why: 'healed', 'unfed' or 'morning' (the night pit's end; its result says `way` 'morning', or 'gone' when the Bot
  // was no longer in the pit).
  async function leave (why = 'healed') {
    if (keeps(why)) return { phase: 'waiting', reason: NIGHT, wait: { code: 'DAWN' }, way: 'kept' }
    const pit = shared.travelNight, lid = pit?.cover, way = why === 'morning' ? { way: inColumn(lid) ? 'morning' : 'gone' } : {}
    if (!lid) return { phase: 'recovering', reason: REST, ...way }
    // A creeper survives sunrise. Opening the only cover immediately
    // under it starts the fuse before there is room for a retreat.
    if (why === 'morning' && inColumn(lid)) {
      const { dayPhase, exitThreat } = require('../travel/night-stop')
      const time = dayPhase(ctx.runtime?.travel?.()?.travelClock?.()).dayTime
      const danger = exitThreat(lid, ctx.runtime?.hostiles?.(), ctx.getBlock, time)
      if (danger || (pit.bypass?.lid === lid && !require('./pit-bypass').clear(ctx.getBlock, lid))) {
        const moved = await shared.playerPitBypass?.(pit, time, ctx.cancelled)
        return { phase: moved ? 'working' : 'waiting', reason: moved ? '横穴から別の出口へ向かっています。' : danger || '出口の頭上を確認します。', way: 'pit', ...(!moved && { wait: { code: 'DAWN' } }) }
      }
    }
    Object.assign(pit, { cover: null, reason: null, owner: null, pitTried: 0 })
    // In the pit's column, below the lid's top. A pit left behind by a death is only forgotten.
    const here = () => inColumn(lid)
    if (!here()) return { phase: 'recovering', reason: why === 'morning' ? '夜の穴の記録を片付けました。' : '回復の穴の記録を片付けました。', ...way }
    log(why === 'unfed' ? '遠征: 穴の中で食べられる物がなくなったため、穴を出ます' : why === 'morning' ? '遠征: 朝になったので、穴を出ます' : '遠征: 体力が戻ったので、穴を出ます')
    try { await climb?.({ pitCover: lid }) } catch (error) { log(`遠征: 穴から上がれませんでした（${text(error?.message ?? error)}）`) }
    const under = () => { const found = ctx.getBlock(lid.x, lid.y, lid.z); return here() && !(found?.known === true && found.boundingBox !== 'block') }
    if (under() && !ctx.cancelled()) {
      // With its pickaxe in the hand, or by hand when there is none (travel/pit-tool.js `openLid`).
      const opened = await openLid(lid, { getBlock: ctx.getBlock, items: () => ctx.getInventory?.()?.items ?? [], hand: () => ctx.runtime?.raw?.()?.heldItem ?? null, equip: slot => ctx.operations.inventory.equip(slot), start: cells => ctx.operations.mining.start(cells), cancelled: ctx.cancelled, opened: () => !under(), polls: LID_POLLS, sleep })
      if (opened.refused) log(`遠征: 穴のふたを掘れません（${text(opened.refused)}）`)
      if (!under()) log('遠征: 穴のふたを開けました')
    }
    return { phase: 'recovering', reason: why === 'morning' ? '夜の穴を出ます。' : '回復の穴を出ます。', ...way }
  }

  // under(): the Bot is still in the recorded pit's column (not out of it by a death, a fall or a push).
  return { inside, sleeping: () => nightPit(shared), under: () => inColumn(shared.travelNight?.cover), keeps, enter, enterNight, leave }
}

module.exports = { createRest, pitSite, owned, resting, nightPit, REST, NIGHT, CALM_M, RETRY_MS }
