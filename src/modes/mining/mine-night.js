'use strict'

// The mine is not left for the surface at night.
// A Bot inside its mine works the night there: the night step does not walk it home from under the surface
// (dragon-runtime.js `inMine`), and the lit mine is no more dangerous at night than by day. A way out at night comes up
// into the dark instead. Live 2026-12-25 08:32 JST, received clock about 15500, the Bot climbed the shaft from Y48,
// came out among zombies a few blocks from the shaft's top with no armour and died in four seconds (hits of 5, 7 and 4);
// its walk back to the drops died again to a skeleton, and the stone pickaxes, the iron ingot and the bucket were lost.
// Every way out of a mine goes through mine-route.js leaveMine, which asks `hold` first: from dusk by the received clock
// (night-stop.js SHELTER_AT) until the morning it refuses and notes the night; the expedition then waits for the morning
// in the mine (`held`, a DAWN wait: the standstill answers and the goal's stall leave it alone). Work that stays in the
// mine goes on. An unknown clock holds nothing: a wait with no end is worse.
const { dayPhase } = require('../../travel/night-stop')
const { overworldClock } = require('../../runtime/world-clock')
const results = require('../return/return-result')

const round = clock => Math.floor(clock.time / 24000)

function night (ctx) {
  const dimension = (ctx.runtime?.mineState?.() ?? ctx.runtime?.raw?.())?.dimension
  if (dimension !== 'overworld') return null
  const clock = overworldClock(ctx.shared, dimension), phase = dayPhase(clock)
  return phase.known && phase.shelter ? { clock, phase } : null
}

// What leaveMine returns instead of the way out from inside a mine at night, or null.
function hold (ctx) {
  const dark = night(ctx)
  if (!dark) return null
  if (ctx.shared) ctx.shared.mineNightHold = { round: round(dark.clock), dayTime: dark.phase.dayTime }
  try { ctx.goal?.wait?.('DAWN') } catch { /* The expedition reads the hold on its next run. */ }
  return results.blocked('MINE_NIGHT_HOLD', { kind: 'time', ms: 30000 }, { detail: `夜のため、採掘場から地上へ出ず、朝まで採掘場の中で待ちます（受信した時計 ${dark.phase.dayTime}）。` })
}

// The expedition's night in a mine whose way out was refused this night: a DAWN wait until the morning, or null (and
// the note is let go once it is day).
function ironShift (ctx, branch) {
  const { stage, recovery, lootRecovery, lastDeath } = ctx.memory ?? {}
  const recovered = recovery?.at && recovery.at === lastDeath?.at && lastDeath.mineDrops
  const equipping = stage === 'nether' || (stage === 'stronghold' && recovery?.rearm && !ctx.memory.stronghold?.departed) ||
    (!recovery && require('./mine-commissioning').outpostIron(ctx, branch?.request))
  return equipping && branch?.request?.resource === 'raw_iron' && branch.request.requester === stage &&
    (!recovery || recovery.rearm && recovery.lootChecked && (recovery.gather?.name || recovered)) &&
    (!lootRecovery || !require('../dragon-night').recoveryHoldsNight(ctx.memory, { feet: ctx.getFeet?.() }))
}

function localFloorRefill (ctx, note) {
  const branch = ctx.memory?.early?.mine?.branch
  if (!branch || branch.vein || branch.retiring || branch.pendingAction || ctx.shared.inventoryUncertain || !ctx.getBlock) return false
  const { held, slabHeld } = require('./mine-observed')
  const bag = ctx.runtime?.inventory?.(), slabs = slabHeld(bag)
  const order = branch.request
  // The last slab can go into the last cell of a section. A continuing
  // iron order can use the same wall table before starting the next one.
  const equipment = require('./mine-commissioning').refitDiamonds(ctx, order) && !ctx.memory.recovery && !ctx.memory.lootRecovery
  const between = (ironShift(ctx, branch) || equipment) && !order.delivered &&
    held(bag, order.resource) < order.targetHeld && !branch.intent
  if (!branch.segmentTask && !between) return false
  if (slabs == null || slabs >= 12 || held(bag, 'crafting_table') < 1 ||
      !require('../dig-tool').digTool(bag.items, 'minecraft:stone')) return false
  // Match supplyNeeds: reserve the deep stone first for filling, then
  // require one complete three-stone batch of either floor recipe.
  const deep = held(bag, 'cobbled_deepslate'), reserve = branch.refillCobblestone ? 64 : 32
  if (deep - reserve < 3 && held(bag, 'cobblestone') - Math.max(0, reserve - deep) < 3) return false
  const section = branch.segmentTask?.stepId ?? `${order.layer}:${branch.progress?.[order.layer]?.cursor}`
  const key = [note.round, branch.plan?.id, section, slabs].join('/')
  if (ctx.shared.mineFloorTried === key) return false
  const table = require('./mine-table').createMineTable(ctx, ctx.minePorts)
  if (!table.ready(branch) || !(table.near() || table.spots(branch.plan).length || table.wallStands(branch).length)) return false
  ctx.shared.mineFloorTried = key
  return true
}

