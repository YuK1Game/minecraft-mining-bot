'use strict'

const model = require('./waterguard-blueprint')
const starter = require('./waterguard-starter-blueprint')
const schedule = require('./waterguard-schedule')
const { removalStep, removalReceived } = require('./waterguard-remove')
const { supplyView, planWaterguardSupply } = require('./waterguard-supply')
const { itemMatches } = require('./waterguard-state')
const { rememberMaterial } = require('./waterguard-carry')
const key = p => `${p.x},${p.y},${p.z}`
const bare = name => String(name).replace(/^minecraft:/, '')
const working = (reason, code) => ({ phase: 'working', done: false, reason, code })
const waiting = (reason, code) => ({ phase: 'waiting', done: false, reason, code })
const ironRequest = name => /^(?:raw_iron|iron_ore|deepslate_iron_ore|iron_ingot|iron_door|bucket|water_bucket)$/.test(bare(name))

function initialize (state, oldUsable) {
  let changed = false
  if (!state.starter && (state.origin?.constructionStage === 'starter' || !oldUsable && !state.adopted && !state.operational && !state.done)) {
    state.starter = { version: 1, hash: starter.HASH, ready: false, owned: [], upgrade: { started: false, completed: false },
      ...(model.LEGACY_HASHES.includes(state.hash) ? { legacyHash: state.hash } : {}) }
    changed = true
  }
  if (!state.starter) return { changed }
  if (state.starter.version !== 1 || state.starter.hash !== starter.HASH) return { error: waiting('保存した仮拠点の設計を確認します。設備と収納を保持しています。', 'WATERGUARD_STARTER_CHANGED') }
  if (state.origin && !state.starter.upgrade?.completed && !state.starter.upgrade?.promoting && state.origin.constructionStage !== 'starter') {
    state.origin = { ...state.origin, constructionStage: 'starter' }; changed = true
  }
  // Old checkpoints may already ask for the final bucket/door. Retain the
  // intention, but do not let it take the player underground before home.
  if (!state.starter.ready && state.materialRequest && ironRequest(state.materialRequest.name)) {
    state.starter.deferredRequest = { ...state.materialRequest }
    delete state.materialRequest; changed = true
  }
  return { changed }
}

function stages (state, getBlock) {
  const full = model.plan(state.origin), progress = state.starter
  if (!progress || progress.upgrade?.completed) return { prepared: full, full, dry: null, starter: false, upgrading: false, expanding: false }
  const dry = starter.plan(state.origin), upgrading = progress.upgrade?.started === true
  const damaged = !upgrading && dry.steps.some(step => !model.standing(step, getBlock))
  const initial = !progress.ready, repair = progress.ready && damaged
  const prepared = initial || repair ? dry : full
  const retained = require('./waterguard-starter-retained').retainedTemporary(progress, dry, full, getBlock)
  const removalRank = s => s.expectedCells[0].shape === 'door' ? 0 : s.component === 'roof.defensive' ? 1 : s.component === 'starter.wall' ? 2 : s.expectedCells[0].shape === 'wall_torch' ? 3 : 4
  const removals = dry.temporarySteps.filter(step => !retained.has(step.id)).map(removalStep).sort((a, b) => removalRank(a) - removalRank(b) || b.position.y - a.position.y)
  const journalPlan = { ...prepared, byId: new Map([...prepared.byId, ...removals.map(step => [step.id, step])]) }
  return { prepared, full, dry, journalPlan, removals, progress, initial, repair, starter: true, upgrading, expanding: progress.ready && !upgrading && !repair }
}

function repairRequest (state, getBlock) {
  if (!state.origin || !state.starter?.ready || state.starter.upgrade.started) return
  const damaged = starter.plan(state.origin).steps.some(step => !model.standing(step, getBlock))
  if (damaged && state.materialRequest && (state.materialRequest.upgrade || ironRequest(state.materialRequest.name))) {
    state.starter.repairDeferredRequest = state.materialRequest
    delete state.materialRequest
  } else if (!damaged && !state.materialRequest && state.starter.repairDeferredRequest) {
    state.materialRequest = state.starter.repairDeferredRequest
    delete state.starter.repairDeferredRequest
  }
}

