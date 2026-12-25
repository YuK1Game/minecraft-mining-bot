'use strict'

// A tree that stands on or over the Waterguard plot is felled whole, by the tree record (dragon-tree.js finishTree).
//
// The plot's levelling (waterguard-site.js preparationSteps) cuts tree parts only up to four above the floor: what is
// higher is out of reach from the ground, and a canopy cell was cut only when a placement under it failed. So the
// trunks went and the crowns stayed in the air over the base: acacia and oak logs at y 83-90 over the floor at y 78,
// with their leaves over half the plot (live 2026-11-30, plot 15325..15341 × 11505..11521, received terrain at
// 12:57 JST; the user 2026-12-01 03:50 JST: 「なんで拠点の上にアカシアの木が中途半端にあるの？」). The user's rules:
// fell every tree one at a time with all of its upper logs (2026-11-15), and fell the trees on the plot (2026-11-29).
//
// - Any received natural log in the plot's columns (the rim included), from three below the floor to TALL above it,
//   is a tree of the plot. The whole tree joined to it (treeAt, the 26 cells around each log) becomes the tree record,
//   and the expedition's step fells it before other overworld work, from the lowest log up, with its stand-under,
//   dig-under and scaffold ways. Logs left without their tree lose their leaves to decay on their own.
// - Only near the plot, and never over a tree record already in progress.
// - A tree the record gave up on (logs still standing once the record is gone) rests REST_MS before it is taken again,
//   so an unreachable log costs bounded tries, not a loop.
// - A log the tree record gave up on is cut next, before another tree is taken: one cut step (waterguard-place.js cut: a stand that sees it,
//   the dig-and-build walk, a pillar of the Bot's own blocks under it), at most CUT_TRIES a log in a rest. The record's
//   scaffold took 2 of 21 crown logs and gave up on PILLAR_ASCENT_PLACEMENT_UNCONFIRMED, and a lone acacia log at y 83
//   answered 「No safe route found」 from the trunk's place (live 2026-12-01 04:34-04:40 JST, the first run of this).
//   Asked from the build (waterguard-runtime.js) the step never came: the next plot tree was always taken first, and
//   the build stood on its materials (live 05:18-05:38 JST, 0 cuts, ~20 logs left). So it is the expedition's step
//   here, as the tree record's is (`plotTreeStep`, called from dragon-runtime.js).
// - The rests and tries are kept in the expedition's saved record (ctx.memory.plotTrees), so a reconnect or a restart
//   does not reset them, and a log missed again rests twice as long each round (up to 16 × REST_MS). Kept in memory
//   only, every reconnect gave each unreachable log two fresh tries: (15336, 88, 11509) failed six times and the
//   step held the Bot for about half an hour, each try 25-30 s of dig-and-build plans ending in
//   ASCENT_POSITION_UNCONFIRMED / ASCENT_HEADSPACE_BLOCKED (live 2026-12-01 06:53-07:27 JST, reconnects at 07:18:55
//   and 07:23:23; eleven crown logs were cut in the same half hour).
// - Received blocks only: an unreceived cell is not a log, and a log counts as gone only by the received block.
const { treeAt } = require('../dragon-tree')
const { siteBounds, tagged } = require('./waterguard-site')

const LOG = /^minecraft:(?!stripped_)[a-z_]+_log$/
const TALL = 24, BELOW = 3, NEAR_M = 32, SCAN_MS = 15000, REST_MS = 20 * 60000, CUT_TRIES = 2, MAX_ROUND = 4
// The saved record when there is one (it outlives a reconnect), else the shared state. Plain JSON only.
const memoOf = ctx => { const home = ctx?.memory && typeof ctx.memory === 'object' ? ctx.memory : ctx?.shared; return home ? (home.plotTrees ??= { scanAt: null, rest: {}, cutTries: {}, adopted: null }) : null }
const restFor = round => REST_MS * 2 ** Math.min(MAX_ROUND, round ?? 0)
const key = p => `${p.x},${p.y},${p.z}`
const natural = b => b?.known === true && LOG.test(b.name ?? '') && !b.protected && !b.protectionSource

// The received logs in the plot's columns, lowest first.
function plotLogs (origin, getBlock) {
  const bounds = siteBounds(origin), out = []
  for (let x = bounds.minX; x <= bounds.maxX; x++) for (let z = bounds.minZ; z <= bounds.maxZ; z++) {
    for (let y = origin.y - BELOW; y <= origin.y + TALL; y++) if (natural(getBlock(x, y, z))) out.push({ x, y, z })
  }
  return out.sort((a, b) => a.y - b.y || a.x - b.x || a.z - b.z)
}

// One look (at most every SCAN_MS): a tree of the plot becomes the tree record. true when one was taken.
// The tree taken last time is over (felled, given up or left): what of it still stands rests. null: nothing to do here.
function settle (ctx, now) {
  const shared = ctx?.shared, origin = shared?.playerHouse?.origin
  if (origin?.constructionStage === 'starter' && require('./expedition-home').starterRoute(shared.expeditionStarterOnly, ctx.memory?.early?.waterguard)) return null
  if (!shared || shared.playerTree || !tagged(origin) || typeof ctx.getBlock !== 'function') return null
  const memo = memoOf(ctx)
  if (memo.adopted) {
    for (const at of memo.adopted) if (natural(ctx.getBlock(at.x, at.y, at.z))) memo.rest[key(at)] = now()
    memo.adopted = null
  }
  const feet = ctx.getFeet?.()
  if (!feet || Math.hypot(feet.x - (origin.x + 8.5), feet.z - (origin.z + 8.5)) > NEAR_M) return null
  return { memo, origin }
}

