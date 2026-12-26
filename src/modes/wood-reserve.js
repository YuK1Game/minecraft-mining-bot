'use strict'

// A few trees a trip to the wood, not one.
//
// Every need of wood was asked for by the log (「stone_pickaxe 2/3 ← stick 0/2 ← planks 0/2 ← log 0/1」): the Bot felled
// one tree, used its four logs and stood without wood at the next need. Round the house the trees that are left do
// not give a log (crowns out of reach, a trunk beside water: 「射程内の採掘面への視線が遮られているか、未取得です」), so
// each need began with minutes among them and a trip to trees 128 m off (gather-spent-place.js). Live 2026-12-09:
// 04:01-04:35 JST the outer door's button (a plank), 08:39-10:55 two hours without a log, 15:45-15:56 a plank again,
// 19:34-19:47 the sticks of the tunnel's pickaxes with no log, plank or stick carried or banked.
// Here: when a tree the gathering began is down and the wood carried and banked (planks count a quarter) is under
// RESERVE logs, the next tree in view is begun too (dragon-tree.js fells it whole, as the user's rule of 2026-11-15
// asks), up to MORE_TREES in a row. What is not used goes to the chests with the rest of the bag and the next need
// is taken from there (dragon-stored-items.js).
const RESERVE = 12
const MORE_TREES = 3
const NEXT_M = 14
const KEEP_MS = 10 * 60000

const LOG = /^minecraft:(?!stripped_)[a-z_]+_(?:log|stem)$/
const PLANKS = /^minecraft:[a-z_]+_planks$/

// Logs' worth of wood in the bag and in the home's chests remembered by player-chest-index.js (`origin`: the house;
// with no house every remembered chest counts). The rooms of the mines are not at hand: the old mine's chest was last
// read with 52 logs a week before, at Y32 behind a shaft that was given up, and counted they kept the reserve full
// while the Bot had no log to make a stick of (chest record of 2026-12-02 01:38 JST, (15279, 32, 11552)).
function woodAtHand (items, chests, origin = null) {
  // A large chest once (stock-count.js `chests`): its two halves are remembered with the same slots.
  const { chests: listed } = require('./stock-count')
  let logs = 0, planks = 0
  const add = slot => {
    if (!(slot?.count > 0)) return
    if (LOG.test(slot.name ?? '')) logs += slot.count
    else if (PLANKS.test(slot.name ?? '')) planks += slot.count
  }
  for (const item of items ?? []) add(item)
  for (const chest of listed({ playerHouse: origin ? { origin } : null, playerChestMemory: { seen: chests } }, { home: !!origin })) for (const slot of chest.slots) add(slot)
  return logs + Math.floor(planks / 4)
}

// Logs to bring from a room of a mine in one trip down (mine-fetch.js takes up to the number asked): what is asked
// for, or what fills the reserve when that is more. Asked by the log, each stick was a climb down the shaft.
function fetchTarget (items, target, origin = null, chests = null) {
  const logs = (items ?? []).filter(item => item?.count > 0 && LOG.test(item.name ?? '')).reduce((n, item) => n + item.count, 0)
  return Math.max(target, logs + Math.max(0, RESERVE - woodAtHand(items, chests, origin)))
}

// Called when a tree the expedition began is down with logs taken. true: another tree is the work now.
function another (ctx, { now = Date.now, gather = require('./dragon-supply-gather'), trees = require('./dragon-tree') } = {}) {
  const shared = ctx.shared, t = now()
  if (shared.playerTree || ctx.runtime?.raw?.().dimension !== 'overworld') return false
  const run = shared.woodReserve && t - shared.woodReserve.at < KEEP_MS ? shared.woodReserve : { trees: 0, at: t }
  try { shared.playerChestMemory?.ensure?.() } catch { /* read back on the next look */ }
  const have = woodAtHand(ctx.runtime.inventory?.()?.items, shared.playerChestMemory?.seen, shared.playerHouse?.origin ?? null)
  const feet = ctx.getFeet?.()
  if (have >= RESERVE || run.trees >= MORE_TREES || !feet) { delete shared.woodReserve; return false }
  const skip = gather.unavailable(ctx)
  const seen = new Set()
  for (const cell of gather.inView(ctx, 'log')) {
    if (seen.has(`${cell.x},${cell.y},${cell.z}`)) continue
    const logs = trees.treeAt(ctx.getBlock, cell, skip)
    if (!logs || logs.length < 2) continue
    const foot = logs[0], id = `${foot.x},${foot.y},${foot.z}`
    if (seen.has(id)) continue
    for (const p of logs) seen.add(`${p.x},${p.y},${p.z}`)
    // This is optional stock, not the tree required by the recipe. A
    // connected crown can mean finishing several dozen logs on a high
    // scaffold just to top up a handful of planks. Leave it unstarted.
    if (shared.expeditionStarterOnly && have > 0 && logs.length > Math.max(RESERVE, 2 * (RESERVE - have))) continue
    // A tree: its lowest log on the ground, near enough to walk to from here.
    const ground = ctx.getBlock(foot.x, foot.y - 1, foot.z)
    if (ground?.known !== true || ground.boundingBox !== 'block' || LOG.test(ground.name ?? '')) continue
    // A nearby crown can be rooted at the bottom of a ravine. Extra
    // stock should not start an excavation down to another hillside.
    if (!Number.isFinite(feet.y) || Math.abs(foot.y - feet.y) > 4 ||
        Math.hypot(foot.x + 0.5 - feet.x, foot.z + 0.5 - feet.z) > NEXT_M) continue
    shared.woodReserve = { trees: run.trees + 1, at: t }
    shared.playerTree = { logs, left: logs.length, misses: 0, progressAt: t, by: 'expedition' }
    ctx.log?.(`プレイヤーモード: 木材の蓄えが原木 ${have} 個分（目安 ${RESERVE} 個）のため、近くの木をもう 1 本伐ります（原木 ${logs.length} 個・${foot.x}, ${foot.y}, ${foot.z}）`)
    return true
  }
  delete shared.woodReserve
  return false
}

module.exports = { another, woodAtHand, fetchTarget, RESERVE, MORE_TREES, NEXT_M }
