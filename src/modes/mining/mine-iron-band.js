'use strict'

// Iron asked for by the dozen (the shield and the iron armour ask 24 at once: dragon-supplies.js kitIron) from a mine
// whose iron level stands above the band where iron is found most: a level in that band is added to the same shaft
// first (mine-layers.js IRON_BAND), and the iron is mined there (mine-layers.js selectedLayer).
// The planner chose the shaft's level for the three iron of the pickaxe, where the shallow shaft cost least (mine-plan.js
// optimisticCost): Y48 under a surface at Y112. Bedrock puts most of a chunk's iron between Y-24 and Y56, densest at
// Y16; at Y48 a level holds about a third of that.
// Live 2026-12-25 03:40-05:50 JST, plan 3ca68b347d83f0d158a9 at Y48: five iron ores in two hours of corridor, about
// 2.5 an hour; the 24 of the armour would have taken some ten hours.
// Only a level that the received terrain plans now is taken: nothing is walked to, observed or retired for it (the
// lower extension's own search may do all three: mine-sites.js ensureMineLayer). A try that plans nothing leaves the
// mine as it was and is tried again after RETRY_MS.
const { planMineExtension } = require('./mine-extension')
const { selectedLayer, supportsResource, MAX_LAYERS, IRON_BAND } = require('./mine-layers')
const { protectedBySites } = require('./mine-sites')
const state = require('./mine-state')
const { count, scope, live, save, blocked, stopped } = require('./mine-common')
const { kitNeed } = require('../house/kit-iron')

// Iron still wanted from the mine before a level is added for it: the 24 of the armour, not the last one of a pickaxe.
const BAND_NEED = 6
// A level this far above the band's top is the one the band replaces (Y48 does; Y32 holds two thirds of Y16's iron).
const ABOVE = 8
const RETRY_MS = 60 * 60000
// The band's terrain is read as received: only from beside the shaft (away from it, unreceived cells only fail the try).
const NEAR = 32
const raw = ctx => ctx.runtime.mineState?.() ?? ctx.runtime.raw()
const inBand = y => y >= IRON_BAND.low && y <= IRON_BAND.high

// The iron still to come: the request's, or what the diamond kit still lacks when that is more (house/kit-iron.js). The
// pickaxe asks for its three first, and the shield's and the armour's 25 come right after it: asked for alone, the three
// were mined at Y48 at 2.5 an hour (live 2026-12-25 06:40 JST, 「iron_pickaxe 0/1 ← iron_ingot 0/3 ← raw_iron 0/3」,
// no armour and no shield) before the band was looked at.
function ironToCome (ctx, { resource, targetHeld }) {
  const request = targetHeld - count(ctx, resource)
  const inventory = ctx.runtime?.inventory?.()
  if (resource !== 'raw_iron' || !Array.isArray(inventory?.items)) return request
  const kit = kitNeed(inventory, { worn: ctx.runtime?.armor?.() ?? null, diamondFirst: ctx.shared?.playerDiamondFirst === true })
  return Math.max(request, kit - count(ctx, 'raw_iron') - count(ctx, 'iron_ingot'))
}

function bandWanted (ctx, branch, { resource, targetHeld }) {
  if (resource !== 'raw_iron' || !branch?.plan || branch.retiring || branch.segmentTask || branch.vein || branch.pendingAction) return false
  if (ironToCome(ctx, { resource, targetHeld }) < BAND_NEED) return false
  const layers = branch.plan.layers ?? []
  // One band level a mine (worked out, the iron goes on by the ordinary stacking: mine-controller.js stackOrRetire), and
  // only under the shaft's bottom (a shaft already below the band, as for the diamonds at Y-55, takes no level over it).
  if (layers.length >= MAX_LAYERS || layers.some(layer => supportsResource(layer, resource) && inBand(layer.y)) || !(branch.plan.shaft?.bottomY - 6 >= IRON_BAND.high)) return false
  const current = selectedLayer(branch, resource)
  if (!current || current.y <= IRON_BAND.high + ABOVE) return false
  const until = branch.ironBand?.until
  if (Number.isFinite(until) && (ctx.now ?? Date.now)() < until) return false
  const feet = ctx.getFeet?.(), approach = branch.plan.shaft?.approach
  return !!feet && !!approach && Math.hypot(feet.x - approach.x, feet.z - approach.z) <= NEAR
}

// null to go on with the request as it was (the level added or not); a result only when the record could not be saved.
async function addIronBand (ctx, branch, request) {
  if (!bandWanted(ctx, branch, request)) return null
  const before = scope(ctx), previous = branch.plan, mine = ctx.memory.early.mine, now = (ctx.now ?? Date.now)()
  const current = selectedLayer(branch, request.resource), need = ironToCome(ctx, request)
  const world = ctx.runtime.host?.()?.world ?? { getBlock: ctx.getBlock }
  const planned = await planMineExtension({ world, getState: () => raw(ctx), plan: previous, origin: ctx.getFeet(), resource: request.resource, targetCount: need, band: IRON_BAND,
    ownedFills: [...(branch.supportFills ?? []), ...(branch.temporarySeals ?? [])], isProtected: protectedBySites(mine.sites ?? [], previous.scope) }, { signal: ctx.signal })
  if (!live(ctx, before)) return stopped()
  if (mine.branch !== branch || branch.plan !== previous) return null
  let progress = null, code = planned.code ?? planned.status ?? 'MINE_PLAN_FAILED'
  if (planned.status === 'planned') {
    try { progress = state.extendMineProgress(branch.progress, { previous, plan: planned.plan }) } catch { code = 'MINE_EXTENSION_STATE_INVALID' }
  }
  if (!progress) {
    branch.ironBand = { at: now, until: now + RETRY_MS, code }
    if (!await save(ctx, branch, before)) return blocked('MINE_CHECKPOINT', '鉄の多い高さの採掘層を見送った記録を保存します。', 'owner_released')
    ctx.log?.(`採掘場: 鉄の多い高さ（Y${IRON_BAND.low}〜${IRON_BAND.high}）に採掘層を計画できませんでした（${branch.ironBand.code}）。Y${current.y} の層で続け、${RETRY_MS / 60000} 分後に見直します`)
    return null
  }
  const added = planned.plan.layers.find(layer => !previous.layers.some(old => old.id === layer.id))
  const previousProgress = branch.progress, previousBand = branch.ironBand
  branch.plan = planned.plan; branch.progress = progress; branch.ironBand = { at: now, layer: added.id, y: added.y }
  if (!await save(ctx, branch, before)) {
    branch.plan = previous; branch.progress = previousProgress
    if (previousBand) branch.ironBand = previousBand
    else delete branch.ironBand
    return blocked('MINE_CHECKPOINT', '鉄の多い高さに足す採掘層の計画を保存します。', 'owner_released')
  }
  ctx.log?.(`採掘場: Y${current.y} の層は鉄が少ないため、同じ縦坑を延ばして鉄の多い Y${added.y} に採掘層 ${added.id} を足しました（raw_iron ${count(ctx, request.resource)}/${request.targetHeld}）`)
  return null
}

module.exports = { addIronBand, bandWanted, BAND_NEED, RETRY_MS }
