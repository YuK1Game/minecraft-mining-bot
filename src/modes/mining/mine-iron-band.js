'use strict'

// Iron asked for by the dozen (the shield and the iron armour ask 24 at once: dragon-supplies.js kitIron) from a mine
// whose iron level stands above the band where iron is found most: a level in that band is added to the same shaft
// first (mine-layers.js IRON_BAND), and the iron is mined there (mine-layers.js selectedLayer).
// The planner chose the shaft's level for the three iron of the pickaxe, where the shallow shaft cost least (mine-plan.js
// optimisticCost): Y48 under a surface at Y112. Bedrock puts most of a chunk's iron between Y-24 and Y56, densest at
// Y16; at Y48 a level holds about a third of that.
// Live 2026-12-25 03:40-05:50 JST, plan 3ca68b347d83f0d158a9 at Y48: five iron ores in two hours of corridor, about
// 2.5 an hour; the 24 of the armour would have taken some ten hours.
// Nothing is walked to or retired for the band level (the lower extension's own search may do both: mine-sites.js
// ensureMineLayer). A try that plans nothing leaves the mine as it was and is tried again later.
// The band lies under what the host asks for around the Bot (host.js requestChunks: the Bot's own section, the one over
// it and the one under it), so from a level at Y48 its sections are never received by themselves: the sections the plan
// names as unreceived are asked for from where the Bot stands (mine-actions.js observe), nearest the shaft and the
// band's middle first, and the plan is made again once they come. Live 2026-12-25 07:20 JST: from the shaft's bottom
// at Y48 the try found nothing received in the band (MINE_LOWER_ORE_OBSERVATION_NEEDED), and the mine went on at Y48
// for the hour.
const { planMineExtension } = require('./mine-extension')
const { selectedLayer, supportsResource, finishedLayer, MAX_LAYERS, IRON_BAND, IRON_LANDING_LOW, IRON_LANDING_HIGH } = require('./mine-layers')
const { protectedByWorkings } = require('./mine-kept')
const state = require('./mine-state')
const { count, scope, live, save, blocked, stopped, at } = require('./mine-common')
const { kitNeed } = require('../house/kit-iron')

// Iron still wanted from the mine before a level is added for it: the 24 of the armour, not the last one of a pickaxe.
const BAND_NEED = 6
const RETRY_MS = 60 * 60000
// A try left waiting on terrain that did not come is made again sooner than one the received terrain refused.
const OBSERVE_RETRY_MS = 10 * 60000
// Within a try: the plans made at most (the first and one after each round of asking or settling), the wait for an
// answer, the pause for terrain that changed under a plan, and the cells asked for (the observer asks for at most 24
// sections a call, each with the columns and the sections around it).
const MAX_PLANS = 5, RECEIPT_MS = 3000, RECEIPT_POLL_MS = 250, SETTLE_MS = 1000, OBSERVE_CELLS = 48
// No round is begun this long after the try began: the Bot stands while it plans, and a standstill of a minute lets the
// goal's choices go (goal/stall-release.js).
const TRY_MS = 30000
// The band's terrain is planned and asked for from beside the shaft only: away from it, the columns over the band leave
// the server's view and asking for them brings nothing.
const NEAR = 32
const raw = ctx => ctx.runtime.mineState?.() ?? ctx.runtime.raw()
// Why the planner refused each height of the band (mine-extension.js refusalOf), as the log says it. Live 2026-12-25
// 08:44:27 JST the second try planned with the band's terrain received and refused it (MINE_NO_SAFE_RESOURCE_PLAN) with
// nothing to tell which part of the level refused it.
const WHY = { shaft_void: '縦坑の通り道に空洞', storage: '収納室の床', construction: '掘る所かその脇に避けるブロック', no_ore: '受信した範囲に鉄がない', unknown: '未受信の地形', MINE_STORAGE_BUDGET: '収納の見積もり', MINE_STORAGE_CAPACITY_EXCEEDED: '収納の容量', MINE_STORAGE_ROOM_TOO_LARGE: '収納室の大きさ' }
const refusalSaid = refusal => `Y${refusal.y} は${WHY[refusal.why] ?? refusal.why}${refusal.kept ? 'が保護範囲' : ''}${refusal.at ? `（${String(refusal.at).split(',').join(', ')} の ${refusal.name ?? '?'}）` : ''}`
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