function rememberOwned (state, dry, id, getBlock, proof = state.lastReceipt) {
  if (!dry || !id || proof?.stepId !== id || proof.placed !== true) return false
  const step = dry.temporarySteps.find(step => step.id === id)
  if (!step || !model.standing(step, getBlock)) return false
  const owned = state.starter.owned ??= []
  if (!owned.includes(id)) owned.push(id)
  return true
}

// A starter door with no receipt, enclosed by the Bot's own work.
//
// The receipt of a placement is taken once, when it arrives, and only if the part stands as drawn at that moment. The
// starter's door got none (why is not in the log; the Bot walks through it, and it stood open), so of 114 temporary
// parts 113 were owned and the door never:
// the expansion waited on 「仮拠点の一時部材の施工記録を確認します」 without end, its whole floor laid (live 2026-11-30
// 13:06 JST). Ownership keeps the Bot from taking down what it did not build; a part of the drawn kind in the drawn
// cells, every temporary part beside it placed by the Bot with a receipt (two at least), in a starter the Bot itself
// registered, is its own. A door counts open or closed. Only the door: walls and slabs of the drawn kind can be someone
// else's, and every other part keeps the exact receipt.
function adoptEnclosed (state, dry, getBlock) {
  if (!dry || state.starter?.ready !== true) return []
  const owned = state.starter.owned ??= [], byCell = new Map(), adopted = []
  for (const step of dry.temporarySteps) for (const cell of step.cells) byCell.set(key(cell), step)
  const drawn = step => step.cells.every(cell => { const b = getBlock(cell.x, cell.y, cell.z); return b?.known === true && /_door$/.test(b.name ?? '') })
  for (const step of dry.temporarySteps) {
    if (owned.includes(step.id) || step.expectedCells[0].shape !== 'door' || !drawn(step)) continue
    const beside = new Set()
    for (const cell of step.cells) for (const [x, y, z] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) {
      const other = byCell.get(key({ x: cell.x + x, y: cell.y + y, z: cell.z + z }))
      if (other && other !== step) beside.add(other)
    }
    if (beside.size >= 2 && [...beside].every(other => owned.includes(other.id) && model.standing(other, getBlock))) adopted.push(step.id)
  }
  owned.push(...adopted)
  return adopted
}

function rememberReceipt (state, phase, id, getBlock) {
  if (id?.startsWith('remove:')) {
    const step = phase.removals?.find(step => step.id === id)
    if (!step || !phase.upgrading || !removalReceived(step, getBlock)) return false
    const removed = state.starter.upgrade.removed ??= []
    if (!removed.includes(step.sourceId)) removed.push(step.sourceId)
    return true
  }
  return rememberOwned(state, phase.dry, id, getBlock)
}

function closureBundle (phase, getBlock) {
  const removed = new Set(phase.removals.flatMap(s => s.cells).map(key)), groups = new Map()
  for (const step of schedule.coreSteps(phase.full)) {
    if (model.standing(step, getBlock) && !step.cells.some(p => removed.has(key(p)))) continue
    if (step.kind === 'toggle') continue
    const name = step.kind === 'waterlog' ? 'water_bucket' : step.item
    const previous = groups.get(name) ?? { step, count: 0 }
    previous.count = step.kind === 'waterlog' ? 1 : previous.count + 1
    groups.set(name, previous)
  }
  return [...groups.values()]
}

function retainBundle (state, bundle, view) {
  const keep = {}
  if (view) for (const { step, count } of bundle) {
    let needed = count
    const rows = view.available.filter(row => step.kind === 'waterlog' ? /^minecraft:(?:water_)?bucket$/.test(row.name) : itemMatches(step.item, row.name)).sort((a, b) => b.count - a.count)
    for (const row of rows) {
      const used = Math.min(needed, row.count)
      if (!used) continue
      const held = view.inventory.items.filter(item => item.name === row.name).reduce((sum, item) => sum + item.count, 0)
      keep[bare(row.name)] = held - row.count + used
      needed -= used
      if (!needed) break
    }
  }
  state.starter.upgrade.keep = keep
}

