'use strict'

// A mine that was left with its shaft and stores standing is taken up again before a new one is surveyed and built.
//
// The first mine of the Realm, 50 m from the base, was left on 2026-12-01 20:59 JST with its upper level worked out,
// two hours before a second level could be stacked in a shaft (mine-extension.js STACKED). Its footprint was then
// protected from the next plan, and the nearest site that planned lay 150 m from the base: about fifty minutes of
// survey and building, and every trip home three times as long. Owner 23:12 JST: 「拠点と離れた場所でマイニング場
// 作ってるけど近場になかったっけ」; 23:39 「はい」 to reusing such a mine by adding a level.
//
// - A left mine can be taken up again (revivable) while it has one layer, its shaft and stores are recorded, it was
//   not left for a shaft that cannot be built, and stacking has not already been tried and refused there.
// - With no mine in hand, the nearest such mine to the home is taken up instead of a search for a new site.
// - A mine in hand at least SWITCH_M farther from the home than such a mine is put by for it (when no work is open
//   and the Bot is outside): it keeps its cursor and is itself taken up again later.
// Only for the resources a second level is stacked for. What was dug stays where its cursor says; the controller
// reads shaft, stores and corridors again from the received world before it trusts them (resumeMineState).
const state = require('./mine-state')
const { STACKED } = require('./mine-extension')
const { mineSteps, MAX_SHAFT_DEPTH } = require('./mine-geometry')
const { supportsResource, DEEP_RESOURCES, MAX_LAYERS, shortIronRoute, IRON_BAND, IRON_LANDING_HIGH } = require('./mine-layers')
const { DIAMOND_PREFERRED_Y } = require('./mine-plan')
const { entryShut } = require('./mine-needs')

const SWITCH_M = 64
const flat = (a, b) => Math.hypot(a.x - b.x, a.z - b.z)

function unfinishedLayers (site, resource) {
  const plan = site?.plan
  if (!plan?.layers?.length || !Array.isArray(plan?.segments) || !resource) return []
  return plan.layers.filter(layer => {
    if (!supportsResource(layer, resource)) return false
    const saved = site.progress?.[layer.id]
    const total = mineSteps(plan, { layer: layer.id }).length
    const cursor = Number.isInteger(saved?.cursor) ? saved.cursor : 0
    return total > 0 && cursor < total
  })
}

function canExtendFor (site, resource, liveScope = null) {
  const plan = site?.plan
  if (!plan?.layers?.length || Object.keys(site.storage?.pairs ?? {}).length === 0) return false
  if (liveScope && site.extensionDeferredScope === liveScope) return false
  if (!resource || STACKED.includes(resource)) {
    return plan.layers.length === 1 && plan.layers[0].id === 'upper' && !site.stackTried
  }
  if (DEEP_RESOURCES.includes(resource)) {
    if (site.deepTried || plan.layers.some(layer => supportsResource(layer, resource))) return false
    if (plan.layers.length >= MAX_LAYERS) return false
    const bottomY = plan.shaft?.bottomY, surfaceY = plan.site?.surfaceY
    return Number.isFinite(bottomY) && Number.isFinite(surfaceY) && bottomY - 6 >= Math.max(-58, surfaceY - MAX_SHAFT_DEPTH)
  }
  return false
}

// A site retired as stalled at its entrance (MINE_ENTRANCE_STALLED) is taken up once more (`entryRetried`). Until
// 2026-12-25 the night counted as that stall (goal/stall-release.js mineShaftEntry, dragon-trip.js): every site of the new
// world was retired so at nightfall, three of them 18-23 m from the bed with nothing dug and one with its shaft dug from
// Y115 to Y98 (live 2026-12-24 17:20 to 12-25 02:48 JST). Retired, a site was never taken up again and its planned
// workings stayed kept from the next plan. Taken up again, its entrance's stall counts begin anew; a second such
// retirement is final.
const entryRetry = site => site?.retireReason === 'MINE_ENTRANCE_STALLED' && site.entryRetried !== true

function revivable (site, world, resource = null, liveScope = null) {
  const plan = site?.plan
  // A mine retired for its way in (MINE_ENTRY_UNREACHABLE) stays retired like any other reason: nothing mends a floor
  // with air under it, and taken up again once its ten-minute shut was over it held the Bot at the same hole (live
  // 2026-12-11 19:03 JST, (15358, 11501), twelve minutes after it was retired).
  const surveyed = site?.retireReason === 'MINE_DIAMOND_SURVEY'
  if (!plan || !state.sameWorld(plan.scope, world) || (site.retireReason && !entryRetry(site) && !surveyed) || !site.shaft || !plan.shaft?.approach) return false
  if (resource === 'diamond' && surveyed) return false
  if (resource && unfinishedLayers(site, resource).length > 0) return true
  return canExtendFor(site, resource, liveScope)
}

function highFloorOnly (site, open) {
  return site.plan.layers.length >= MAX_LAYERS && open.length > 0 &&
    open.every(layer => layer.y > IRON_LANDING_HIGH && site.progress?.[layer.id]?.confirmedSteps >= 128)
}