// A second look below the exhausted band is worthwhile after a long run
// past the last surveyed iron. A live approach or an untried landing wins.
function highLandingWorked (ctx, branch) {
  const layer = branch.plan.layers.find(l => l.id === branch.ironBand?.layer)
  if (!layer || layer.y <= IRON_BAND.high || layer.y > IRON_LANDING_HIGH || !ctx.memory?.nether?.roundTrip ||
      branch.request?.requester !== 'nether' || !branch.lobbyReady?.[layer.id] || !branch.shaft?.landings?.[layer.id]) return false
  const progress = branch.progress?.[layer.id]
  if (!(progress?.confirmedSteps >= 12)) return false
  const route = layer.oreRoute, last = route?.followUps?.at(-1) ?? route
  if (!last?.ends) return true
  const steps = require('./mine-geometry').mineSteps(branch.plan, { layer: layer.id })
  const end = steps.findLastIndex(s => s.offset === last.ends[s.segmentId])
  return progress.cursor > end + (last.resource === 'coal' ? 0 : 12)
}

// A main cut short by hazards can exhaust the accessible part of a level
// while the only other current choice is Y48. Survey the remaining band
// below the same shaft, preserving every completed section and landing.
function availableBand (ctx, branch) {
  const high = branch.plan.shaft?.bottomY - 6
  const previous = branch.plan.layers.filter(layer => supportsResource(layer, 'raw_iron') && inBand(layer.y))
  if (!previous.length && high >= IRON_BAND.high) return IRON_BAND
  // A shaft built for diamonds can already pass through the whole iron
  // band. Only a commissioned deep shaft can be surveyed from its rungs.
  const stronghold = ctx.memory?.stage === 'stronghold' && !ctx.memory.stronghold?.departed &&
    ctx.memory.nether?.roundTrip && branch.shaft?.landings &&
    branch.plan.layers.some(l => l.y === branch.plan.shaft.bottomY && branch.shaft.landings[l.id])
  if (!previous.length && !(stronghold && branch.plan.shaft.bottomY <= IRON_BAND.low - 6)) return null
  if (!ctx.shared?.expeditionStarterOnly ||
      !previous.every(layer => finishedLayer(branch, layer) && branch.shaft?.landings?.[layer.id] && branch.lobbyReady?.[layer.id])) return null
  // A deep diamond shaft can already run through the unworked heights.
  // Only consider a dry landing on this ladder, with six blocks between
  // rooms and a verified route to iron. Never restart the finished floors.
  if (high < IRON_BAND.low) {
    if ((!stronghold && ctx.memory?.stage !== 'nether') || branch.intent || branch.shaft?.depth !== branch.plan.shaft.bottomY) return null
    const heights = []
    const low = highLandingWorked(ctx, branch) ? IRON_LANDING_LOW : IRON_BAND.low
    for (let y = low; y <= IRON_LANDING_HIGH; y++) {
      if (y > branch.plan.shaft.bottomY && y < branch.plan.layers[0].y &&
          branch.plan.layers.every(l => Math.abs(l.y - y) >= 6)) heights.push(y)
    }
    return heights.length ? { low: heights[0], high: heights.at(-1) } : null
  }
  return { low: IRON_BAND.low, high: Math.min(high, IRON_BAND.high) }
}

