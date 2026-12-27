'use strict'

const { setImmediate: immediate } = require('node:timers/promises')
const { surveyMineRegions } = require('./mine-survey-regions')
const { evaluateMineGeometry, lowerLevels, resourceName, withClosed, DIAMOND_PREFERRED_Y } = require('./mine-plan')
const { extendMineGeometry, defaultDropEstimate, point, MAX_SHAFT_DEPTH, EXTENSION_HORIZON } = require('./mine-geometry')
const { nextLayerId, SURFACE_RESOURCES, DEEP_RESOURCES, MAX_LAYERS, IRON_BAND, IRON_LANDING_LOW, IRON_LANDING_HIGH } = require('./mine-layers')
const { mineWorldScope, mineLiveScope, sameWorld } = require('./mine-state')
const fail = code => { throw Object.assign(new Error(code), { code }) }
// The resources whose worked-out upper level is followed by a second level in the same shaft before the mine is left
// (owner 2026-12-01 22:23 JST: 「Y16のブランチマイニング場を掘り尽くしたとして、そのあとY21もしくはY11の階層にも同じ
// ブランチマイニング場を作ればそこにも鉄あるよね？」「はい」). A new mine cost about fifty minutes that evening (twenty of
// survey, thirty of shaft, store and main) with 1,509 iron ores received around the old one.
// The level is taken from the received ore within STACK_REACH under the upper level (the planner's own gap is six).
const STACKED = ['raw_iron', 'coal'], STACK_REACH = 12
// A level asked for in a band of heights (mine-layers.js IRON_BAND, by mine-iron-band.js) is taken from the ore received
// in the band, not from the reach under the upper level.
const validBand = (band, plan) => band == null || Number.isInteger(band.low) && Number.isInteger(band.high) && band.low <= band.high && band.high <= plan.shaft.bottomY - 6

// One refused height: { y, why, at?, name?, kept? }. why: the evaluation's stage (shaft_void, storage, construction), the
// code of a geometry that could not be made (MINE_STORAGE_BUDGET...), 'unknown' or 'no_ore'. kept: the block was refused
// as kept for a left site or the house (isProtected), not for what it is: the solid floors refused at 09:45 JST were
// told only as 「収納室の床（214, 18, 121 の andesite）」 (live 2026-12-25, mine-kept.js).
function refusalOf (y, evaluation) {
  const sample = evaluation.unsafe?.blocks?.[0]
  const why = evaluation.unsafe?.stage ?? evaluation.code ?? (evaluation.unknown ? 'unknown' : 'no_ore')
  return { y, why, ...(sample?.at ? { at: sample.at } : {}), ...(sample?.name ? { name: String(sample.name).replace(/^minecraft:/, '') } : {}), ...(sample?.protected ? { kept: true } : {}) }
}

// A band asked for (mine-iron-band.js) is tried at the heights of the ore received in it first, then at every other height
// of it, nearest its middle (where the iron is densest) first: the iron lies all through the band, while a cave under the
// new level's storage room refuses a height whatever ore it holds. Live 2026-12-25 08:44 JST, mine 3ca68b347d83f0d158a9
// at (212, 123): every height of the received ore was refused (MINE_NO_SAFE_RESOURCE_PLAN); caves ran through the upper
// rooms' footprint at Y13-25 (19-58 air of its 318 cells a height), and the refusals themselves were the kept box of a
// left site (mine-kept.js). A refused height costs little (it stops at the stage that refuses it: the 17 heights of a
// 128-block level took about 120 thousand of the plan's 6 million work). A band height is a level worth digging without
// received ore along it (`openLevel`, as the deep diamond level is); the ranking still puts the heights with received ore
// first.
function bandHeights (band, taken, low, high) {
  const middle = (band.low + band.high) / 2, out = []
  for (let y = Math.max(band.low, low); y <= Math.min(band.high, high); y++) if (!taken.includes(y)) out.push(y)
  return out.sort((a, b) => Math.abs(a - middle) - Math.abs(b - middle) || a - b)
}

