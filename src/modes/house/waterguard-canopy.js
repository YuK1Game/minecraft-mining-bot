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
// - Received blocks only: an unreceived cell is not a log, and a log counts as gone only by the received block.
const { treeAt } = require('../dragon-tree')
const { siteBounds, tagged } = require('./waterguard-site')

const LOG = /^minecraft:(?!stripped_)[a-z_]+_log$/
const TALL = 24, BELOW = 3, NEAR_M = 32, SCAN_MS = 15000, REST_MS = 20 * 60000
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
function adoptPlotTree (ctx, { now = Date.now } = {}) {
  const shared = ctx?.shared, origin = shared?.playerHouse?.origin
  if (!shared || shared.playerTree || !tagged(origin) || typeof ctx.getBlock !== 'function') return false
  const memo = shared.waterguardPlotTrees ??= { scanAt: -Infinity, rest: {}, adopted: null }
  const getBlock = (x, y, z) => ctx.getBlock(x, y, z)
  // The tree taken last time is over (felled, given up or left): what of it still stands rests.
  if (memo.adopted) {
    for (const at of memo.adopted) if (natural(getBlock(at.x, at.y, at.z))) memo.rest[key(at)] = now()
    memo.adopted = null
  }
  const feet = ctx.getFeet?.()
  if (!feet || Math.hypot(feet.x - (origin.x + 8.5), feet.z - (origin.z + 8.5)) > NEAR_M) return false
  if (now() - memo.scanAt < SCAN_MS) return false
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

module.exports = { adoptPlotTree, plotLogs, TALL, REST_MS }