function bandWanted (ctx, branch, { resource, targetHeld }) {
  if (resource !== 'raw_iron' || !branch?.plan || branch.retiring || branch.segmentTask || branch.vein || branch.pendingAction) return false
  if (require('./mine-layers').resumedIron(branch)) return false
  if (ironToCome(ctx, { resource, targetHeld }) < BAND_NEED) return false
  const layers = branch.plan.layers ?? []
  if (!layers.length || layers.length >= MAX_LAYERS || !availableBand(ctx, branch)) return false
  const current = selectedLayer(branch, resource)
  if (!current) return false
  // A shaft initially planned for diamonds can have no upper iron
  // floor at all. Finish the surveyed deep seam before moving up.
  if (current.y < IRON_LANDING_LOW) {
    if (ctx.memory.stage !== 'stronghold' || !require('./mine-commissioning').refitMetals(ctx, branch.request) ||
        require('./mine-layers').shortIronRoute(branch)) return false
    const last = current.oreRoute?.followUps?.at(-1) ?? current.oreRoute
    if (last?.ends && last.resource !== 'coal') {
      const end = require('./mine-geometry').mineSteps(branch.plan, { layer: current.id })
        .findLastIndex(s => last.ends[s.segmentId] === s.offset)
      if (!(branch.progress?.[current.id]?.cursor > end)) return false
    }
  } else if (current.y <= IRON_LANDING_HIGH && !highLandingWorked(ctx, branch)) return false
  const until = branch.ironBand?.until
  // Re-evaluate old refusals once with the current foundation and side
  // wall checks. An unsupported column still gets the usual retry limit.
  const reconsider = branch.ironBand?.code === 'MINE_NO_SAFE_RESOURCE_PLAN' &&
    branch.ironBand.gravelCheck !== 2 && branch.ironBand.why?.some(entry => entry.name === 'gravel')
  if (!reconsider && Number.isFinite(until) && (ctx.now ?? Date.now)() < until) return false
  const feet = ctx.getFeet?.(), approach = branch.plan.shaft?.approach
  if (!feet || !approach) return false
  if (Math.hypot(feet.x - approach.x, feet.z - approach.z) <= NEAR) return true
  // A single route can take the Bot past the shaft without a decision
  // near it. From a far branch, look only at terrain already received.
  const band = availableBand(ctx, branch)
  if (band.low <= branch.plan.shaft.bottomY || branch.request?.requester !== 'nether' ||
      Math.abs(feet.y - current.y) > 1 || !ctx.getBlock || !ctx.shared) return false
  const last = ctx.shared.ironLandingLook
  if (last?.plan === branch.plan.id && last.scope === scope(ctx) &&
      (branch.progress?.[current.id]?.confirmedSteps ?? 0) < last.steps + 12) return false
  const { rungInstalled } = require('./mine-shaft')
  for (let y = band.low; y <= band.high; y++) {
    if (rungInstalled(ctx, branch.plan.shaft, y) && rungInstalled(ctx, branch.plan.shaft, y + 1)) return true
  }
  return false
}

// The cells to ask for: the plan's own unreceived cells first, then the centres of the survey's unreceived sections;
// each nearest the shaft, then nearest the band's middle.
function bandCells (planned, approach) {
  const exact = [], sections = [], seen = new Set(), middle = (IRON_BAND.low + IRON_BAND.high) / 2
  for (const entry of planned?.needsObservation ?? []) {
    const own = typeof entry === 'string'
    const [x, y, z] = own ? entry.split(',').map(Number) : [entry?.x * 16 + 8, entry?.y * 16 + 8, entry?.z * 16 + 8]
    if (![x, y, z].every(Number.isSafeInteger) || seen.has(`${x},${y},${z}`)) continue
    seen.add(`${x},${y},${z}`); (own ? exact : sections).push({ x, y, z })
  }
  const ring = p => approach ? Math.floor(Math.hypot(p.x - approach.x, p.z - approach.z) / 16) : 0
  const order = (a, b) => ring(a) - ring(b) || Math.abs(a.y - middle) - Math.abs(b.y - middle)
  return [...exact.sort(order), ...sections.sort(order)].slice(0, OBSERVE_CELLS)
}

// The plan of the band level, with the band's unreceived terrain asked for between plans while each round brings some
// of it. tries: the plans made; asked: the rounds of asking. gone: the mine, the life or the plan changed under it.
async function planBand (ctx, branch, request, before, band, receivedOnly) {
  const previous = branch.plan, mine = ctx.memory.early.mine, need = ironToCome(ctx, request)
  const world = ctx.runtime.host?.()?.world ?? { getBlock: ctx.getBlock }
  const sleep = ctx.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms)))
  const gone = () => !live(ctx, before) || mine.branch !== branch || branch.plan !== previous
  const clock = ctx.now ?? Date.now, started = clock()
  let tries = 0, asked = 0
  for (;;) {
    tries++
    const planned = await planMineExtension({ world, getState: () => raw(ctx), plan: previous, origin: ctx.getFeet(), resource: request.resource, targetCount: need, band,
      between: band.low > previous.shaft.bottomY,
      ownedFills: [...(branch.supportFills ?? []), ...(branch.temporarySeals ?? [])], isProtected: protectedByWorkings(mine.sites ?? [], previous.scope) }, { signal: ctx.signal })
    if (gone()) return { gone: true }
    if (receivedOnly || planned.status !== 'observing' || tries >= MAX_PLANS || clock() - started >= TRY_MS) return { planned, tries, asked }
    const cells = bandCells(planned, previous.shaft?.approach)
    const missing = () => cells.reduce((n, p) => n + (at(ctx, p)?.known === true ? 0 : 1), 0)
    const had = missing()
    if (!had) {
      // The terrain changed under the plan (MINE_TERRAIN_CHANGED: a block it read), or what it lacked has come since it
      // was read: planned again once the arrivals settle.
      await sleep(SETTLE_MS)
      if (gone()) return { gone: true }
      continue
    }
    if (typeof ctx.minePorts?.observe !== 'function') return { planned, tries, asked }
    asked++
    try { await ctx.minePorts.observe({ cells, reason: planned.code }) } catch {}
    for (let waited = 0; missing() > 0 && waited < RECEIPT_MS; waited += RECEIPT_POLL_MS) {
      if (gone()) return { gone: true }
      await sleep(RECEIPT_POLL_MS)
    }
    if (gone()) return { gone: true }
    // A round that brought nothing (columns the server has not announced, a request refused) is not asked again.
    if (missing() === had) return { planned, tries, asked }
  }
}