// A received source at the last place of water the map sent the search to (waterguard-water-search.js), for a trip
// that ended above the water, out of the survey's sight of it (9 blocks under the feet).
function mappedSource (ctx, state) {
  const upgrade = state.starter.upgrade, at = upgrade.waterSearch?.mapTried?.at(-1)
  if (!at) return null
  const { renewableWaterSource } = require('./waterguard-place')
  const excluded = upgrade.unreachedWater?.scope === require('./waterguard-journal').liveScope(ctx) ? upgrade.unreachedWater.cells : []
  return require('./waterguard-water-map').sourceNear(ctx.getBlock, at, cell => !excluded.includes(key(cell)) && renewableWaterSource(ctx.getBlock, cell))
}

function sourceCandidates (ctx, state) {
  const upgrade = state.starter.upgrade, remembered = upgrade.waterSource
  const { waterSources, renewableWaterSource } = require('./waterguard-place')
  const excluded = upgrade.unreachedWater?.scope === require('./waterguard-journal').liveScope(ctx) ? upgrade.unreachedWater.cells : []
  // The remembered source stands while its cell is not received (too far to see): unknown is not gone.
  return waterSources(ctx.getBlock, ctx.getFeet(), state.origin, remembered ? [remembered] : [])
    .filter(at => !excluded?.includes(key(at)) && (ctx.getBlock(at.x, at.y, at.z)?.known !== true || renewableWaterSource(ctx.getBlock, at)))
}

function rejectWaterSource (ctx, state, step, out) {
  if (!['refill', 'source-check'].includes(step.kind) || out?.code !== 'WATERGUARD_USE_UNREACHED' || out.retrySafe !== true || out.ambiguous || state.pending) return false
  const upgrade = state.starter.upgrade, scope = require('./waterguard-journal').liveScope(ctx)
  if (!upgrade.waterSource || key(step.position) !== key(upgrade.waterSource) || upgrade.started) return false
  if (upgrade.unreachedWater?.scope !== scope) upgrade.unreachedWater = { scope, cells: [] }
  if (!upgrade.unreachedWater.cells.includes(key(step.position))) upgrade.unreachedWater.cells.push(key(step.position))
  delete upgrade.waterSource
  delete upgrade.waterProof
  return true
}

