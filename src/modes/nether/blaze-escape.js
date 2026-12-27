'use strict'

// A burning player needs to turn the corner *before* attempting a meal.
// The combat lease may still own the hands at that point. Only ask for it
// back if a rechecked, walkable part of our own tunnel blocks every shooter.
const { cellsNear } = require('./tunnel-refuge')
const { nearPost } = require('./blaze-spawner')
const { screened, wall } = require('./blaze-cover')
const { walkableCells } = require('../player-drops')
const { give, back } = require('./fight-yield')
const { key } = require('./tunnel-cells')
const { cellKey } = require('../../movement/plan-cache')

const gap = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)
const mid = p => ({ x: p.x + 0.5, y: p.y, z: p.z + 0.5 })
const full = b => b?.known === true && b.boundingBox === 'block' && !b.extra?.length && wall.test(b.name)
function sheltered (get, p) {
  return [[1, 0], [0, 1], [-1, 0], [0, -1]].filter(([dx, dz]) =>
    [0, 1].every(h => full(get(p.x + dx, p.y + h, p.z + dz)))).length >= 2
}

function escapeStand ({ runtime, getFeet, getBlock, memory }) {
  const dug = memory?.nether?.fortressTunnel?.dug
  const feet = getFeet?.()
  if (!dug?.length || !nearPost(memory, feet, getBlock)) return null
  const eye = { ...feet, y: feet.y + 1.62 }, host = runtime?.host?.()
  const actors = host?.entities?.nearby?.(eye, { kind: 'mob', radius: 24 }) ?? runtime?.hostiles?.() ?? []
  const foes = actors.filter(a => a.alive !== false && a.positionKnown === true &&
    a.dimension === 'nether' && a.position && (a.hostile || a.entityType === 'minecraft:blaze'))
  const shooters = foes.filter(a => a.entityType === 'minecraft:blaze' && gap(a.position, feet) <= 24)
  if (!shooters.length) return null
  const hidden = stand => shooters.every(a => [0.6, 1.2, 1.62].every(h => screened(getBlock, a.position, stand, h)))
  const at = { x: Math.floor(feet.x), y: Math.floor(feet.y + 0.001), z: Math.floor(feet.z) }
  const tunnel = new Set(dug)
  if (tunnel.has(key(at)) && sheltered(getBlock, at) && hidden(feet)) return null
  const reached = walkableCells(eye, getBlock, host?.world?.revision?.())
  const options = cellsNear(tunnel, at, getBlock).filter(p => reached.has(cellKey(p.x, p.y, p.z)) &&
    gap(p, at) >= 2 && sheltered(getBlock, p) && foes.every(a => gap(a.position, mid(p)) > 3))
  options.sort((a, b) => Math.abs(gap(a, at) - 4) - Math.abs(gap(b, at) - 4))
  const stand = options.find(p => hidden(mid(p)))
  return stand ? mid(stand) : null
}

function requestEscape (ctx, now) {
  const { shared } = ctx
  if (!shared) return false
  if (shared.gateRetreat?.until > now) return shared.gateRetreat.blazeEscape === true
  if (shared.blazeEscapeRetry > now) return false
  shared.blazeEscapeRetry = now + 450
  if (!escapeStand(ctx)) return false
  shared.blazeEscapeRetry = now + 2500
  shared.gateRetreat = { until: now + 1300, blazeEscape: true }
  return true
}

async function escape (ctx, now = Date.now()) {
  const shared = ctx.shared
  const dest = escapeStand(ctx)
  if (!dest || ctx.cancelled?.() || !ctx.hands?.walk) {
    if (shared?.gateRetreat?.blazeEscape) back(shared)
    return null
  }
  const reason = 'ブレイズの射線が通らない通路の奥まで下がり、そこで回復します。'
  ctx.activity?.(reason)
  give(shared, 3500, now)
  const lease = shared?.gateRetreat
  try {
    const walked = await ctx.hands.walk(dest, { sprint: true })
    if (!walked || ctx.cancelled?.()) return null
    return { phase: 'recovering', reason }
  } finally {
    if (shared?.gateRetreat === lease) back(shared)
  }
}

module.exports = { requestEscape, escape, escapeStand }
