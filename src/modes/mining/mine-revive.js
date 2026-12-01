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

const SWITCH_M = 64
const flat = (a, b) => Math.hypot(a.x - b.x, a.z - b.z)

function revivable (site, world) {
  const plan = site?.plan
  return !!plan && state.sameWorld(plan.scope, world) && plan.layers?.length === 1 && plan.layers[0].id === 'upper' && !site.stackTried && !site.retireReason &&
    !!site.shaft && Object.keys(site.storage?.pairs ?? {}).length > 0 && !!plan.shaft?.approach
}

// The revivable mines, nearest the home first.
function nearest (sites, world, home) {
  if (!home || ![home.x, home.z].every(Number.isFinite)) return []
  return (sites ?? []).filter(site => revivable(site, world)).sort((a, b) => flat(a.plan.shaft.approach, home) - flat(b.plan.shaft.approach, home))
}

// The left mine a mine in hand (its plan) is put by for, or null.
function nearerSite (sites, world, home, plan) {
  const best = nearest(sites, world, home)[0]
  return best && plan?.shaft?.approach && flat(plan.shaft.approach, home) - flat(best.plan.shaft.approach, home) >= SWITCH_M ? best : null
}

// The mine's working record again, from what its retirement kept.
function reviveSite (site) {
  const plan = structuredClone(site.plan)
  const progress = Object.fromEntries(plan.layers.map(layer => {
    const fresh = state.createMineState(plan, { layer: layer.id }), saved = site.progress?.[layer.id] ?? {}
    const cursor = Number.isInteger(saved.cursor) ? Math.max(0, Math.min(fresh.stepCount, saved.cursor)) : 0
    return [layer.id, { ...fresh, cursor, ...(saved.orderVersion ? { orderVersion: saved.orderVersion } : {}), blocked: structuredClone(saved.blocked ?? []), confirmedSteps: Number.isInteger(saved.confirmedSteps) ? saved.confirmedSteps : 0, status: cursor === fresh.stepCount ? 'partial' : cursor ? 'building' : 'planned' }]
  }))
  return { version: 1, plan, progress, shaft: structuredClone(site.shaft), storage: structuredClone(site.storage ?? { pairs: {} }), request: null, failures: {}, revived: true }
}

module.exports = { revivable, nearest, nearerSite, reviveSite, SWITCH_M }