// Before the first partition disappears, every remaining closure product
// is physically carried. Crafting stays bounded; completed products are
// reserved across normal mining returns while the starter remains closed.
async function prepareUpgrade (ctx, state, phase, { material, force, stockPositions }) {
  if (!phase.expanding || !phase.full.floor.every(step => model.standing(step, ctx.getBlock))) return null
  if (phase.removals.some(step => !state.starter.owned?.includes(step.sourceId))) {
    const adopted = adoptEnclosed(state, phase.dry, ctx.getBlock)
    if (adopted.length) ctx.log?.(`水守の倉庫: 受領記録のない仮部材 ${adopted.join(', ')} は、隣がすべて自分の施工なので自分の部材として扱います。`)
  }
  if (phase.removals.some(step => !state.starter.owned?.includes(step.sourceId))) return waiting('仮拠点の一時部材の施工記録を確認します。記録のない部材を撤去しません。', 'WATERGUARD_REMOVAL_NOT_OWNED')
  const bundle = closureBundle(phase, ctx.getBlock)
  retainBundle(state, bundle, supplyView(ctx))
  const toolBudget = require('./waterguard-upgrade-tools').removalToolBudget(ctx, phase)
  if (!toolBudget.ready) {
    if (!toolBudget.known) return waiting('仮部材を最後まで回収する道具の受信耐久を確認しています。', 'WATERGUARD_UPGRADE_TOOL_UNKNOWN')
    if (!force) { state.visit.exhausted = true; return { yield: true } }
    state.materialRequest = { name: 'stone_pickaxe', target: toolBudget.target, active: true, upgrade: true }
    return working('仮拠点を閉じたまま、一時部材を回収する石のツルハシを準備しています。', 'WATERGUARD_UPGRADE_TOOL')
  }
  // The water comes before the stone. With every closing material in the bag the Bot went out for water 64 m off and
  // was killed on the way, twice, each time with the whole bundle (cobblestone 308, stairs 177, slabs 265, the iron
  // doors: live 2026-11-30 16:01 and 2026-12-01 06:11 JST). The bucket is made first and the water is settled with
  // little else carried: the source found, and the base's own pool made beside the plot, so that every later refill
  // is at home. Only then are the other materials gathered.
  const materials = async rows => {
    for (const { step, count } of rows) {
      const out = await material(ctx, step, { allowGather: force, minimum: count, amount: require('./bundle-slack').bundleAmount(step, count), enclosureBundle: true, stockPositions })
      if (ctx.cancelled()) return waiting('拡張準備を中断しました。', 'WATERGUARD_INTERRUPTED')
      if (out.progressed) {
        rememberMaterial(ctx, state, step, out)
        retainBundle(state, bundle, supplyView(ctx))
        return working('加工・受取後の持ち物で、外壁を閉じ切る材料をもう一度確認しています。', 'WATERGUARD_UPGRADE_MATERIAL')
      }
      if (out.ready) continue
      rememberMaterial(ctx, state, step, out)
      retainBundle(state, bundle, supplyView(ctx))
      if (!force && !out.progressed) { state.visit.exhausted = true; state.nextMaterial = step.nativeItem; return { yield: true } }
      if (out.request) state.materialRequest = { ...out.request, active: true, upgrade: true }
      return working(out.reason ?? '閉じた仮拠点で、拡張後の外壁を閉じ切る材料を揃えています。', 'WATERGUARD_UPGRADE_MATERIAL')
    }
    return null
  }
  const waterSite = () => {
    const { renewableWaterSource } = require('./waterguard-place')
    const poolMod = require('./waterguard-water-pool')
    const remembered = state.starter.upgrade.waterSource
    const sources = sourceCandidates(ctx, state)
    if (sources.length) state.starter.upgrade.waterSource = { ...(remembered && (ctx.getBlock(remembered.x, remembered.y, remembered.z)?.known !== true || renewableWaterSource(ctx.getBlock, remembered)) ? remembered : sources[0]) }
    // With water only far off (or already carrying enough full buckets), make the base's own infinite pool beside the
    // plot before searching/walking to distant water: 626 wall cells are each a bucket (user 2026-11-29 / 2026-12-03).
    const inv = ctx.getInventory?.() ?? ctx.runtime?.inventory?.()
    const heldWater = (inv?.items ?? []).filter(row => row.name === 'minecraft:water_bucket' && row.count > 0).reduce((sum, row) => sum + row.count, 0)
    const poolNeed = poolMod.poolWaterNeeded(ctx.getBlock, state.starter.upgrade.pool)
    if (bundle.some(row => row.step.kind === 'waterlog') && (state.starter.upgrade.waterSource || heldWater >= poolNeed) && poolMod.poolWanted(ctx, state)) {
      const step = poolMod.poolStep(ctx, state)
      if (step) return { done: false, probeStep: step }
    }
    if (!sources.length && bundle.some(row => row.step.kind === 'waterlog')) {
      if (force) state.starter.upgrade.surveying = true
      return force ? working('仮拠点を閉じたまま、拡張で再利用する水源を探しています。', 'WATERGUARD_UPGRADE_WATER') : { yield: true }
    }
    return null
  }
  const wet = bundle.filter(row => row.step.kind === 'waterlog'), dry = bundle.filter(row => row.step.kind !== 'waterlog')
  for (const stage of [() => materials(wet), () => wet.length ? waterSite() : null, () => materials(dry)]) {
    const held = await stage()
    if (held) return held
  }
  // A later recipe may consume an earlier group's product (slabs consume
  // cobblestone). Start only from one final read-only inventory assessment.
  if (bundle.some(({ step, count }) => !planWaterguardSupply(ctx, step, { minimum: count, amount: count, enclosureBundle: true }).ready)) return working('拡張材料の最終所持数を再確認しています。', 'WATERGUARD_UPGRADE_MATERIAL')
  retainBundle(state, bundle, supplyView(ctx))
  if (bundle.some(row => row.step.kind === 'waterlog')) {
    const water = require('./waterguard-water-ready').planWaterCheck(ctx, state, phase)
    if (!water.done) return water
  }
  state.starter.upgrade.started = true
  return working('外壁を閉じ切る建材と水源を確認しました。同じ場所で防御拠点へ拡張します。', 'WATERGUARD_UPGRADE_STARTED')
}