function extensionBounds (plan, resource = 'diamond', band = null) {
  const corners = []
  for (const u of [0, plan.site.length - 1]) for (const v of [0, plan.site.width - 1]) corners.push(point(plan, u, 0, v))
  // The four-cell margin covers floor cuts, vein reach and safety neighbours.
  // Unreceived deep sections cannot hold an iron/coal extension in this band.
  const lowest = band ? Math.max(-60, band.low - 4) : STACKED.includes(resourceName(resource)) ? Math.max(-60, plan.shaft.bottomY - STACK_REACH - 4) : -60
  let minX = Math.min(...corners.map(p => p.x)) - 4, maxX = Math.max(...corners.map(p => p.x)) + 4
  let minZ = Math.min(...corners.map(p => p.z)) - 4, maxZ = Math.max(...corners.map(p => p.z)) + 4
  // Large sites (>64) defer outer corridors beyond the 4-chunk view horizon to live inspectDig (evaluateOpenSteps).
  // Clamping the extension survey around the shaft keeps needsObservation within view instead of sending the Bot on 100 m trips.
  if (Math.max(plan.site.width, plan.site.length) > 64 && plan.shaft?.approach) {
    const cx = Math.floor(plan.shaft.approach.x), cz = Math.floor(plan.shaft.approach.z)
    minX = Math.max(minX, cx - EXTENSION_HORIZON); maxX = Math.min(maxX, cx + EXTENSION_HORIZON)
    minZ = Math.max(minZ, cz - EXTENSION_HORIZON); maxZ = Math.min(maxZ, cz + EXTENSION_HORIZON)
  }
  return { min: { x: minX, y: lowest, z: minZ }, max: { x: maxX, y: plan.shaft.bottomY + 1, z: maxZ } }
}

