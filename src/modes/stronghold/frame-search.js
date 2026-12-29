'use strict'

// Only observed frame rings can finish a search. Retain earlier
// destinations and survey a grid around each unconfirmed estimate.
const { predictedStrongholds, makingProgress, savedEstimate } = require('./stronghold-seed')
const { observedScope } = require('../../movement/server-position-verifier')
const failed = new WeakSet()
const dist = (a, b) => Math.hypot(a.x - b.x, a.z - b.z)

async function prepare (ctx, s) {
  if (s.surface || s.portal || s.seedSites?.length || !ctx.shared || failed.has(ctx.shared)) return true
  if (!/^1\.26\.(60|70)$/.test(ctx.runtime.raw()?.version)) return true
  const feet = ctx.getFeet(), scope = observedScope(ctx.runtime.mineState?.())
  if (!scope || !valid(feet)) return true
  let seed
  try { seed = ctx.runtime.host?.()?.meta?.startGame?.seed } catch { return true }
  if (seed == null) return true
  const grid = predictedStrongholds(seed, feet, 12)
  let model
  try { model = await require('../../../vendor/bedrock-strongholds').predict(seed, grid) } catch { /* ordinary seed grid remains usable */ }
  if (ctx.cancelled() || scope !== observedScope(ctx.runtime.mineState?.()) || s.surface || s.portal) return false
  if (!model?.villages?.length) {
    failed.add(ctx.shared)
    ctx.log?.('要塞遠征: 村の位置を計算できなかったため、通常のシード候補を調べます。')
    return true
  }
  const sites = [...model.villages, ...model.remote].filter(valid).sort((a, b) => dist(a, feet) - dist(b, feet))
  s.seedSites = sites
  const first = sites[0]
  if (!s.frameSearch && (!valid(s.seedGuess) || grid.some(p => key(p) === key(s.seedGuess)))) {
    s.seedGuess = first
    delete s.seedDone
  }
  ctx.log?.(`要塞遠征: シード値とバイオームから推定した最寄りのポータル候補は (${first.x}, ${first.z}) です。現地で12枠を確認します。`)
  return true
}

const valid = p => Number.isFinite(p?.x) && Number.isFinite(p?.z)
const key = p => p.x + ',' + p.z
function candidates (ctx, feet) {
  let seed
  try { seed = ctx.runtime.host?.()?.meta?.startGame?.seed } catch { return [] }
  return predictedStrongholds(seed, feet, 12)
}

function target (ctx, s) {
  const feet = ctx.getFeet()
  if (!valid(feet)) return null
  if (valid(s.surface)) return s.surface
  if (valid(s.frameSearch?.point)) return s.frameSearch.point
  const estimate = savedEstimate(s)
  if (valid(estimate)) return estimate
  if (!valid(s.seedGuess)) s.seedGuess = s.seedSites?.find(valid) ?? candidates(ctx, feet)[0] ?? null
  if (s.seedGuess) {
    if (s.seedDone === 'given-up') {
      advance(ctx, s, s.seedGuess)
      return s.frameSearch.point
    }
    return s.seedGuess
  }
  const point = { x: Math.floor(feet.x), z: Math.floor(feet.z) }
  s.frameSearch = { origin: point, point, index: 0 }
  return point
}

// Walk the complete perimeter of each square. A 64 m step overlaps
// the neighbouring 7 x 7 chunk surveys, even at a chunk boundary.
function offset (index) {
  const k = Math.floor((Math.sqrt(index + 1) + 1) / 2)
  const i = index - (2 * k - 1) ** 2 + 1
  const side = Math.floor(i / (2 * k)), along = i % (2 * k)
  return [[k, -k + along], [k - along, k], [-k, k - along], [-k + along, -k]][side]
}

function advance (ctx, s, point) {
  delete s.surveyTravel
  const search = s.frameSearch ??= { origin: { x: point.x, z: point.z }, index: 0 }
  // When the legacy estimate misses, check a nearby modelled portal
  // before surveying the entire surrounding square. Preserve its history.
  const sites = (s.seedSites ?? []).filter(valid).sort((a, b) => dist(a, point) - dist(b, point))
  const near = !search.index && valid(savedEstimate(s)) && sites.some(p => dist(p, point) > 20 && dist(p, point) <= 512)
  if (near || search.index >= 8 && search.index % 8 === 0) {
    const tried = s.surveyedCandidates ??= []
    if (!tried.includes(key(search.origin))) tried.push(key(search.origin))
    if (tried.length > Math.max(12, sites.length + 1)) tried.shift()
    const options = sites.length ? sites : [s.seedGuess, ...candidates(ctx, ctx.getFeet())]
    const next = options.find(p => valid(p) && !tried.includes(key(p)) && (!near || dist(p, point) > 20 && dist(p, point) <= 512))
    if (next) {
      s.seedGuess = next
      delete s.seedDone
      if (valid(savedEstimate(s))) s.previousEstimate = s.destination
      delete s.destination
      delete s.triangulated
      delete s.frameSearch
      return
    }
  }
  const [dx, dz] = offset(search.index++)
  search.point = { x: search.origin.x + dx * 64, z: search.origin.z + dz * 64 }
}

module.exports = { prepare, target, advance, makingProgress }