function adoptPlotTree (ctx, { now = Date.now } = {}) {
  const here = settle(ctx, now)
  if (!here) return false
  const { memo, origin } = here, shared = ctx.shared
  const getBlock = (x, y, z) => ctx.getBlock(x, y, z)
  if (memo.scanAt != null && now() - memo.scanAt < SCAN_MS) return false
  memo.scanAt = now()
  for (const [cell, at] of Object.entries(memo.rest)) if (now() - at >= REST_MS) delete memo.rest[cell]
  const resting = p => memo.rest[key(p)] !== undefined
  const skip = (block, cell) => block.protected || block.protectionSource || resting(cell)
  for (const log of plotLogs(origin, getBlock)) {
    if (resting(log)) continue
    const logs = treeAt(getBlock, log, skip) ?? [log]
    shared.playerTree = { logs, left: logs.length, misses: 0, progressAt: now(), by: 'waterguard-plot' }
    memo.adopted = logs.map(p => ({ x: p.x, y: p.y, z: p.z }))
    const top = Math.max(...logs.map(p => p.y))
    ctx.log?.(`プレイヤーモード: 拠点の敷地にかかる木を最後まで伐ります（原木 ${logs.length} 個、最も高いもの y ${top}）`)
    return true
  }
  return false
}

// The lowest standing log the tree record gave up on, as a Waterguard cut step; null when none is due.
function restedLogStep (ctx, origin, { now = Date.now } = {}) {
  const memo = memoOf(ctx)
  if (!memo || !tagged(origin) || ctx.shared?.playerTree) return null
  const tries = memo.cutTries ??= {}
  // A rest over: two more tries, and the next rest of that log is twice as long.
  for (const at of Object.values(tries)) if (at.count >= CUT_TRIES && now() - at.at >= restFor(at.round)) Object.assign(at, { count: 0, round: (at.round ?? 0) + 1 })
  const due = Object.keys(memo.rest).map(cell => { const [x, y, z] = cell.split(',').map(Number); return { x, y, z } })
    .filter(p => natural(ctx.getBlock(p.x, p.y, p.z)) && (tries[key(p)]?.count ?? 0) < CUT_TRIES)
    .sort((a, b) => a.y - b.y || a.x - b.x || a.z - b.z)[0]
  return due ? { id: `canopy-log:${key(due)}`, kind: 'cut', position: due, origin, dependencies: [], expectedCells: [], look: null } : null
}

// After the cut step: a log taken is gone from the rest; a miss counts against its tries.
function noteCut (ctx, step, out, { now = Date.now } = {}) {
  const memo = memoOf(ctx), cell = key(step.position)
  if (!memo) return
  if (out?.status === 'completed') { delete memo.rest[cell]; delete memo.cutTries?.[cell]; return }
  if (out?.status === 'interrupted') return
  const tries = memo.cutTries ??= {}
  tries[cell] = { count: (tries[cell]?.count ?? 0) + 1, at: now(), round: tries[cell]?.round ?? 0 }
  if (Object.keys(tries).length > 256) delete tries[Object.keys(tries)[0]]
}

// The expedition's step for the plot's trees: a given-up log is cut (one try), else a tree may be taken up as the tree
// record (then dragon-tree.js finishTree fells it). null when this is not the work now.
async function plotTreeStep (ctx, { now = Date.now, execute = null } = {}) {
  const here = settle(ctx, now)
  if (!here) return null
  const step = restedLogStep(ctx, here.origin, { now })
  if (!step) { adoptPlotTree(ctx, { now }); return null }
  const run = execute ?? require('./waterguard-place').executeWaterguardStep
  // A cut sends no placement: the journal of the build's placements has nothing to hold for it.
  let out = null
  try { out = await run(ctx, step, { origin: here.origin, beforeAction: async () => true }) } catch (error) { out = { status: 'blocked', code: 'WATERGUARD_CUT_ERROR', reason: String(error?.message ?? error).slice(0, 120) } }
  noteCut(ctx, step, out, { now })
  const at = `(${step.position.x}, ${step.position.y}, ${step.position.z})`
  ctx.log?.(out?.status === 'completed' ? `プレイヤーモード: 拠点の上に残った木の原木を伐りました ${at}` : `プレイヤーモード: 拠点の上に残った木の原木 ${at} を伐れませんでした（${out?.code ?? '不明'}${out?.reason ? `: ${out.reason}` : ''}）`)
  return { phase: 'working', reason: '拠点の上に残った木の原木を伐っています。' }
}

module.exports = { adoptPlotTree, plotLogs, restedLogStep, noteCut, plotTreeStep, TALL, REST_MS, CUT_TRIES }