// The fixed footprint and upper construction never enter a new site search.
// Only lower excavation and the still-unbuilt shaft are evaluated. This result
// does not confirm the existing upper route; the movement owner checks it from
// current receipts before either descent or return.
async function planMineExtension ({ world, getState, plan, origin = plan?.shaft?.approach, resource = 'diamond', targetCount = 1,
  ownedFills = [], isProtected = () => false, maxLowerLevels = 4, maxWork = 6000000, maxCells = 2500000, yieldNow = immediate, band = null, between = false } = {}, { signal } = {}) {
  const current = getState?.(), liveScope = mineLiveScope(current), scope = mineWorldScope(current)
  if (!liveScope || !sameWorld(plan?.scope, scope)) return { status: 'blocked', code: 'MINE_SCOPE_UNKNOWN' }
  resource = resourceName(resource)
  if (!plan.layers?.length || plan.layers[0].id !== 'upper' || !['diamond', 'raw_gold', 'redstone', ...STACKED].includes(resource) || !Number.isSafeInteger(targetCount) || targetCount < 1 || targetCount > 4096 || !Number.isInteger(maxLowerLevels) || maxLowerLevels < 1 || maxLowerLevels > 8 || !Number.isInteger(maxWork) || maxWork < 1 || maxWork > 20000000 || !origin || !['x', 'y', 'z'].every(axis => Number.isFinite(origin[axis]))) return { status: 'blocked', code: 'MINE_EXTENSION_INVALID' }
  const ironLanding = between && resource === 'raw_iron' && Number.isInteger(band?.low) && Number.isInteger(band?.high) &&
    band.low >= IRON_LANDING_LOW && band.high <= IRON_LANDING_HIGH && band.low <= band.high &&
    band.low >= plan.shaft.bottomY + 6 && band.high <= plan.layers[0].y - 6
  if (band && !ironLanding && (!STACKED.includes(resource) || !validBand(band, plan))) return { status: 'blocked', code: 'MINE_EXTENSION_INVALID' }
  if (plan.layers.length >= MAX_LAYERS) return { status: 'blocked', code: 'MINE_LAYER_LIMIT', diagnostics: { unknown: 0, maximumLayers: MAX_LAYERS } }
  if (between && !ironLanding && (resource !== 'diamond' || band || plan.shaft.bottomY + 6 > Math.min(-4, plan.layers[0].y - 6))) return { status: 'blocked', code: 'MINE_EXTENSION_INVALID' }
  if (!between && plan.shaft.bottomY - 6 < Math.max(-58, plan.site.surfaceY - MAX_SHAFT_DEPTH)) return { status: 'blocked', code: 'MINE_SHAFT_DEPTH_EXCEEDED', diagnostics: { unknown: 0, maximumShaftDepth: MAX_SHAFT_DEPTH } }
  const bounds = extensionBounds(plan, resource, band)
  if (ironLanding) {
    bounds.max.y = band.high + 4
  } else if (between) {
    bounds.min.y = plan.shaft.bottomY + 2
    bounds.max.y = Math.min(0, plan.layers[0].y - 2)
  }
  const survey = await surveyMineRegions({ world, getState, bounds, maxCells, yieldNow, isProtected }, { signal })
  if (!['ready', 'partial'].includes(survey.status)) return survey
  const observed = result => ({ ...result, terrainReceipt: survey.terrainReceipt })
  let work = 0, nextYield = 512, evaluated = 0, rejectedUnknown = 0, rejectedHazard = 0
  // Why each height was refused, for the log of the caller (mine-iron-band.js): the stage that refused it with its first
  // block, the code of a geometry that could not be made, or no ore of the resource in its received part.
  const unsafeSamples = {}, refusals = []
  const guard = () => {
    if (signal?.aborted) fail('MINE_CANCELLED')
    if (mineLiveScope(getState()) !== liveScope || survey.liveScope !== liveScope) fail('MINE_SCOPE_CHANGED')
    if (!survey.current()) fail('MINE_TERRAIN_CHANGED')
    if (work > maxWork) fail('MINE_PLAN_BUDGET')
  }
  const account = () => { if (++work > maxWork) fail('MINE_PLAN_BUDGET') }
  const read = p => { account(); return survey.at(p) }
  const checkpoint = async () => { if (work >= nextYield) { nextYield = work + 512; await yieldNow(); guard() } }
  try {
    guard()
    const upperY = plan.shaft.bottomY, addedLayer = nextLayerId(plan), stacked = STACKED.includes(resource)
    // Iron and coal take a level close under the one that is worked out (STACK_REACH), not the deepest ore seen; a
    // band asked for is searched from its top (the ore over it is not counted).
    const near = band ? band.low : stacked ? upperY - STACK_REACH : -Infinity, top = band ? band.high + 6 : upperY
    const deferFarDiamond = resource === 'diamond' && Math.max(plan.site.width, plan.site.length) > 64
    const preferredDiamondYOk = DIAMOND_PREFERRED_Y >= bounds.min.y + 2 && DIAMOND_PREFERRED_Y >= plan.site.surfaceY - MAX_SHAFT_DEPTH && DIAMOND_PREFERRED_Y <= upperY - 6
    const intermediate = between ? require('./mine-between').betweenLevels(plan, survey, maxLowerLevels, resource, band) : null
    if (between && !intermediate.length) {
      if (ironLanding && survey.unknown) return observed({ status: 'observing', code: 'MINE_LOWER_ORE_OBSERVATION_NEEDED', needsObservation: survey.needsObservation })
      return observed({ status: 'blocked', code: 'MINE_NO_RECEIVED_INTERMEDIATE_SEAM' })
    }
    const observedLowers = intermediate ?? lowerLevels(survey, top, maxLowerLevels, near, resource)
    if (!observedLowers.length && !(deferFarDiamond && preferredDiamondYOk)) return observed({ status: survey.unknown ? 'observing' : 'blocked', code: survey.unknown ? 'MINE_LOWER_ORE_OBSERVATION_NEEDED' : 'MINE_NO_OBSERVED_LOWER_ORE', needsObservation: survey.needsObservation, diagnostics: { known: survey.known, unknown: survey.unknown, observedOres: survey.ores.length } })
    const lowers = intermediate ?? lowerLevels(survey, top, maxLowerLevels, Math.max(near, plan.site.surfaceY - MAX_SHAFT_DEPTH), resource)
    if (!between && resource === 'diamond' && !lowers.includes(DIAMOND_PREFERRED_Y) && preferredDiamondYOk && (lowers.length > 0 || deferFarDiamond)) lowers.unshift(DIAMOND_PREFERRED_Y)
    if (band && !between && lowers.length) lowers.push(...bandHeights(band, lowers, Math.max(near, plan.site.surfaceY - MAX_SHAFT_DEPTH, bounds.min.y + 2), upperY - 6))
    if (!lowers.length) return observed({ status: 'blocked', code: 'MINE_SHAFT_DEPTH_EXCEEDED', diagnostics: { maximumShaftDepth: MAX_SHAFT_DEPTH, observedLowerYs: observedLowers, known: survey.known, unknown: survey.unknown } })
    const extension = { resources: stacked ? SURFACE_RESOURCES : DEEP_RESOURCES, stacked, between }
    // The site, its shaft and its rooms are kept: a main that meets something ends early rather than refusing the level.
    const evaluationOptions = { origin, resource, targetCount, checkpoint, read, account, existingPlan: plan, ownedFills, workLayer: addedLayer, openLevel: !!band && !between, cutMain: true }
    let best = null
    const missingCells = new Set()
    for (const lowerY of lowers) {
      let candidate = extendMineGeometry(plan, { lowerY, ...extension })
      let evaluation = await evaluateMineGeometry(candidate, survey, evaluationOptions)
      let expected = defaultDropEstimate(plan.site.width, candidate.layers.at(-1).length ?? plan.site.length)
      for (let adjustment = 0; evaluation.eligible && adjustment < 8; adjustment++) {
        expected = Math.max(expected, evaluation.estimatedDrops[addedLayer])
        let resized
        try { resized = extendMineGeometry(plan, { lowerY, expectedDrops: { [addedLayer]: expected }, ...extension }) } catch (error) {
          if (!['MINE_STORAGE_CAPACITY_EXCEEDED', 'MINE_STORAGE_ROOM_TOO_LARGE'].includes(error.message)) throw error
          evaluation = { eligible: false, unknown: 0, hazards: 0, code: error.message }; break
        }
        const unchanged = JSON.stringify(resized.segments) === JSON.stringify(candidate.segments) && JSON.stringify(resized.storage) === JSON.stringify(candidate.storage)
        candidate = resized
        if (unchanged) break
        evaluation = await evaluateMineGeometry(candidate, survey, evaluationOptions)
        if (adjustment === 7) evaluation = { eligible: false, unknown: 0, hazards: 0, code: 'MINE_STORAGE_BUDGET' }
      }
      evaluated++
      if (evaluation.unknown) {
        rejectedUnknown++
        for (const id of evaluation.needsObservation ?? []) { if (missingCells.size < 48) missingCells.add(id) }
      }
      if (evaluation.hazards) {
        rejectedHazard++
        if (evaluation.unsafe) unsafeSamples[evaluation.unsafe.stage] ??= evaluation.unsafe.blocks
      }
      if (!evaluation.eligible) refusals.push(refusalOf(lowerY, evaluation))
      const hasOre = evaluation.availableTargetOre > 0, bestHasOre = (best?.evaluation.availableTargetOre ?? 0) > 0
      if (ironLanding && !hasOre) continue
      const preferred = resource === 'diamond' && lowerY === DIAMOND_PREFERRED_Y
      const bestPreferred = resource === 'diamond' && best?.plan.layers.find(layer => layer.id === addedLayer)?.y === DIAMOND_PREFERRED_Y
      if (evaluation.eligible && (!best || Number(hasOre) > Number(bestHasOre) || hasOre === bestHasOre && (Number(preferred) > Number(bestPreferred) || preferred === bestPreferred && (Number(evaluation.meetsTarget) > Number(best.evaluation.meetsTarget) || evaluation.meetsTarget === best.evaluation.meetsTarget && (evaluation.meetsTarget ? evaluation.targetCost < best.evaluation.targetCost : evaluation.shortfall < best.evaluation.shortfall || evaluation.shortfall === best.evaluation.shortfall && evaluation.targetCost < best.evaluation.targetCost))))) best = { plan: candidate, evaluation }
      await yieldNow(); guard()
    }
    const diagnostics = { candidates: lowers.length, evaluated, work, known: survey.known, unknown: survey.unknown, observedOres: survey.ores.length, rejectedUnknown, rejectedHazard, unsafeSamples, refusals, upperYs: [upperY], lowerYs: lowers, extension: true, addedLayer, surveyBounds: bounds, ...(band ? { band: { low: band.low, high: band.high } } : {}) }
    if (!best) return observed({ status: rejectedUnknown ? 'observing' : 'blocked', code: rejectedUnknown ? 'MINE_TERRAIN_UNKNOWN' : 'MINE_NO_SAFE_RESOURCE_PLAN', needsObservation: rejectedUnknown ? (missingCells.size ? [...missingCells, ...survey.needsObservation] : survey.needsObservation) : [], diagnostics })
    withClosed(best.plan, best.evaluation)
    if (best.evaluation.lastDiamondStep) best.plan.layers.find(l => l.id === addedLayer).lastDiamondStep = best.evaluation.lastDiamondStep
    if (best.evaluation.branchPriority?.length) {
      const layer = best.plan.layers.find(layer => layer.id === addedLayer)
      layer.branchPriority = [...best.evaluation.branchPriority]
      layer.oreRoute = structuredClone(best.evaluation.oreRoute)
    }
    best.plan.evaluation = { ...best.evaluation, observationOnly: true, source: 'current_received_world', terrainRevision: survey.revision, scope: 'lower_extension_only', existingUpperRequiresLiveValidation: true, optimality: 'best_complete_candidate_in_bounded_search', ...diagnostics }
    return observed({ status: 'planned', code: best.evaluation.meetsTarget ? 'MINE_TARGET_REACHABLE' : 'MINE_RESOURCE_SHORTFALL', plan: best.plan, diagnostics })
  } catch (error) { return observed({ status: error.code === 'MINE_CANCELLED' ? 'cancelled' : error.code === 'MINE_PLAN_BUDGET' ? 'blocked' : 'observing', code: error.code ?? 'MINE_PLAN_FAILED', reason: error.message, diagnostics: { evaluated, work } }) }
}

module.exports = { planMineExtension, extensionBounds, STACKED, STACK_REACH, IRON_BAND }