// null to go on with the request as it was (the level added or not); a result only when the record could not be saved.
async function addIronBand (ctx, branch, request) {
  if (!bandWanted(ctx, branch, request)) return null
  const before = scope(ctx), previous = branch.plan, now = (ctx.now ?? Date.now)()
  const current = selectedLayer(branch, request.resource)
  const band = availableBand(ctx, branch)
  const feet = ctx.getFeet(), door = previous.shaft.approach
  const remote = Math.hypot(feet.x - door.x, feet.z - door.z) > NEAR
  const { planned, tries, asked, gone } = await planBand(ctx, branch, request, before, band, remote)
  if (!live(ctx, before)) return stopped()
  if (gone) return null
  if (remote && planned.status !== 'planned') {
    // Do not postpone a full survey once the Bot returns to the ladder.
    ctx.shared.ironLandingLook = { plan: previous.id, scope: before, steps: branch.progress?.[current.id]?.confirmedSteps ?? 0 }
    const detail = planned.diagnostics?.refusals?.slice(0, 4).map(refusalSaid).join('、')
    ctx.log?.(`採掘場: 既設のはしごの周囲に鉄までの通路を確認できません（${planned.code ?? planned.status}${detail ? '・' + detail : ''}）。今の支線を続けます。`)
    return null
  }
  const tally = [tries > 1 ? `計画 ${tries} 回` : '', asked ? `地形の問い合わせ ${asked} 回` : ''].filter(Boolean).map(part => `、${part}`).join('')
  let progress = null, code = planned.code ?? planned.status ?? 'MINE_PLAN_FAILED'
  if (planned.status === 'planned') {
    try { progress = state.extendMineProgress(branch.progress, { previous, plan: planned.plan }) } catch { code = 'MINE_EXTENSION_STATE_INVALID' }
  }
  if (!progress) {
    const retry = planned.status === 'observing' ? OBSERVE_RETRY_MS : RETRY_MS
    const why = (planned.diagnostics?.refusals ?? []).slice(0, 4)
    const keep = previous.layers.some(l => l.id === branch.ironBand?.layer && !finishedLayer(branch, l))
    branch.ironBand = { ...(keep && { layer: branch.ironBand.layer, y: branch.ironBand.y }), at: now, until: now + retry, code, ...(tries > 1 ? { tries } : {}), ...(asked ? { asked } : {}), ...(why.length ? { why } : {}) }
    if (why.some(entry => entry.name === 'gravel')) branch.ironBand.gravelCheck = 2
    if (!await save(ctx, branch, before)) return blocked('MINE_CHECKPOINT', '鉄の多い高さの採掘層を見送った記録を保存します。', 'owner_released')
    const reasons = why.length ? `理由: ${why.map(refusalSaid).join('、')}。` : ''
    ctx.log?.(`採掘場: 鉄の多い高さ（Y${band.low}〜${band.high}）に採掘層を計画できませんでした（${branch.ironBand.code}${tally}）。${reasons}Y${current.y} の層で続け、${retry / 60000} 分後に見直します`)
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
  const way = added.y > previous.shaft.bottomY ? '既設のはしごから' : '同じ縦坑を延ばして'
  ctx.log?.(`採掘場: Y${current.y} の層は鉄が少ないため、${way}鉄の多い Y${added.y} に採掘層 ${added.id} を足しました（raw_iron ${count(ctx, request.resource)}/${request.targetHeld}${tally}）`)
  return null
}

module.exports = { addIronBand, bandWanted, bandCells, BAND_NEED, RETRY_MS, OBSERVE_RETRY_MS, MAX_PLANS }
