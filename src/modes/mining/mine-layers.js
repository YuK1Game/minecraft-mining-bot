'use strict'

// Layer identity is durable. Resource roles are independent of the old upper/lower
// labels, so adding a nearby iron level cannot become the diamond destination.
const SURFACE_RESOURCES = ['raw_iron', 'coal', 'cobblestone', 'raw_copper']
const DEEP_RESOURCES = ['diamond', 'raw_gold', 'redstone']
const MAX_LAYERS = 12
// The heights where iron is found most. Bedrock (since 1.18, as Java) puts a chunk's iron under the mountains in a
// middle band from Y-24 to Y56, densest at Y16, and a small even share from Y-64 to Y72: a level at Y48 holds about a
// third of what one at Y16 holds (mine-iron-band.js).
const IRON_BAND = Object.freeze({ low: 8, high: 24 })
// The shoulders of this band are only used for iron actually seen along
// the planned corridors of an existing shaft.
const IRON_LANDING_HIGH = IRON_BAND.high + 8
const IRON_LANDING_LOW = IRON_BAND.low - 8
const layerFor = resource => SURFACE_RESOURCES.includes(resource) ? 'upper' : 'lower'
function supportsResource (layer, resource) {
  if (!layer) return false
  if (Array.isArray(layer.resources)) return layer.resources.includes(resource)
  // Read historical plans without renaming layers, segment IDs, or saved cursors.
  return (layer.id === 'upper' || layer.stacked === true ? SURFACE_RESOURCES : DEEP_RESOURCES).includes(resource)
}
function finishedLayer (branch, layer) {
  const progress = branch?.progress?.[layer.id]
  return !!progress && Number.isSafeInteger(progress.stepCount) && progress.cursor >= progress.stepCount
}

// Keep the order on an existing surveyed branch through the last cut
// and the immediately following inspection of the exposed vein.
function resumedIron (branch) {
  const task = branch?.resumedIron, request = branch?.request
  if (!task || request?.resource !== 'raw_iron' || request.layer !== task.layer ||
      !branch.shaft?.landings?.[task.layer] || !branch.lobbyReady?.[task.layer]) return null
  const state = branch.progress?.[task.layer]
  if (!state || !Number.isInteger(task.end) || task.end < 0 || task.end >= state.stepCount ||
      state.blocked?.some(s => s.fromCursor <= task.end && s.toCursor > task.end)) return null
  return branch.plan.layers.find(l => l.id === task.layer && supportsResource(l, request.resource)) ?? null
}
// A saved landing and a short remaining survey are useful even after
// switching shafts. They are destinations only. The ordinary shaft and
// corridor checks still own each walk and extraction.
const ironRoutes = new WeakMap()
function shortIronRoute (branch) {
  const plan = branch?.plan
  if (!plan?.segments || !branch?.shaft?.landings) return null
  let best = null
  for (const layer of plan.layers) {
    const route = layer.oreRoute, state = branch.progress?.[layer.id]
    if (route?.resource !== 'raw_iron' || !supportsResource(layer, 'raw_iron') ||
        !branch.shaft.landings[layer.id] || !Number.isInteger(state?.cursor) || finishedLayer(branch, layer)) continue
    const last = route.followUps?.at(-1) ?? route
    if (!last.ends || last.resource === 'coal') continue
    let cached = ironRoutes.get(layer)
    if (cached?.plan !== plan || cached.last !== last) {
      const steps = require('./mine-geometry').mineSteps(plan, { layer: layer.id })
      const end = steps.findLastIndex(s => last.ends[s.segmentId] === s.offset)
      cached = { plan, steps, last, end }
      ironRoutes.set(layer, cached)
    }
    const left = cached.end - state.cursor + 1
    if (left < 1 || left > 24 || left >= (best?.left ?? Infinity) ||
        state.blocked?.some(s => s.fromCursor <= cached.end && s.toCursor > state.cursor) ||
        cached.steps.slice(state.cursor, cached.end + 1).some(s => plan.closed?.includes(s.id))) continue
    best = { layer, left }
  }
  return best?.layer ?? null
}
function selectedLayer (branch, resource) {
  const resumed = resource === 'raw_iron' && resumedIron(branch)
  if (resumed) return resumed
  if (resource === 'raw_iron' && branch?.revived && !branch.segmentTask && !branch.vein && !branch.intent && !branch.pendingAction) {
    const surveyed = shortIronRoute(branch)
    if (surveyed) return surveyed
  }
  const layers = (branch?.plan?.layers ?? []).filter(layer => supportsResource(layer, resource))
  // Keep a delivered/paused demand on its own suitable unfinished layer.
  const previous = branch?.request?.resource === resource && layers.find(layer => layer.id === branch.request.layer && !finishedLayer(branch, layer))
  const preferred = resource === 'diamond' && layers.find(layer => layer.y === -55 && !finishedLayer(branch, layer))
  // Iron is taken from an unfinished level in its band before the request's own level above it (mine-iron-band.js).
  const band = resource === 'raw_iron' && layers.find(layer => layer.y >= IRON_BAND.low && layer.y <= IRON_BAND.high && !finishedLayer(branch, layer))
  const landing = resource === 'raw_iron' && branch?.ironBand?.layer &&
    layers.find(l => l.id === branch.ironBand.layer && l.y >= IRON_LANDING_LOW && l.y <= IRON_LANDING_HIGH && !finishedLayer(branch, l))
  // compactSite retains the shaft and surveyed routes, not the live
  // ironBand selection. Recover that preference between tasks only.
  const revived = resource === 'raw_iron' && branch?.revived && !band && !landing &&
    !branch.segmentTask && !branch.pendingAction && !branch.intent && !branch.vein &&
    (!previous || previous.y > IRON_LANDING_HIGH || previous.y < IRON_LANDING_LOW) &&
    layers.findLast(l => l.y >= IRON_LANDING_LOW && l.y <= IRON_LANDING_HIGH &&
      branch.shaft?.landings?.[l.id] && branch.progress?.[l.id]?.confirmedSteps > 0 && !finishedLayer(branch, l) &&
      l.oreRoute?.resource === 'raw_iron' && Object.keys(l.oreRoute.ends ?? {}).length > 0)
  // Gold boot repairs do not require a new trip all the way to the
  // diamond floor when a nearer deep landing is already commissioned.
  const gold = resource === 'raw_gold' && !previous && branch?.request?.requester === 'nether' &&
    layers.filter(l => branch.lobbyReady?.[l.id] && branch.shaft?.landings?.[l.id] &&
      branch.progress?.[l.id] && !finishedLayer(branch, l)).sort((a, b) => b.y - a.y)[0]
  return band || landing || revived || previous || preferred || gold || layers.find(layer => !finishedLayer(branch, layer)) || layers.at(-1) || null
}
function nextLayerId (plan) {
  if (!plan.layers.some(layer => layer.id === 'lower')) return 'lower'
  let n = 2
  while (plan.layers.some(layer => layer.id === `layer-${n}`)) n++
  return `layer-${n}`
}
const layerOf = (branch, resource) => selectedLayer(branch, resource)?.id ?? nextLayerId(branch?.plan ?? { layers: [] })

module.exports = { SURFACE_RESOURCES, DEEP_RESOURCES, MAX_LAYERS, IRON_BAND, IRON_LANDING_HIGH, IRON_LANDING_LOW, layerFor, layerOf, selectedLayer, resumedIron, supportsResource, finishedLayer, nextLayerId, shortIronRoute }