function canSurveyIron (site) {
  const { plan, shaft } = site
  return plan.layers.length < MAX_LAYERS && shaft?.depth === plan.shaft.bottomY &&
    shaft.depth <= IRON_BAND.low - 6 && plan.layers[0].y >= IRON_BAND.high + 6 &&
    plan.layers.some(l => l.y === shaft.depth && shaft.landings?.[l.id]) &&
    !plan.layers.some(l => l.y >= IRON_BAND.low && l.y <= IRON_BAND.high && supportsResource(l, 'raw_iron'))
}

function reviveRank (site, resource) {
  if (!resource) return 0
  const open = unfinishedLayers(site, resource)
  if (!open.length) return 3
  if (resource === 'raw_iron' && shortIronRoute(site)) return 0
  if (resource === 'raw_iron' && highFloorOnly(site, open)) return 2
  if (resource === 'diamond' && site.diamondSurveyed) return 2
  if (resource === 'diamond' && open.some(layer => layer.y === DIAMOND_PREFERRED_Y)) return 0
  return 1
}

// The revivable mines, preferring an unfinished matching layer (e.g. an existing Y=-55 diamond layer) then nearest the home.
// A mine shut for a refused way in (its entrance floor gone: mine-needs.js noteEntry) is passed over while shut: the
// retired upper mine at (15358, 11501) was taken up again for an iron helmet's raw iron, and 「採掘場の入口の床と頭上を
// 再確認します」 held the Bot there (live 2026-12-11 18:33 JST).
function nearest (sites, world, home, resource = null, liveScope = null, now = Date.now()) {
  if (!home || ![home.x, home.z].every(Number.isFinite)) return []
  return (sites ?? [])
    .filter(site => revivable(site, world, resource, liveScope) && !entryShut(site, now))
    .sort((a, b) => reviveRank(a, resource) - reviveRank(b, resource) || flat(a.plan.shaft.approach, home) - flat(b.plan.shaft.approach, home))
}

// The left mine a mine in hand (its plan) is put by for, or null.
function nearerSite (sites, world, home, plan, resource = null, currentBranch = null, liveScope = null, now = Date.now()) {
  const best = nearest(sites, world, home, resource, liveScope, now)[0]
  if (!best || !plan?.shaft?.approach) return null
  if (resource && currentBranch) {
    const other = unfinishedLayers(best, resource), here = unfinishedLayers(currentBranch, resource)
    const bestOpen = other.length > 0, currentOpen = here.length > 0
    if (bestOpen && !currentOpen) return best
    if (!bestOpen && currentOpen) return null
    if (resource === 'raw_iron' && bestOpen && currentOpen) {
      const target = shortIronRoute(best), active = shortIronRoute(currentBranch)
      if (active) return null
      if (currentBranch.intent || currentBranch.pendingAction || currentBranch.segmentTask || currentBranch.vein) return null
      if (target) return best
      if (highFloorOnly(best, other) && !highFloorOnly(currentBranch, here)) return null
      if (currentBranch.request?.requester === 'stronghold' && currentBranch.request.targetHeld >= 6 &&
          highFloorOnly(currentBranch, here) && canSurveyIron(best)) return best
    }
    // A nearby iron refit must not undo the switch to fresh diamond
    // workings or send a fresh order back to the old shallow floor.
    if (resource === 'diamond' && bestOpen && currentOpen &&
        !!currentBranch.diamondSurveyed !== !!best.diamondSurveyed) return best.diamondSurveyed ? null : best
  }
  return flat(plan.shaft.approach, home) - flat(best.plan.shaft.approach, home) >= SWITCH_M ? best : null
}

// The mine's working record again, from what its retirement kept.
function reviveSite (site) {
  const plan = structuredClone(site.plan)
  const progress = Object.fromEntries(plan.layers.map(layer => {
    const fresh = state.createMineState(plan, { layer: layer.id }), saved = site.progress?.[layer.id] ?? {}
    const cursor = Number.isInteger(saved.cursor) ? Math.max(0, Math.min(fresh.stepCount, saved.cursor)) : 0
    return [layer.id, { ...fresh, cursor, ...(saved.orderVersion ? { orderVersion: saved.orderVersion } : {}), blocked: structuredClone(saved.blocked ?? []), confirmedSteps: Number.isInteger(saved.confirmedSteps) ? saved.confirmedSteps : 0, status: cursor === fresh.stepCount ? 'partial' : cursor ? 'building' : 'planned' }]
  }))
  const retried = entryRetry(site) || site.entryRetried === true, shaft = structuredClone(site.shaft)
  if (entryRetry(site) && shaft) { delete shaft.entryStalled; delete shaft.entryFailures }
  return { version: 1, plan, progress, shaft, storage: structuredClone(site.storage ?? { pairs: {} }), request: null, failures: {}, revived: true, ...(site.stackTried ? { stackTried: true } : {}), ...(site.deepTried ? { deepTried: true } : {}), ...(site.entryShut ? { entryShut: structuredClone(site.entryShut) } : {}), ...(retried ? { entryRetried: true } : {}) }
}

module.exports = { revivable, unfinishedLayers, nearest, nearerSite, reviveSite, SWITCH_M }