async function surveyWater (ctx, state) {
  const upgrade = state.starter?.upgrade
  if (!upgrade?.surveying || upgrade.started) return null
  // A source struck off in another session before any trip to it was made is the source again (it was only too far to
  // be received from the base): the search does not start over from the base's rings.
  const struck = upgrade.unreachedWater
  if (!upgrade.waterSource && struck?.cells?.length && struck.scope !== require('./waterguard-journal').liveScope(ctx)) {
    const [x, y, z] = String(struck.cells[0]).split(',').map(Number)
    delete upgrade.unreachedWater
    if ([x, y, z].every(Number.isSafeInteger)) {
      upgrade.waterSource = { x, y, z }; delete upgrade.surveying
      return working('前に記録した水場を、補水の場所としてもう一度使います。', 'WATERGUARD_UPGRADE_WATER_FOUND')
    }
  }
  const found = sourceCandidates(ctx, state)[0] ?? mappedSource(ctx, state)
  if (found) {
    upgrade.waterSource = { ...found }; delete upgrade.surveying
    state.wasAway = true
    return working('繰り返し補水できる受信済みの水源を記録しました。仮拠点へ戻って拡張します。', 'WATERGUARD_UPGRADE_WATER_FOUND')
  }
  const { waterguardRoom, crossWaterguard } = require('./waterguard-access')
  if (waterguardRoom(state.origin, ctx.getFeet()) && !await crossWaterguard({ ...require('./waterguard-home').access(ctx, state.origin), direction: 'leave' })) return waiting('水源探索へ出る前に仮拠点の木製扉を確認しています。', 'WATERGUARD_STARTER_EXIT')
  // To the water on the recorded map, then out from the base in rings (waterguard-water-search.js); where no trip can be made,
  // the gathering's short search as before.
  if (!await require('./waterguard-water-search').searchWater(ctx, state, { found: () => sourceCandidates(ctx, state).length > 0 || !!mappedSource(ctx, state) }) && !ctx.cancelled()) await require('../dragon-supply-gather').explore(ctx, 'water')
  return working('仮拠点を閉じたまま、受信済みの地形に沿って補水する場所を探しています。', 'WATERGUARD_UPGRADE_WATER')
}

function nextRemoval (phase, getBlock) {
  // A final wall may intentionally occupy a removed partition's cell.
  // Once its air receipt was journalled, never revisit that demolition.
  const closed = coreClosed(phase, getBlock)
  return phase.removals.find(step => !phase.progress.upgrade.removed?.includes(step.sourceId) && (step.component !== 'starter.scaffold' || closed)) ?? null
}

const coreClosed = (phase, getBlock) => schedule.coreSteps(phase.full).every(step => model.standing(step, getBlock))

async function promote (ctx, state, phase) {
  if (!phase.upgrading || nextRemoval(phase, ctx.getBlock) || !coreClosed(phase, ctx.getBlock)) return null
  const prior = state.origin, finalOrigin = { ...prior }
  delete finalOrigin.constructionStage
  state.origin = finalOrigin
  state.starter.upgrade.promoting = true
  // Adoption itself writes a checkpoint. Persist the already verified final
  // route first so a restart between its home write and our completed flag
  // cannot put the wooden-door marker back inside the closed stone shell.
  if (ctx.cancelled() || await ctx.saveMine() !== true || ctx.cancelled()) {
    state.origin = prior; delete state.starter.upgrade.promoting
    return waiting('閉じた防御拠点の入口段階を保存しています。', 'WATERGUARD_CHECKPOINT')
  }
  let adopted = false
  try { adopted = await require('./waterguard-home').adoptWaterguard(ctx, state) } finally { if (!adopted) { state.origin = prior; delete state.starter.upgrade.promoting } }
  if (!adopted) return waiting('防御拠点の閉じた入口・ベッド・帰還地点を確認しています。', 'WATERGUARD_ADOPT')
  state.starter.upgrade.completed = true
  delete state.starter.upgrade.promoting
  delete state.starter.upgrade.keep
  if (state.visit) state.visit.exhausted = true
  return working('仮拠点と同じ設備・収納を残し、防御拠点の外壁と入口を閉じました。', 'WATERGUARD_UPGRADED')
}

module.exports = { initialize, stages, repairRequest, rememberOwned, rememberReceipt, adoptEnclosed, closureBundle, prepareUpgrade, surveyWater, rejectWaterSource, nextRemoval, coreClosed, promote }
