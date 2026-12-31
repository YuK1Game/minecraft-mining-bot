'use strict'

// Down the mine's shaft to its deepest layer, for a search that is to start at lava level (obsidian: dragon-supply-gather.js).
// The obsidian step dug its own stairs down where the Bot stood, three times found no lava in reach and climbed back up,
// and from beside the base no trip of 64 m got anywhere (live 2026-12-05 17:59-20:40 JST, obsidian 0/10 for four hours),
// while the mine's shaft goes down to Y -55 with its ladders in place. One trip per DESCENT_REST_MS: a trip that did not
// get there is not asked again before.

const { received, pending, live, scope } = require('./mine-common')
const { reachLayer } = require('./mine-route')
const { ensureShaft } = require('./mine-shaft')
const { insideMine } = require('./mine-location')

const DESCENT_REST_MS = 15 * 60000, NEARER_M = 8

// The layer furthest down, or null.
const deepest = branch => (branch?.plan?.layers ?? []).filter(layer => Number.isFinite(layer?.y)).sort((a, b) => a.y - b.y)[0] ?? null

// A step of the trip, or null when there is nothing to do (no mine, the mine busy, already down there, resting).
async function descendMine (ctx, { prepare, enter, why = 'obsidian' } = {}) {
  const branch = ctx.memory?.early?.mine?.branch
  if (!branch?.plan || branch.retiring || ctx.runtime.raw()?.dimension !== 'overworld') return null
  if (branch.vein || branch.segmentTask || branch.request?.sweep === true && branch.request.delivered !== true) return null
  const layer = deepest(branch)
  if (!layer) return null
  const feet = ctx.getFeet?.()
  if (!feet) return null
  if (insideMine(ctx, branch) && Math.abs(feet.y - layer.y) <= 3) return null
  const now = (ctx.now ?? Date.now)()
  const trip = ctx.shared.mineDescent ??= {}
  if (trip.restUntil > now) return null
  if (!trip.since) {
    trip.since = now
    ctx.log?.(`プレイヤーモード: ${why} を探すため、採掘場の縦坑で最も深い層（Y ${layer.y}）へ下ります`)
  }
  // A trip that has come no nearer in ten minutes rests. Coming nearer starts the ten minutes again: a night in a covered
  // hole on the way took twelve, and the trip was given up 22 m from the shaft (live 2027-01-01 00:13-00:29 JST).
  const ladder = branch.plan.shaft?.columns?.[0]
  const left = Math.abs(feet.y - layer.y) + (ladder ? Math.hypot(feet.x - ladder.x - 0.5, feet.z - ladder.z - 0.5) : 0)
  if (!(left > (trip.left ?? Infinity) - NEARER_M)) { trip.left = left; trip.nearerAt = now }
  if (now - (trip.nearerAt ?? trip.since) > 10 * 60000) {
    ctx.shared.mineDescent = { restUntil: now + DESCENT_REST_MS }
    ctx.log?.(`プレイヤーモード: 採掘場の深い層へ下りられなかったため、${Math.round(DESCENT_REST_MS / 60000)} 分はほかの探し方をします`)
    return null
  }
  const before = scope(ctx)
  if (!insideMine(ctx, branch)) {
    const prepared = await prepare(ctx, branch, layer.id, { shaftOnly: true })
    if (!received(prepared)) return pending('縦坑の資材を確かめます。', prepared)
    const entered = await enter(ctx, branch, layer.id)
    if (!received(entered)) return pending('採掘場へ入ります。', entered)
  }
  const shaft = await ensureShaft(ctx, branch, layer.id)
  if (!received(shaft)) return pending('縦坑のはしごを確かめます。', shaft)
  const reached = await reachLayer(ctx, branch, layer.id)
  if (!live(ctx, before)) return pending('深い層へ下ります。', reached)
  if (!received(reached)) return pending('深い層へ下ります。', reached)
  ctx.shared.mineDescent = { restUntil: now + DESCENT_REST_MS }
  ctx.log?.(`プレイヤーモード: 採掘場の深い層（Y ${layer.y}）へ下りました。ここから ${why} を探します`)
  return pending('深い層へ下りました。', { status: 'completed', code: 'MINE_DESCENT_DONE', serverConfirmed: true })
}

module.exports = { descendMine, deepest, DESCENT_REST_MS }