function held (ctx) {
  const note = ctx.shared?.mineNightHold
  if (!note) return null
  const dark = night(ctx)
  if (!dark || note.round !== round(dark.clock)) { delete ctx.shared.mineNightHold; return null }
  // Having a workbench, stone and a usable wall now can end an indoor
  // supply wait. Any actual climb out still has to pass hold() above.
  if (localFloorRefill(ctx, note)) { delete ctx.shared.mineNightHold; return null }
  const gear = require('./mine-table').diamondTable(ctx)
  if (gear) {
    const key = [note.round, ctx.memory.early.mine.branch.plan.id, gear.output].join('/')
    if (ctx.shared.mineGearTried !== key) {
      ctx.shared.mineGearTried = key
      delete ctx.shared.mineNightHold
      return null
    }
  }
  return { phase: 'waiting', reason: '夜のため、採掘場の中で朝を待ちます。', wait: { code: 'DAWN' } }
}

// Whether the Bot waits in its mine for the morning this night (`hold` noted it), by the Host's shared state: the
// connection watch leaves such a wait alone (runtime/server-silence-watch.js). Nothing comes from the server to a Bot
// standing in a quiet lit mine; after five minutes of it the watch left the connection, the expedition's process went
// with it and the keep-alive joined again (live 2026-12-25 09:23:09 and 11:03:12 JST, each after 「夜のため、採掘場の中で
// 朝を待ちます。」 and a 300 s standstill at (281.5, 47.5, 123.5)).
function holding (shared, dimension) {
  const note = shared?.mineNightHold
  if (!note || dimension !== 'overworld') return false
  const clock = overworldClock(shared, dimension), phase = dayPhase(clock)
  return phase.known && phase.shelter && note.round === round(clock)
}

// While waiting underground with the iron kit in progress, ask once for the
// missing sections under this shaft. The extension planner still re-reads
// every single block. No input or request result changes the mine record.
async function observeBelow (ctx) {
  const note = ctx.shared?.mineNightHold
  if (!note || note.checkedBelow || ctx.shared.expeditionStarterOnly !== true ||
      ctx.memory?.goal?.key !== 'early.diamond_kit' || !ctx.minePorts?.observe || ctx.cancelled()) return
  const plan = ctx.memory.early?.mine?.branch?.plan, shaft = plan?.shaft
  const { sameWorld, mineWorldScope } = require('./mine-state')
  if (!shaft?.columns?.length || !sameWorld(plan.scope, mineWorldScope(ctx.runtime.mineState?.() ?? ctx.runtime.raw())) ||
      !holding(ctx.shared, 'overworld') || shaft.bottomY <= -55) return
  const missing = new Map()
  for (const { x, z } of shaft.columns) {
    for (let y = -60; y < shaft.bottomY; y += 16) {
      if (ctx.getBlock(x, y, z)?.known !== true) missing.set([x, y, z].map(n => Math.floor(n / 16)).join(','), { x, y, z })
    }
  }
  note.checkedBelow = true
  if (!missing.size) return
  const cells = [...missing.values()].slice(0, 24)
  try {
    await ctx.minePorts.observe({ cells, reason: '縦坑の下の地形を確認します。' })
  } catch (error) {
    if (!ctx.cancelled()) ctx.log?.(`採掘場: 縦坑の下の地形は次の計画時に再確認します（${error.code ?? 'MINE_OBSERVATION_UNAVAILABLE'}）`)
  }
}

module.exports = { hold, held, night, holding, observeBelow, ironShift }
