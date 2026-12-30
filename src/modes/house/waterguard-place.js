'use strict'

const finalOf = origin => { const out = { ...origin }; delete out.constructionStage; return out }

const model = require('./waterguard-blueprint')
const { itemMatches } = require('./waterguard-state')
const { visibleWaterguardFace } = require('../../actions/waterguard-geometry')
const { interactionSightError } = require('../../actions/interaction-sight')
const { clearableSitePlant: sitePlant } = require('../../quarry/storage/storage-site-terrain')
// A tree on the plot is cut like a plant (waterguard-site.js treePart).
// Any plant the site counts as open (leaf litter, short grass, flowers) is cleared like a site plant: leaf litter stood in two
// fill cells as 「WATERGUARD_TARGET_OCCUPIED」 to the end (live 2026-11-30 00:45-00:53 JST, 5 cells left).
const clearableSitePlant = block => sitePlant(block) || require('./waterguard-site').treePart(block) || block?.known === true && !/^minecraft:(?:air|cave_air|void_air)$/.test(block.name ?? '') && require('./waterguard-site').open(block)
const { placementClicks, placementPlan, canPlaceFrom, nearbyStands, standable, plainAir, eyeAt, read } = require('./waterguard-placement-plan')
const { upperSlab } = require('../low-block')
const { createWaterguardApproach } = require('./waterguard-approach')
const key = at => `${at.x},${at.y},${at.z}`
const plainWater = block => block?.known === true && Array.isArray(block.extra) && !block.extra.length && /^minecraft:(?:flowing_)?water$/.test(block.name ?? '')
const source = block => plainWater(block) && block.properties?.liquid_depth === 0
const knownInventory = inventory => inventory?.known === true && inventory.uncertain !== true && Array.isArray(inventory.items)
const count = (inventory, name) => (inventory?.items ?? []).filter(item => item.name === name && item.count > 0).reduce((sum, item) => sum + item.count, 0)
const STATION = /^minecraft:crafting_table$/
const SCAFFOLD = /^minecraft:(?:dirt|coarse_dirt)$/ // the dirt the dig-and-stack way puts down first (player-scaffold-ports.js FILL); never a block of the blueprint, as its cobblestone may be
const yieldTurn = () => new Promise(resolve => setImmediate(resolve))
const normalize = step => step.kind !== 'ground' ? step : { ...step, kind: 'place', intoFlow: true, dependencies: [], expectedCells: [{ id: step.id, position: step.position, item: 'cobblestone', nativeItem: 'minecraft:cobblestone', shape: 'full_block', state: {} }] }

// How a cell of the plot is mined: leaves and vines as a tree's way, logs as wood, and every other block as levelling
// (actions/mining.js site_levelling: sand, gravel, mud, snow and the rest that the ordinary rule refused; user 2026-11-29
// 23:16 JST: 「整地するにはすべてのブロックが掘れないとまずい」).
function mineTarget (position, named, extra = null) {
  if (/_leaves$|^minecraft:(?:vine|leaf_litter)$/.test(named)) return { ...position, accessPreparation: 'tree_access', expectedName: named }
  if (/_(?:log|stem)$/.test(named) || !named) return position
  return { ...position, accessPreparation: 'site_levelling', expectedName: named, ...(STATION.test(named) ? { clearOwn: true } : {}), ...(extra?.waterguardOpener === true ? { waterguardOpener: true } : {}) }
}

function placementItem (step, inventory) {
  const accepts = name => step.item === 'bed' ? /^minecraft:(?:bed|[a-z_]+_bed)$/.test(name) : itemMatches(step.item, name)
  return (inventory?.items ?? []).filter(item => item.count > 0 && accepts(item.name)).sort((a, b) => Number(b.slot < 9) - Number(a.slot < 9) || b.count - a.count)[0]?.name ?? null
}

function useVisible (action, at, feet, getBlock) {
  if (!feet) return false
  const block = read(getBlock, at), eye = eyeAt(feet)
  if (action === 'refill') {
    if (!source(block) || !plainAir(read(getBlock, { ...at, y: at.y + 1 }))) return false
    const point = { x: at.x + 0.5, y: at.y + 0.875, z: at.z + 0.5 }
    return eye.y > point.y && !interactionSightError(p => read(getBlock, p), eye, point, at)
  }
  if (action === 'pour') {
    // The top face of the pit's floor, seen from above (actions/waterguard-use.js `pour`).
    const flowing = block?.known === true && /^minecraft:(?:flowing_)?water$/.test(block.name ?? '') && !source(block) && !block.extra?.length
    if (!plainAir(block) && !flowing) return false
    const point = { x: at.x + 0.5, y: at.y, z: at.z + 0.5 }
    return eye.y > point.y + 0.5 && !interactionSightError(p => read(getBlock, p), eye, point, { ...at, y: at.y - 1 })
  }
  return !!visibleWaterguardFace({ eye, target: at, block, getBlock, throughWater: action === 'waterlog' })
}

function renewableWaterSource (getBlock, at) {
  if (!source(read(getBlock, at)) || !plainAir(read(getBlock, { ...at, y: at.y + 1 }))) return false
  const below = read(getBlock, { ...at, y: at.y - 1 })
  // A source refills on a solid block or on another source (the game's rule). Without the second, the surface of the
  // sea and of a river 15 deep, the only water near the hill base, was never a source (live 2026-12-25 JST).
  const floor = below?.known === true && below.boundingBox === 'block' && Array.isArray(below.extra) && !below.extra.length && !/water|lava|slab|stairs|wall|fence/.test(below.name ?? '')
  if (!floor && !source(below)) return false
  return [[1, 0], [-1, 0], [0, 1], [0, -1]].filter(([dx, dz]) => source(read(getBlock, { x: at.x + dx, y: at.y, z: at.z + dz }))).length >= 2
}

const WATER_TRIP_M = 36
const REFILL_SETTLE_MS = 300
const REFILL_REGEN_MS = 4000
const REFILL_POLL_MS = 100
function waterSources (getBlock, feet, origin, supplied = []) {
  const seen = new Map()
  const add = at => { if (at && ['x', 'y', 'z'].every(k => Number.isSafeInteger(at[k])) && source(read(getBlock, at)) && plainAir(read(getBlock, { ...at, y: at.y + 1 }))) seen.set(key(at), { ...at }) }
  // A remembered source the Bot is too far from to have received is still the source: it is gone only when its cell is
  // received as something else. From the base, 64 m from its water, the remembered pool was "not there", the refill
  // answered WATERGUARD_USE_UNREACHED without a step taken, and the source was struck off (live 2026-12-01 05:48 JST).
  for (const at of supplied) {
    if (at && ['x', 'y', 'z'].every(k => Number.isSafeInteger(at[k])) && read(getBlock, at)?.known !== true) seen.set(key(at), { ...at })
    else add(at)
  }
  const centres = [feet, { x: origin.x + 8, y: origin.y, z: origin.z + 8 }]
  for (const centre of centres) {
    if (!centre) continue
    const cx = Math.floor(centre.x), cy = Math.floor(centre.y), cz = Math.floor(centre.z)
    // A dry plot (waterguard-runtime.js chooseSite) fills its buckets from farther water: 32 m and 9 blocks down, 8 up.
    for (let dx = -32; dx <= 32; dx++) for (let dz = -32; dz <= 32; dz++) for (let dy = -9; dy <= 8; dy++) add({ x: cx + dx, y: cy + dy, z: cz + dz })
  }
  // This ranks observed replenishment candidates, not a promise that the
  // source has regenerated. useAt reads the primary source again each time.
  return [...seen.values()].map(at => ({ at, pool: read(getBlock, at)?.known !== true || renewableWaterSource(getBlock, at), cost: Math.hypot(at.x - feet.x, at.y - feet.y, at.z - feet.z) }))
    .sort((a, b) => Number(b.pool) - Number(a.pool) || a.cost - b.cost).slice(0, 24).map(row => row.at)
}

// One blueprint operation, including real approach and (when needed) one
// bucket refill. Intent is saved immediately before each consuming use.
// A sent/unanswered operation is returned to the durable journal, never
// retried from another stand or reclassified as successful by a preview.
async function executeWaterguardStep (ctx, given, options = {}) {
  if (given.kind === 'remove') return require('./waterguard-remove').removeOwnedWaterguardStep(ctx, given, options)
  const step = normalize(given), origin = options.origin ?? step.origin ?? ctx.shared?.waterguard?.origin
  const { getBlock, getFeet, getInventory, house } = ctx, cancelled = ctx.cancelled ?? (() => false)
  const answer = (status, code, extra = {}) => ({ status, code, stepId: step.id, serverConfirmed: false, retrySafe: true, ...extra })
  if (!origin || !getBlock || !getFeet || !getInventory || !house || !ctx.hands?.walk || !Array.isArray(step.expectedCells)) return answer('blocked', 'WATERGUARD_PORTS_REQUIRED')
  const completed = () => ['refill', 'source-check'].includes(step.kind) ? false : step.kind === 'cut' ? plainAir(read(getBlock, step.position)) : step.kind === 'pool' ? require('./waterguard-water-pool').made(getBlock, step.pool) : model.standing(step, getBlock)
  const ready = () => step.dependencies?.length ? model.ready(step, getBlock, { origin, ...(options.prepared ? { prepared: options.prepared } : {}) }) : step.kind !== 'waterlog' || model.ready(step, getBlock, { origin, ...(options.prepared ? { prepared: options.prepared } : {}) })
  if (cancelled()) return answer('interrupted', 'WATERGUARD_CANCELLED')
  if (completed()) return answer('completed', 'WATERGUARD_ALREADY_RECEIVED', { serverConfirmed: true, alreadyDone: true })
  if (!getFeet() || !knownInventory(getInventory())) return answer('blocked', 'WATERGUARD_OBSERVATION_REQUIRED')
  if (!ready()) return answer('blocked', 'WATERGUARD_DEPENDENCY_UNCONFIRMED')
  if (typeof options.beforeAction !== 'function') return answer('blocked', 'WATERGUARD_INTENT_WRITER_REQUIRED')
  const approach = createWaterguardApproach(ctx, origin)
  const sameCell = (a, b, wet = false) => !!a && !!b && Math.floor(a.x) === Math.floor(b.x) && Math.floor(a.z) === Math.floor(b.z) && Math.abs(a.y - b.y) <= (wet ? 0.85 : 0.2)
  const roofPriority = (targetY, feet) => targetY >= origin.y + 5 ? (feet.y === origin.y + 6 ? 2 : feet.y >= origin.y + 6 ? 1 : 0) : 0
  // When approach.go or buildWalk stops near the edge of the target block (within near <= 0.45 / 0.6), a stand
  // that was visible from the block centre can fall just past the 4.5 m reach or sight edge; step to the exact
  // centre once before giving up on that stand (live 2026-12-04 06:12-06:31 JST, feet (15327.677, 79, 11501.471)).
  async function recenterStand (target, check, allowWater = false) {
    if (check() || cancelled()) return check()
    const at = getFeet()
    if (!at || !sameCell(at, target, allowWater) || Math.hypot(at.x - target.x, at.z - target.z) <= 0.05) return false
    try { await (allowWater ? ctx.hands.walk(target, { allowWater: true }) : ctx.hands.walk(target)) } catch {}
    return !cancelled() && check()
  }
  let lastWhy = null, result
  async function perform (action, position, item, send, matches, open) {
    if (cancelled()) return answer('interrupted', 'WATERGUARD_CANCELLED')
    if (!knownInventory(getInventory())) return answer('blocked', 'WATERGUARD_INVENTORY_UNCONFIRMED')
    const scope = step.kind === 'refill' ? require('./waterguard-journal').liveScope(ctx) : null
    const before = getInventory(), beforeCount = count(before, item), receivedItem = action === 'refill' ? 'minecraft:water_bucket' : 'minecraft:bucket', receivedBefore = count(before, receivedItem)
    const actionInfo = { action, stepId: step.id, position: { ...position }, item, ...(typeof open === 'boolean' ? { open } : {}) }
    if (await options.beforeAction(actionInfo) !== true) return answer('interrupted', 'WATERGUARD_INTENT_UNCONFIRMED', { notSent: true })
    if (cancelled()) return answer('interrupted', 'WATERGUARD_CANCELLED', { notSent: true })
    if (!knownInventory(getInventory()) || count(getInventory(), item) !== beforeCount) return answer('blocked', 'WATERGUARD_INVENTORY_CHANGED', { notSent: true })
    let sent, thrown
    try { sent = await send() } catch (error) { thrown = error }
    const after = getInventory(), receipt = thrown?.details?.[action === 'place' ? 'placementFailure' : 'interactionFailure'] ?? (action === 'place' ? house.placementFailure?.() : house.interactionFailure?.())
    const safe = receipt ? receipt.notSent === true && receipt.transactionQueued === false && receipt.wireSent === false || action === 'place' && receipt.serverRejected === true
      : (action === 'place' ? house.placementRetrySafe?.() : house.interactionRetrySafe?.()) === true
    const accepted = sent === true || sent?.phase === 'completed' && sent.serverConfirmed !== false
    const converted = action === 'toggle' || count(after, item) === beforeCount - 1 && (action === 'place' || count(after, receivedItem) === receivedBefore + 1)
    if (accepted && knownInventory(after) && converted && matches() && (!scope || scope === require('./waterguard-journal').liveScope(ctx))) return answer('completed', `WATERGUARD_${action.toUpperCase()}_RECEIVED`, { serverConfirmed: true, action, position, ...(scope ? { scope } : {}) })
    return answer(cancelled() ? 'interrupted' : 'blocked', safe && !accepted ? 'WATERGUARD_ACTION_NOT_SENT' : 'WATERGUARD_ACTION_UNCONFIRMED', {
      action, position, retrySafe: safe && !accepted, ambiguous: !safe || accepted, notSent: safe && !accepted,
      reason: String(thrown?.message ?? house.why?.() ?? '状態と持ち物の受信結果が一致しません').slice(0, 200), ...(receipt ? { failure: receipt } : {}) })
  }
  async function useAt (action, position, item, matches, open) {
    const visibility = action === 'source-check' ? 'refill' : action
    // Water farther off than the terrain round the Bot is received is travelled to first; the stands are looked for there.
    // A nearby received pool (e.g. 24-25 m west of the outer door) is approached directly so long-travel (arriveM 20 m)
    // does not leave the Bot on a ledge 16 m short and stack scaffold dirt on the plot (live 2026-12-03 18:45-19:05 JST).
    // Water far under a hill, and the way back up from it, are travelled to that height (waterguard-water-trip.js).
    const trip = typeof ctx.travelTo === 'function' ? require('./waterguard-water-trip').bucketTrip({ action: visibility, here: getFeet(), position, known: read(getBlock, position)?.known === true, origin }) : null
    if (trip) {
      ctx.log?.(trip.line)
      try { await ctx.travelTo({ destination: trip.destination }, { aborted: cancelled }) } catch (error) { lastWhy = String(error?.message ?? error).slice(0, 120) }
      if (cancelled()) return answer('interrupted', 'WATERGUARD_CANCELLED')
    }
    // Waterlogging a non-upper-slab block (such as a roof lower_slab) directly under the Bot's own feet turns the
    // supporting floor waterlogged at once, stranding the Bot with 「The starting footprint has no known safe support」
    // (live 2026-12-03 07:13 JST, water:lower_slab-7-4-1 at (15332, 82, 11506), 506 failed exits).
    const selfFloodsFeet = feet => action === 'waterlog' && !!feet && Math.floor(feet.x) === position.x && Math.floor(feet.z) === position.z && Math.floor(feet.y - 1e-6) === position.y && !upperSlab(read(getBlock, position))
    const stands = (readBlock = getBlock, standOpts = undefined) => { const at = getFeet(); return [at, ...nearbyStands(readBlock, position, at, standOpts)]
      .filter((feet, index, all) => standable(readBlock, feet, standOpts) && !selfFloodsFeet(feet) && all.findIndex(p => key(p) === key(feet)) === index && useVisible(visibility, position, feet, readBlock)).slice(0, 8) }
    let candidates = stands()
    // The Bot's own scaffold dirt over every open face of the block: the porch's stairs at z 11517 had their one open face
    // toward the porch, and the dig-and-stack way had left dirt in front of all three, so no stand saw them and the
    // waterlogging was 「置ける立ち位置がありません」 for twenty minutes (live 2026-12-02 18:40-19:00 JST, dirt at
    // (15335..15336, 79, 11518) and (15336, 80, 11518)). Dirt above the floor is never a block of the blueprint (the site's
    // levelling cuts natural ground there); it is taken away and the stands are looked for again.
    if (!candidates.length && ['waterlog', 'toggle'].includes(action) && !cancelled()) {
      let cleared = false
      for (const [dx, dy, dz] of [[0, 0, 1], [0, 0, -1], [1, 0, 0], [-1, 0, 0], [0, 1, 0]]) {
        const at = { x: position.x + dx, y: position.y + dy, z: position.z + dz }
        if (cancelled() || at.y <= origin.y || !SCAFFOLD.test(read(getBlock, at)?.name ?? '') || read(getBlock, at)?.extra?.length) continue
        ctx.log?.(`水守の倉庫: (${position.x}, ${position.y}, ${position.z}) の前をふさぐ足場の土 (${at.x}, ${at.y}, ${at.z}) を掘ります`)
        const cut = await executeWaterguardStep(ctx, { id: `clear:${key(at)}`, kind: 'cut', position: at, cells: [at], expectedCells: [], dependencies: [], origin }, { ...options, origin })
        if (cut.status === 'completed' && plainAir(read(getBlock, at))) cleared = true
      }
      if (cancelled()) return answer('interrupted', 'WATERGUARD_CANCELLED')
      if (cleared) candidates = stands()
    }
    // A corner wall's own spill curbs (cobblestone placed outside both exposed faces by waterguard-site.js) or stray
    // non-blueprint blocks sealing every remaining face of a dry waterlog target: no stand sees any face and the step
    // repeats 「置ける立ち位置がありません」 forever (live 2026-12-04 03:37 JST, count 1111/602). Open just one
    // non-blueprint face that yields a visible stand, waterlog immediately, and let B0 re-curb the flow next tick.
    // When a dry blueprint cobblestone had to be opened, reseal it right after waterlogging so the wall never stays
    // open or turns into a leaking water source (live 2026-12-04 07:30-07:41 JST, (15340,81,11518)).
    const openedOwnSteps = []
    if (!candidates.length && action === 'waterlog' && !cancelled()) {
      const site = require('./waterguard-site')
      const ownPlan = options.prepared ?? model.plan(model.isWaterguardOrigin(origin) ? finalOf(origin) : origin)
      const ownCells = new Set((ownPlan?.cells ?? []).map(c => key(c.position)))
      const AIR = { known: true, name: 'minecraft:air', boundingBox: 'empty', properties: {}, extra: [] }
      const nonBlueprintOpener = (at, block) => at.y > origin.y && block?.known === true && !block.extra?.length && !block.protected && !block.protectionSource &&
        !ownCells.has(key(at)) && (/^minecraft:(?:cobblestone|cobbled_deepslate)$/.test(block.name ?? '') || STATION.test(block.name ?? '') || site.cuttable(block) || clearableSitePlant(block))
      const hasMineStand = (at, block) => {
        const from = getFeet(), atCenter = { x: at.x + 0.5, y: at.y + 0.5, z: at.z + 0.5 }
        const under = feet => !!feet && Math.floor(feet.x) === at.x && Math.floor(feet.z) === at.z && at.y <= Math.floor(feet.y)
        const find = standOpts => {
          const canMineFrom = feet => !!feet && standable(getBlock, feet, standOpts) && !under(feet) && (!interactionSightError(p => read(getBlock, p), eyeAt(feet), atCenter, at) || !!visibleWaterguardFace({ eye: eyeAt(feet), target: at, block, getBlock }))
          return [from, ...nearbyStands(getBlock, at, from ?? at, { filter: canMineFrom, ...(standOpts ?? {}) })].filter(canMineFrom)
        }
        const dry = find(undefined)
        return dry.length ? dry : find({ allowShallowWater: true })
      }
      const openedStands = peek => {
        const dry = stands(peek)
        return dry.length ? dry : stands(peek, { allowShallowWater: true })
      }
      const collectOpeners = allowOwnCobble => {
        const list = [], from = getFeet()
        for (const [dx, dy, dz] of [[0, 0, 1], [0, 0, -1], [1, 0, 0], [-1, 0, 0], [0, 1, 0]]) {
          const at = { x: position.x + dx, y: position.y + dy, z: position.z + dz }, block = read(getBlock, at)
          if (at.y <= origin.y || block?.known !== true || block.extra?.length || block.protected || block.protectionSource) continue
          const isOwn = ownCells.has(key(at))
          if (allowOwnCobble ? (!isOwn || !/^minecraft:(?:cobblestone|cobbled_deepslate)$/.test(block.name ?? ''))
            : !nonBlueprintOpener(at, block)) continue
          const peek = (x, y, z) => x === at.x && y === at.y && z === at.z ? AIR : getBlock(x, y, z)
          if (!openedStands(peek).length) continue
          // Only pick openers that actually have a visible stand to mine them from; a completely buried cell (e.g.
          // behind a furnace or walled on all six sides) cannot be cut and caused NO_BUILD_ROUTE loops (live 2026-12-04).
          const mineStands = hasMineStand(at, block)
          if (!mineStands.length) continue
          const dist = from ? Math.hypot(mineStands[0].x - from.x, mineStands[0].y - from.y, mineStands[0].z - from.z) : 0
          list.push({ cells: [at], dist })
        }
        return list.sort((a, b) => a.dist - b.dist)
      }
      // When a non-blueprint head-level block (or 2-high stack) outside a horizontal face blocks both standing and
      // sight to a waterlog target (e.g. water:stairs-4-1-12 at (15329,79,11517) with terrain/scaffold at z+1, y..y+1),
      // clearing the head-level block (and face block if present) opens a real stand without digging into blueprint walls.
      const collectHeadroomOpeners = () => {
        const list = [], from = getFeet()
        for (const [dx, dz] of [[0, 1], [0, -1], [1, 0], [-1, 0]]) {
          const at = { x: position.x + dx, y: position.y, z: position.z + dz }
          const above = { x: at.x, y: at.y + 1, z: at.z }
          const block = read(getBlock, at), aboveBlock = read(getBlock, above)
          if (!nonBlueprintOpener(above, aboveBlock)) continue
          const atOpen = plainAir(block) || plainWater(block)
          if (!atOpen && !nonBlueprintOpener(at, block)) continue
          const toClear = atOpen ? [above] : [above, at]
          const clearSet = new Set(toClear.map(key))
          const peek = (x, y, z) => clearSet.has(`${x},${y},${z}`) ? AIR : getBlock(x, y, z)
          if (!openedStands(peek).length) continue
          const mineStands = hasMineStand(above, aboveBlock)
          if (!mineStands.length) continue
          const dist = from ? Math.hypot(mineStands[0].x - from.x, mineStands[0].y - from.y, mineStands[0].z - from.z) : 0
          list.push({ cells: toClear, dist })
        }
        return list.sort((a, b) => a.dist - b.dist)
      }
      const openers = collectOpeners(false)
      if (!openers.length) openers.push(...collectHeadroomOpeners())
      if (!openers.length) openers.push(...collectOpeners(true))
      const openerCleared = b => plainAir(b) || plainWater(b)
      for (const { cells } of openers) {
        if (cancelled()) return answer('interrupted', 'WATERGUARD_CANCELLED')
        let allCleared = true, lastAt = null
        for (const at of cells) {
          if (cancelled()) return answer('interrupted', 'WATERGUARD_CANCELLED')
          if (openerCleared(read(getBlock, at))) { lastAt = at; continue }
          ctx.log?.(`水守の倉庫: (${position.x}, ${position.y}, ${position.z}) の給水面をふさぐ仮設ブロック (${at.x}, ${at.y}, ${at.z}) を一時的に掘ります`)
          const cut = await executeWaterguardStep(ctx, { id: `clear:${key(at)}`, kind: 'cut', position: at, cells: [at], expectedCells: [], dependencies: [], origin, waterguardOpener: true }, { ...options, origin })
          if (cut.status === 'completed' && openerCleared(read(getBlock, at))) {
            lastAt = at
            if (ownCells.has(key(at))) {
              const ownStep = (ownPlan?.steps ?? []).find(s => s.kind === 'place' && s.position.x === at.x && s.position.y === at.y && s.position.z === at.z)
              if (ownStep) openedOwnSteps.push(ownStep)
            }
          } else {
            ctx.log?.(`水守の倉庫: 仮設ブロック (${at.x}, ${at.y}, ${at.z}) を掘れませんでした（${cut.reason ?? cut.code ?? '理由不明'}）`)
            allCleared = false
            break
          }
        }
        if (allCleared && lastAt) {
          // Wait briefly for the server's adjacent wall connection/runtimeId update after digging the curb so the
          // waterlog click never targets the stale connected face or stale runtimeId (live 2026-12-04 04:26 JST).
          const dir = lastAt.x > position.x ? 'east' : lastAt.x < position.x ? 'west' : lastAt.z > position.z ? 'south' : lastAt.z < position.z ? 'north' : null
          const connProp = dir ? `wall_connection_type_${dir}` : null
          const pause = ctx.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms)))
          if (connProp && /_wall$/.test(read(getBlock, position)?.name ?? '')) {
            for (let waited = 0; waited < 600 && !cancelled(); waited += 50) {
              const conn = read(getBlock, position)?.properties?.[connProp]
              if (conn == null || conn === 'none') break
              await pause(50)
            }
          }
          candidates = stands()
          if (!candidates.length) candidates = stands(getBlock, { allowShallowWater: true })
          if (candidates.length) break
        }
      }
      if (cancelled()) return answer('interrupted', 'WATERGUARD_CANCELLED')
    }
    async function resealOpened (outcome) {
      if (!openedOwnSteps.length || cancelled()) return outcome
      for (const ownStep of [...openedOwnSteps].reverse()) {
        if (cancelled() || model.standing(ownStep, getBlock) || !placementItem(ownStep, getInventory())) continue
        const at = ownStep.position
        const resealed = await executeWaterguardStep(ctx, { ...ownStep, dependencies: [], group: null }, { ...options, origin, stayOnRoof: true })
        if (resealed.status === 'completed') ctx.log?.(`水守の倉庫: 一時的に掘ったブロック (${at.x}, ${at.y}, ${at.z}) を元に戻しました`)
        else if (resealed.retrySafe === false) return resealed
        else ctx.log?.(`水守の倉庫: 一時的に掘ったブロック (${at.x}, ${at.y}, ${at.z}) を戻せませんでした（${resealed.reason ?? resealed.code ?? '理由不明'}）`)
      }
      return outcome
    }
    if (!candidates.length && action === 'waterlog' && !cancelled()) candidates = stands(getBlock, { allowShallowWater: true })
    const unseenStands = []
    for (let i = 0; i < candidates.length; i++) {
      if (i > 0) await yieldTurn()
      const feet = candidates[i]
      if (cancelled()) return answer('interrupted', 'WATERGUARD_CANCELLED')
      const wet = action === 'waterlog' && !standable(getBlock, feet)
      try { if (!await approach.go(feet, wet ? { allowShallowWater: true } : undefined)) { lastWhy = ctx.hands.why?.() ?? lastWhy; if (approach.originBlocked?.()) break; continue } } catch (error) { lastWhy = error.message; continue }
      if (!await recenterStand(feet, () => useVisible(visibility, position, getFeet(), getBlock), wet) || !knownInventory(getInventory())) { unseenStands.push(feet); continue }
      if (action === 'source-check') {
        const scope = require('./waterguard-journal').liveScope(ctx), at = { ...getFeet() }
        const located = await ctx.minePorts?.confirmPosition?.(at)
        if (cancelled() || scope !== require('./waterguard-journal').liveScope(ctx) || located?.serverConfirmed !== true || located.status !== 'completed' ||
            !knownInventory(getInventory()) || count(getInventory(), 'minecraft:water_bucket') < 1 || !renewableWaterSource(getBlock, position) || !useVisible('refill', position, getFeet(), getBlock)) return answer('blocked', 'WATERGUARD_WATER_POSITION_UNCONFIRMED')
        return answer('completed', 'WATERGUARD_SOURCE_CHECK_RECEIVED', { serverConfirmed: true, action, position: { ...position }, scope, positionConfirmed: true })
      }
      const out = await perform(action, position, item, () => house.useBlock({ action, position, ...(typeof open === 'boolean' ? { open } : {}) }), matches, open)
      return out.retrySafe === false ? out : resealOpened(out)
    }
    // No walkable way to any stand: the dig-and-build way to the nearest one, as a placement has (below). From the pit
    // beside the crafting table, 17 m south of the plot, every watering answered USE_UNREACHED two seconds apart for
    // five minutes and the Bot did not move (live 2026-12-02 04:40-04:45 JST, feet (15317.5, 72.0, 11539.7)).
    const noStandWhy = `${step.id} (${position.x}, ${position.y}, ${position.z}) に置ける立ち位置がありません`
    if (!cancelled() && ctx.hands?.block && action !== 'source-check') {
      const from = getFeet(), others = candidates.filter(feet => (!from || !sameCell(feet, from)) && !unseenStands.some(bad => sameCell(feet, bad))), nearest = others.find(feet => Number.isInteger(feet.y)) ?? others[0]
      if (!nearest) lastWhy = lastWhy ?? noStandWhy
      if (nearest) {
        // From inside the roofed house the dig-and-stack way finds nothing (it opens no door): out through the doors
        // first, then up the outside (live 2026-12-02 15:05-15:58 JST, 「NO_BUILD_ROUTE・調べたマス 322」 from the room for
        // the porch's top row and its roof slabs). If the exit failed and the Bot is still in the sealed room, do not
        // run buildWalk against the protected house walls/waterlogged floor (live 2026-12-04 15:37-15:42 JST).
        const finalOrigin = model.isWaterguardOrigin(origin) ? finalOf(origin) : origin
        const inRoom = at => require('./waterguard-access').waterguardRoom(finalOrigin, at)
        let trappedInRoom = false
        if (typeof approach.outside === 'function' && !inRoom(nearest) && inRoom(getFeet())) {
          try { await approach.outside() } catch {}
          trappedInRoom = inRoom(getFeet())
        }
        if (trappedInRoom) {
          lastWhy = lastWhy ?? `${step.id} (${position.x}, ${position.y}, ${position.z}) へ向かうため家の外へ出られません`
        } else {
          const near = () => { const at = getFeet(); return !!at && Math.hypot(at.x - nearest.x, at.y - nearest.y, at.z - nearest.z) < 0.6 }
          const walk = require('../player-build-walk').createBuildWalk({ hands: ctx.hands, getHouse: require('./waterguard-walk-house').walkHouse(ctx, options.origin ?? step.origin), log: ctx.log })
          let out = null
          try { out = await walk(nearest, { done: near, aborted: cancelled, limits: { rise: 8 } }) } catch (error) { lastWhy = error.message }
          if (out?.ok && !cancelled() && await recenterStand(nearest, () => useVisible(visibility, position, getFeet(), getBlock)) && knownInventory(getInventory())) {
            const done = await perform(action, position, item, () => house.useBlock({ action, position, ...(typeof open === 'boolean' ? { open } : {}) }), matches, open)
            return done.retrySafe === false ? done : resealOpened(done)
          }
          if (out && !out.ok) lastWhy = out.reason ?? out.why ?? lastWhy
        }
      }
    }
    return resealOpened(answer('blocked', 'WATERGUARD_USE_UNREACHED', { reason: lastWhy ?? noStandWhy }))
  }
  async function refill () {
    const inventory = getInventory()
    if (count(inventory, 'minecraft:water_bucket') > 0) return null
    if (count(inventory, 'minecraft:bucket') < 1) return answer('blocked', 'WATERGUARD_BUCKET_MISSING')
    const pause = ctx.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms)))
    const canHoldMoreWater = inv => {
      const bucketRows = (inv?.items ?? []).filter(item => item.slot >= 0 && item.slot < 36 && item.name === 'minecraft:bucket' && item.count > 0)
      if (!bucketRows.length) return false
      if (bucketRows.some(item => item.count === 1)) return true
      const usedMain = new Set((inv?.items ?? []).filter(item => item.slot >= 0 && item.slot < 36 && item.count > 0).map(item => item.slot)).size
      return usedMain < 36
    }
    const poolCellKeys = new Set((options.poolCells ?? []).map(key))
    const poolIntact = cell => !poolCellKeys.has(key(cell)) || (options.poolCells ?? []).every(c => {
      const b = read(getBlock, c)
      return b?.known !== true || source(b)
    })
    // Wait until the cell just scooped is confirmed back as a renewable water source by the server before scooping
    // another bucket. Because refill can complete on inventory_slot before a lagging update_block arrives, briefly
    // observe an unchanged cell before trusting it (live 2026-12-03 19:12 JST: 4 rapid scoops emptied all 4 cells
    // of the base's 2x2 pool at (15317..15318, 72, 11514..11515)).
    const waitForRefillRegen = async cell => {
      const regenerated = () => source(read(getBlock, cell)) && renewableWaterSource(getBlock, cell) && poolIntact(cell)
      let waited = 0
      if (source(read(getBlock, cell))) {
        while (waited < REFILL_SETTLE_MS && !cancelled()) {
          await pause(REFILL_POLL_MS)
          waited += REFILL_POLL_MS
          if (!source(read(getBlock, cell))) break
        }
      }
      if (cancelled()) return false
      if (regenerated()) return true
      while (waited < REFILL_REGEN_MS && !cancelled()) {
        await pause(REFILL_POLL_MS)
        waited += REFILL_POLL_MS
        if (regenerated()) return true
      }
      return !cancelled() && regenerated()
    }
    const pickNextRefill = cell => {
      const feet = getFeet()
      if (renewableWaterSource(getBlock, cell) && poolIntact(cell) && useVisible('refill', cell, feet, getBlock)) return cell
      for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
        if (dx === 0 && dz === 0) continue
        const neighbor = { x: cell.x + dx, y: cell.y, z: cell.z + dz }
        if (renewableWaterSource(getBlock, neighbor) && poolIntact(neighbor) && useVisible('refill', neighbor, feet, getBlock)) return neighbor
      }
      return feet ? waterSources(getBlock, feet, origin, options.waterSources).find(c => Math.hypot(c.x - feet.x, c.z - feet.z) <= 8 && renewableWaterSource(getBlock, c) && poolIntact(c)) ?? null : null
    }
    for (const at of waterSources(getBlock, getFeet(), origin, options.waterSources)) {
      if (cancelled()) return answer('interrupted', 'WATERGUARD_CANCELLED')
      if (poolCellKeys.has(key(at)) && read(getBlock, at)?.known === true && (!renewableWaterSource(getBlock, at) || !poolIntact(at))) continue
      const filled = await useAt('refill', at, 'minecraft:bucket', () => count(getInventory(), 'minecraft:water_bucket') > 0)
      if (filled.status === 'completed') {
        // Every other empty bucket is filled while standing at the water (waterguard-buckets.js): a trip waters as many
        // cells as buckets are carried. Always wait for the scooped cell to return to a server-confirmed source before
        // scooping the next bucket so a 2x2 infinite pool is never drained.
        let lastCell = at
        for (let more = 0; more < 16 && !cancelled() && canHoldMoreWater(getInventory()); more++) {
          if (!await waitForRefillRegen(lastCell)) break
          const targetCell = pickNextRefill(lastCell)
          if (!targetCell || cancelled()) break
          const before = count(getInventory(), 'minecraft:water_bucket')
          const next = await useAt('refill', targetCell, 'minecraft:bucket', () => count(getInventory(), 'minecraft:water_bucket') > before)
          if (next.status !== 'completed') break
          lastCell = targetCell
        }
        const afterInv = getInventory(), waterNow = count(afterInv, 'minecraft:water_bucket'), emptyLeft = count(afterInv, 'minecraft:bucket')
        if (waterNow > 1) ctx.log?.(`水守の倉庫: 水場で水バケツを ${waterNow} 個汲みました（残り空バケツ ${emptyLeft} 個）`)
        return null
      }
      if (filled.code !== 'WATERGUARD_USE_UNREACHED') return filled
    }
    return answer('blocked', 'WATERGUARD_WATER_SOURCE_UNREACHED', { reason: lastWhy })
  }
  // The base's own pool (waterguard-water-pool.js): the four pit cells are dug, two buckets are filled, poured into opposite
  // corners, and the pool is done when all four cells are received as source water.
  async function pool () {
    const p = step.pool, poolMod = require('./waterguard-water-pool')
    if (!p?.cells?.length) return answer('blocked', 'WATERGUARD_POOL_SITE_MISSING')
    if (poolMod.made(getBlock, p)) return answer('completed', 'WATERGUARD_POOL_RECEIVED', { serverConfirmed: true, alreadyDone: true })
    for (const cell of p.cells) {
      const b = read(getBlock, cell)
      if (plainAir(b) || poolMod.source(b) || /^minecraft:(?:flowing_)?water$/.test(b?.name ?? '')) continue
      const dug = await executeWaterguardStep(ctx, { id: `pool:${key(cell)}`, kind: 'cut', position: cell, cells: [cell], expectedCells: [], dependencies: [], origin }, { ...options, origin })
      if (dug.status !== 'completed') return answer('blocked', 'WATERGUARD_POOL_DIG_UNREACHED', { reason: dug.reason ?? dug.code })
    }
    // One bucket filled; null, or the answer that ends this look. The pit's own cells are no source to fill from: the
    // first corner alone is taken back by a bucket.
    const fill = async () => {
      for (const at of waterSources(getBlock, getFeet(), origin, options.waterSources)) {
        if (cancelled()) return answer('interrupted', 'WATERGUARD_CANCELLED')
        if (p.cells.some(cell => key(cell) === key(at))) continue
        const before = count(getInventory(), 'minecraft:water_bucket')
        const out = await useAt('refill', at, 'minecraft:bucket', () => count(getInventory(), 'minecraft:water_bucket') > before)
        if (out.status === 'completed') return null
        if (out.code !== 'WATERGUARD_USE_UNREACHED') return out
      }
      return answer('blocked', 'WATERGUARD_WATER_SOURCE_UNREACHED', { reason: lastWhy })
    }
    // Only fetch as many buckets as the unpoured opposite corners still need, so a partially filled pool finishes
    // directly with carried water instead of walking out to distant water first. If at least one full bucket is already
    // carried and no nearby source is reachable, pour the carried water first before returning to fetch the rest.
    const neededWater = p.corners.filter(c => !poolMod.source(read(getBlock, c))).length
    for (let round = 0; round < 3 && count(getInventory(), 'minecraft:water_bucket') < neededWater && count(getInventory(), 'minecraft:bucket') > 0; round++) {
      const ended = await fill()
      if (ended) {
        if (ended.code === 'WATERGUARD_WATER_SOURCE_UNREACHED' && count(getInventory(), 'minecraft:water_bucket') >= 1) break
        return ended
      }
    }
    for (const corner of p.corners) {
      if (poolMod.source(read(getBlock, corner))) continue
      if (count(getInventory(), 'minecraft:water_bucket') < 1) {
        if (count(getInventory(), 'minecraft:bucket') < 1) return answer('blocked', 'WATERGUARD_BUCKET_MISSING')
        const ended = await fill()
        if (ended) return ended
      }
      const out = await useAt('pour', corner, 'minecraft:water_bucket', () => poolMod.source(read(getBlock, corner)))
      if (out.status !== 'completed') return out
    }
    // The two cells between the corners become sources a moment after the second pour: asked at once, the made pool
    // was 「4マスの水源を受信していません」 and after three such looks it was given up, four sources lying in it (live
    // 2026-12-02 02:42 JST).
    const pause = ctx.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms)))
    for (let waited = 0; waited < 5000 && !poolMod.made(getBlock, p) && !cancelled(); waited += 250) await pause(250)
    return poolMod.made(getBlock, p) ? answer('completed', 'WATERGUARD_POOL_RECEIVED', { serverConfirmed: true })
      : answer('blocked', 'WATERGUARD_POOL_UNCONFIRMED', { reason: '4マスの水源を受信していません' })
  }
  // Levelling (waterguard-site.js `preparationSteps`): one natural block or tree part above the floor is mined from a
  // stand that sees it. Done when the cell is received as plain air.
  async function cut () {
    const position = step.position, block = read(getBlock, position), site = require('./waterguard-site')
    const clearedBlock = b => plainAir(b) || step.waterguardOpener === true && plainWater(b)
    if (clearedBlock(block)) return answer('completed', 'WATERGUARD_CUT_RECEIVED', { serverConfirmed: true, alreadyDone: true })
    if (!site.cuttable(block) && !site.ground(block) && !site.treePart(block) && !sitePlant(block) &&
        !(step.clearUpperPlant && site.open(block) && /^minecraft:(?:tall_grass|large_fern|tall_dry_grass)$/.test(block.name)) &&
        !(step.waterguardOpener === true && STATION.test(block?.name ?? ''))) return answer('blocked', 'WATERGUARD_TARGET_OCCUPIED', { position })
    if (typeof house.mine !== 'function') return answer('blocked', 'WATERGUARD_PORTS_REQUIRED')
    const point = { x: position.x + 0.5, y: position.y + 0.5, z: position.z + 0.5 }
    const clearView = feet => !!feet && (!interactionSightError(p => read(getBlock, p), eyeAt(feet), point, position) || !!visibleWaterguardFace({ eye: eyeAt(feet), target: position, block: read(getBlock, position), getBlock }))
    // A stand on a tree is no stand: its leaves are what is being cut, and the walk to a treetop failed every time (live
    // 2026-11-29 21:47-21:51 JST, 「BUILD_ROUTE_SEARCH_LIMIT」 to stands among the leaves).
    const onTree = feet => site.treePart(read(getBlock, { x: Math.floor(feet.x), y: Math.floor(feet.y - 0.01), z: Math.floor(feet.z) }))
    // Ordinary mining refuses the block directly under the feet (actions/mining.js 「自分の足元は掘れません」): never pick
    // a stand on top of the block being cut (live 2026-12-03 21:54 JST, dirt at (15342, 79, 11520)).
    const underFeet = feet => !!feet && Math.floor(feet.x) === position.x && Math.floor(feet.z) === position.z && position.y <= Math.floor(feet.y)
    const cutStands = standOpts => {
      const usableStand = feet => standable(getBlock, feet, standOpts) && clearView(feet) && !onTree(feet) && !underFeet(feet)
      return [getFeet(), ...nearbyStands(getBlock, position, getFeet(), { filter: usableStand, ...(standOpts ?? {}) })]
        .filter((feet, index, all) => usableStand(feet) && all.findIndex(p => key(p) === key(feet)) === index)
        .sort((a, b) => roofPriority(position.y, b) - roofPriority(position.y, a))
        .slice(0, 8)
    }
    const mineExtra = step.waterguardOpener === true ? { waterguardOpener: true } : null
    let candidates = cutStands(undefined)
    if (!candidates.length && step.waterguardOpener === true) candidates = cutStands({ allowShallowWater: true })
    for (let i = 0; i < candidates.length; i++) {
      if (i > 0) await yieldTurn()
      const feet = candidates[i]
      if (cancelled()) return answer('interrupted', 'WATERGUARD_CANCELLED')
      const wet = step.waterguardOpener === true && !standable(getBlock, feet)
      try { if (!await approach.go(feet, wet ? { allowShallowWater: true } : undefined)) { lastWhy = ctx.hands.why?.(); if (approach.originBlocked?.()) break; continue } } catch (error) { lastWhy = error.message; continue }
      if (clearedBlock(read(getBlock, position))) return answer('completed', 'WATERGUARD_CUT_RECEIVED', { serverConfirmed: true })
      if (!await recenterStand(feet, () => clearView(getFeet()) && !underFeet(getFeet()), wet)) continue
      // Leaves are refused by the ordinary harvest rule unless the dig says it clears a tree's way (actions/mining.js
      // tree_access): the plot's leaves stood uncut 「LEAF_HARVEST_DISABLED」 (live 2026-11-29 21:22-21:23 JST).
      const named = read(getBlock, position)?.name ?? ''
      const mined = await house.mine(mineTarget(position, named, mineExtra))
      if (mined && clearedBlock(read(getBlock, position))) return answer('completed', 'WATERGUARD_CUT_RECEIVED', { serverConfirmed: true })
      lastWhy = house.why?.() ?? lastWhy
    }
    // No walkable way to any stand over the plot's uneven ground: the dig-and-build way (player-build-walk.js) to the
    // nearest one, as the long walks do (live 2026-11-29 21:35-21:41 JST: 2 cuts and 33 「No safe route found」).
    const from = getFeet()
    const others = candidates.filter(feet => !sameCell(feet, from)), nearest = others.find(feet => Number.isInteger(feet.y)) ?? others[0]
    if (nearest && !cancelled() && ctx.hands?.block) {
      const near = () => { const at = getFeet(); return !!at && Math.hypot(at.x - nearest.x, at.y - nearest.y, at.z - nearest.z) < 0.6 }
      const walk = require('../player-build-walk').createBuildWalk({ hands: ctx.hands, getHouse: require('./waterguard-walk-house').walkHouse(ctx, options.origin ?? step.origin), log: ctx.log })
      let out = null
      try { out = await walk(nearest, { done: near, aborted: cancelled, limits: { rise: 8 } }) } catch (error) { lastWhy = error.message }
      if (out?.ok && !cancelled() && await recenterStand(nearest, () => clearView(getFeet()) && !underFeet(getFeet()))) {
        const named = read(getBlock, position)?.name ?? ''
        const mined = await house.mine(mineTarget(position, named, mineExtra))
        if (mined && clearedBlock(read(getBlock, position))) return answer('completed', 'WATERGUARD_CUT_RECEIVED', { serverConfirmed: true })
        lastWhy = house.why?.() ?? lastWhy
      }
    }
    // No stand sees it at all: leaves five and six over a flat floor are out of reach from the ground, and with them
    // listed as the plot's preparation the build never left it (live 2026-11-30 05:22-05:52 JST: fifty cuts at y 82-84
    // each 「WATERGUARD_CUT_UNREACHED」 three times, 227 of 233 placements standing, stage B0). The way that digs and
    // stacks to any cell from which the block is in reach and in sight: a pillar of the Bot's own blocks under it.
    if (!cancelled() && ctx.hands?.block) {
      const inReach = cell => { const feet = { x: cell.x + 0.5, y: cell.y, z: cell.z + 0.5 }, eye = eyeAt(feet); return Math.hypot(point.x - eye.x, point.y - eye.y, point.z - eye.z) <= 4 && clearView(feet) && !onTree(feet) && !underFeet(feet) }
      // The dig-and-stack way opens no door: it is begun beside the block, not from wherever the Bot stands. Between the
      // base's two iron doors the way to the scaffold dirt on the far wall was 「NO_BUILD_ROUTE・調べたマス 18」 again and
      // again, the eighteen cells of the entry (live 2026-12-02 08:57-09:02 JST, feet (15338.5, 79, 11518.3), the block
      // at (15327, 81, 11505)). The build's own approach walks to a stand near it first, through its doors.
      const here = getFeet(), far = here && Math.hypot(here.x - position.x - 0.5, here.z - position.z - 0.5) > 6
      const side = at => require('./waterguard-access').waterguardInside(origin, at)
      if (far) {
        const beside = nearbyStands(getBlock, position, { x: position.x + 0.5, y: position.y, z: position.z + 0.5 }).filter(feet => standable(getBlock, feet)).sort((a, b) => Number(side(a) !== side(here)) - Number(side(b) !== side(here)) || a.y - b.y).slice(0, 6) // on the Bot's side of the walls first, then the lowest: a floor is walked to, a wall's top is not
        for (const feet of beside) {
          if (cancelled()) return answer('interrupted', 'WATERGUARD_CANCELLED')
          try { if (await approach.go(feet)) break } catch (error) { lastWhy = error.message }
        }
      }
      const walk = require('../player-build-walk').createBuildWalk({ hands: ctx.hands, getHouse: require('./waterguard-walk-house').walkHouse(ctx, options.origin ?? step.origin), log: ctx.log })
      let out = null
      try { out = await walk({ x: position.x + 0.5, y: position.y - 2, z: position.z + 0.5 }, { done: inReach, aborted: cancelled, limits: { rise: 8, greed: 4, maxNodes: 20000, maxMs: 2500 } }) } catch (error) { lastWhy = error.message }
      if (out?.ok && !underFeet(getFeet()) && !cancelled()) {
        const named = read(getBlock, position)?.name ?? ''
        const mined = await house.mine(mineTarget(position, named, mineExtra))
        if (mined && clearedBlock(read(getBlock, position))) return answer('completed', 'WATERGUARD_CUT_RECEIVED', { serverConfirmed: true })
        lastWhy = house.why?.() ?? lastWhy
      }
    }
    return answer('blocked', 'WATERGUARD_CUT_UNREACHED', { reason: lastWhy })
  }
  async function place () {
    const item = placementItem(step, getInventory())
    if (!item) return answer('blocked', 'WATERGUARD_MATERIAL_MISSING', { item: step.nativeItem })
    // Only ordinary, unprotected site plants can be removed. Buildings,
    // wrong block states, fluids and unreceived cells require another plan.
    // Also the Bot's own scaffold block or natural ground left in a cell of the blueprint (a pillar stacked to reach high
    // leaves, a dig-and-build stack): 「lower_slab-1-4-7」 WATERGUARD_TARGET_OCCUPIED behind the Bot's cobblestone (the dress
    // rehearsal with pillars, 2026-11-30). Only full cobblestone, dirt and the site's natural ground: no shape the blueprint
    // places is touched.
    const site = require('./waterguard-site')
    // And the Bot's own torch (the base's lighting, player-base-lighting.js) standing where the blueprint puts something
    // else: a torch on the plot's ground at (15325, 78, 11510) held the first floor slab of the expansion 「WATERGUARD_
    // TARGET_OCCUPIED」 three times, and the build stood for twenty-four minutes (live 2026-11-30 12:33-12:57 JST).
    // …and its crafting table: set down on the inner wall at (15339, 80, 11511), where torch-9 goes, it was
    // WATERGUARD_TARGET_OCCUPIED three times over (live 2026-12-02 08:42 JST). A table holds nothing; a furnace or a
    // chest may, and is not touched.
    const stray = block => block?.known === true && !block.extra?.length && (/^minecraft:(?:cobblestone|dirt|coarse_dirt|cobbled_deepslate|torch|crafting_table)$/.test(block.name ?? '') || site.cuttable(block) || site.ground(block)) && !step.expectedCells.some(c => model.matchesCell(c, block))
    const clearable = block => clearableSitePlant(block) || stray(block)
    for (const cell of step.expectedCells) {
      // A tree or double plant in a fill column hides its lower cell.
      // Clear only the received continuation inside the planned fill.
      const lower = read(getBlock, cell.position)
      if (step.component === 'site.ground' && site.open(lower) && (site.treePart(lower) || /^minecraft:(?:tall_grass|large_fern|tall_dry_grass)$/.test(lower.name))) {
        const position = { ...cell.position, y: cell.position.y + 1 }
        const upper = read(getBlock, position)
        if (position.y <= origin.y && site.open(upper) && upper.name === lower.name) {
          const cut = await executeWaterguardStep(ctx, { id: 'clear:' + key(position), kind: 'cut', position, origin,
            cells: [position], dependencies: [], expectedCells: [], clearUpperPlant: true }, { ...options, origin })
          if (cancelled() || !plainAir(read(getBlock, position))) return answer('blocked', 'WATERGUARD_PLANT_UNCLEARED', { reason: cut.reason })
        }
      }
      const block = read(getBlock, cell.position)
      if (clearable(block) && typeof house.mine === 'function') {
        const point = { x: cell.position.x + 0.5, y: cell.position.y + 0.5, z: cell.position.z + 0.5 }
        // The centre of a deep hole can be hidden while a point on the
        // exposed face is reachable. Use the mining controller's ray.
        const clearView = feet => !interactionSightError(p => read(getBlock, p), eyeAt(feet), point, cell.position) ||
          step.component === 'site.ground' && !!require('../../combat/aim').selectVisibleBlockFace({
            eye: eyeAt(feet), target: cell.position, world: { getBlock }, maxReach: 4.5
          })
        const underFeet = feet => !!feet && Math.floor(feet.x) === cell.position.x && Math.floor(feet.z) === cell.position.z && cell.position.y <= Math.floor(feet.y)
        const usableClear = feet => standable(getBlock, feet) && clearView(feet) && !underFeet(feet)
        const candidates = [getFeet(), ...nearbyStands(getBlock, cell.position, getFeet(), { filter: usableClear })]
          .filter((feet, index, all) => usableClear(feet) && all.findIndex(p => key(p) === key(feet)) === index)
          .sort((a, b) => roofPriority(cell.position.y, b) - roofPriority(cell.position.y, a))
          .slice(0, 8)
        let cleared = false
        for (const feet of candidates) {
          if (cancelled()) return answer('interrupted', 'WATERGUARD_CANCELLED')
          if (!await approach.go(feet) || !clearable(read(getBlock, cell.position)) || underFeet(getFeet())) continue
          if (!await recenterStand(feet, () => clearView(getFeet()) && !underFeet(getFeet()))) continue
          const named = read(getBlock, cell.position)?.name ?? ''
          cleared = await house.mine(mineTarget(cell.position, named)) && plainAir(read(getBlock, cell.position))
          // The next stand when this one's mining was refused: from the floor two below, the scaffold dirt in the top
          // row's cell (15327, 81, 11505) was 「射程内の採掘面への視線が遮られているか、未取得です」 79 times in five
          // minutes, the first stand alone tried each time (live 2026-12-02 08:37-08:42 JST, stairs-2-3-0).
          if (cleared) break
          lastWhy = house.why?.() ?? lastWhy
        }
        // No stand mined it: the levelling's own way to the block, which digs and stacks to a cell in reach and sight.
        if (!cleared && !cancelled() && stray(read(getBlock, cell.position)) && !STATION.test(read(getBlock, cell.position)?.name ?? '')) {
          const cut = await executeWaterguardStep(ctx, { id: `clear:${key(cell.position)}`, kind: 'cut', position: cell.position, cells: [cell.position], expectedCells: [], dependencies: [], origin }, { ...options, origin })
          cleared = cut.status === 'completed' && plainAir(read(getBlock, cell.position))
          if (!cleared && cut.reason) lastWhy = cut.reason
        }
        // Still there: the scaffold's other blocks lie over or beside it and hide every face a stand could see. The dirt
        // in the top row's cell (15327, 81, 11505) had dirt on it and dirt south of it, stairs east and west, and its one
        // open face outside the wall; from the wall's top beside it the mining was still 「射程内の採掘面への視線が遮られて
        // いるか、未取得です」 (live 2026-12-02 09:31-09:35 JST). The scaffold's dirt touching the cell is taken first,
        // the one over it before the ones beside it; dirt is never a block of the blueprint.
        if (!cleared && !cancelled() && stray(read(getBlock, cell.position))) {
          const cutAt = async at => (await executeWaterguardStep(ctx, { id: `clear:${key(at)}`, kind: 'cut', position: at, cells: [at], expectedCells: [], dependencies: [], origin }, { ...options, origin })).status === 'completed'
          let uncovered = false
          for (const [dx, dy, dz] of [[0, 1, 0], [0, 0, 1], [0, 0, -1], [1, 0, 0], [-1, 0, 0]]) {
            const at = { x: cell.position.x + dx, y: cell.position.y + dy, z: cell.position.z + dz }
            if (cancelled() || !SCAFFOLD.test(read(getBlock, at)?.name ?? '')) continue
            if (await cutAt(at)) uncovered = true
          }
          if (uncovered && !cancelled()) cleared = plainAir(read(getBlock, cell.position)) || await cutAt(cell.position) && plainAir(read(getBlock, cell.position))
        }
        if (!cleared) return answer('blocked', 'WATERGUARD_PLANT_UNCLEARED', { reason: lastWhy })
      }
      // The plot's fill goes into running water too (waterguard-site.js `flowing`). Resealing a dry full cobblestone
      // blueprint cell (such as an opener that turned into a water source beside two waterlogged neighbours: live
      // 2026-12-04 07:30-07:41 JST, (15340,81,11518)) may replace plain source or flowing water; other blocks need air.
      let cellBlock = read(getBlock, cell.position)
      const isDryFullCobble = step.intoFlow !== true && step.expectedCells.length === 1 && step.expectedCells[0].shape === 'full_block' && /^minecraft:(?:cobblestone|cobbled_deepslate)$/.test(item)
      const fillWater = isDryFullCobble && plainWater(cellBlock)
      const fillFlow = step.intoFlow === true && site.flowing(cellBlock)
      // A dry non-full-block blueprint cell (e.g. torch-13 at (15339, 80, 11518)) blocked by residual falling water
      // (depth 8 column 81->79): plug from the top down with a temporary solid block and mine it out to drain the column.
      if (!plainAir(cellBlock) && !fillFlow && !fillWater && plainWater(cellBlock) && !cancelled()) {
        await require('./waterguard-water-clear').clearWaterColumn(ctx, cell.position, { origin, options, execute: executeWaterguardStep, read, plainAir, plainWater, model, finalOf })
        if (cancelled()) return answer('interrupted', 'WATERGUARD_CANCELLED')
        cellBlock = read(getBlock, cell.position)
      }
      if (!plainAir(cellBlock) && !fillFlow && !fillWater) return answer('blocked', 'WATERGUARD_TARGET_OCCUPIED', { position: cell.position })
    }
    const targetBlock = read(getBlock, step.position)
    const fillWater = step.intoFlow !== true && step.expectedCells.length === 1 && step.expectedCells[0].shape === 'full_block' && /^minecraft:(?:cobblestone|cobbled_deepslate)$/.test(item) && plainWater(targetBlock)
    const placeStep = fillWater && step.intoWater !== true ? { ...step, intoWater: true } : step
    // Plugging a leaking dry blueprint wall whose only open face looks into a flooded porch (live 2026-12-04 07:30-08:36 JST,
    // (15340,81,11518) flooding (15337..15340,79,11517..11519)) may stand in shallow porch water (dry stands still tried first).
    const allowWetStand = placeStep.intoWater === true
    let moves = 0
    const unseenPlace = []
    const isDry = feet => standable(getBlock, feet)
    const standsForClick = (click, standOpts) => {
      const from = getFeet()
      return [from, ...nearbyStands(getBlock, placeStep.position, from, { filter: feet => canPlaceFrom(placeStep, click, feet, getBlock), ...(standOpts ?? {}) })]
        .filter((feet, index, all) => standable(getBlock, feet, standOpts) && all.findIndex(p => key(p) === key(feet)) === index && canPlaceFrom(placeStep, click, feet, getBlock))
        .sort((a, b) => Number(isDry(b)) - Number(isDry(a)) || roofPriority(placeStep.position.y, b) - roofPriority(placeStep.position.y, a))
        .slice(0, 6)
    }
    // Sort clicks so reachable roof-deck stands (y = origin.y + 6, roofPriority 2) are tried before unreachable top-face
    // stands (e.g. y = 86.5 for dry_slab-12-8-10 / dry_slab-15-8-10 at y = 86). If no dry stand exists for any click
    // (e.g. torch-13 over a still-draining porch floor), fall back to shallow-water stands.
    const rawClicks = placementClicks(placeStep, getBlock)
    const primaryOpts = allowWetStand ? { allowShallowWater: true } : undefined
    let clickEntries = rawClicks.map((click, idx) => ({ click, idx, candidates: standsForClick(click, primaryOpts) }))
    if (!allowWetStand && clickEntries.every(e => !e.candidates.length)) {
      clickEntries = rawClicks.map((click, idx) => ({ click, idx, candidates: standsForClick(click, { allowShallowWater: true }) }))
    }
    const bestRoof = e => e.candidates.reduce((max, f) => Math.max(max, roofPriority(placeStep.position.y, f)), 0)
    clickEntries.sort((a, b) => bestRoof(b) - bestRoof(a) || a.idx - b.idx)
    // What each stand answered, for the reason when none places: 「に置ける立ち位置がありません」 alone told nothing for ten
    // minutes at the starter's door (live 2026-12-30 19:26-19:37 JST, starter-door-lower (24, 110, 8)).
    const tried = { stands: 0, walk: 0, sight: 0, preview: 0, at: null }
    const triedWhy = () => tried.stands ? `試した立ち位置 ${tried.stands}（歩けない ${tried.walk}・届かない/見えない ${tried.sight}・設置の事前確認 ${tried.preview}${tried.at ? `・最後 ${tried.at}` : ''}）` : `立ち位置の候補 ${clickEntries.reduce((n, e) => n + e.candidates.length, 0)}・クリック面 ${rawClicks.length}`
    walking: for (const { click, candidates } of clickEntries) {
      for (const feet of candidates) {
        if (moves > 0) await yieldTurn()
        if (cancelled()) return answer('interrupted', 'WATERGUARD_CANCELLED')
        if (++moves > 12) break walking
        const wet = !isDry(feet)
        tried.stands++; tried.at = `${feet.x}, ${feet.y}, ${feet.z}`
        try { if (!await approach.go(feet, wet ? { allowShallowWater: true } : undefined)) { tried.walk++; lastWhy = ctx.hands.why?.() ?? lastWhy; if (approach.originBlocked?.()) break walking; continue } } catch (error) { tried.walk++; lastWhy = error.message; continue }
        if (!ready() || !await recenterStand(feet, () => canPlaceFrom(placeStep, click, getFeet(), getBlock), wet)) { tried.sight++; unseenPlace.push({ click, feet }); continue }
        const plan = placementPlan(placeStep, click)
        if (house.preview(item, plan) !== true) { tried.preview++; lastWhy = house.why?.() ?? lastWhy; continue }
        return perform('place', placeStep.position, item, () => house.place(item, plan), completed)
      }
    }
    // No walkable way to a stand (a fill at the bottom of a pit, its stands three below the rim): the dig-and-build way
    // to the nearest one, which may drop or stack, as the cuts do (live 2026-11-30 03:32 JST, ground at y75 in a 2×2
    // pit, 4 cells × 3 tries 「No safe route found」).
    if (!cancelled() && ctx.hands?.block) {
      // The walk's plan stands only on whole blocks: a stand on a slab is never reached by it, and the search ran to its
      // limit (「BUILD_ROUTE_SEARCH_LIMIT・調べたマス 5888」 for the porch's top row, the nearest stands on its roof slabs,
      // live 2026-12-02 16:32 JST). A whole-block stand is taken first; from the room, out through the doors first.
      const choose = () => {
        const from = getFeet()
        const stands = c => nearbyStands(getBlock, placeStep.position, from, { filter: feet => canPlaceFrom(placeStep, c, feet, getBlock) })
          .filter(feet => standable(getBlock, feet) && !unseenPlace.some(bad => bad.click.face === c.face && key(bad.click.clicked) === key(c.clicked) && sameCell(bad.feet, feet)))
          .sort((a, b) => roofPriority(placeStep.position.y, b) - roofPriority(placeStep.position.y, a))
        const choices = placementClicks(placeStep, getBlock).map(c => ({ click: c, feet: stands(c) })).filter(c => c.feet.length)
        const pick = choices.find(c => c.feet.some(feet => Number.isInteger(feet.y))) ?? choices[0]
        return { click: pick?.click, nearest: pick && (pick.feet.find(feet => Number.isInteger(feet.y)) ?? pick.feet[0]) }
      }
      let { click, nearest } = choose()
      const finalOrigin = model.isWaterguardOrigin(origin) ? finalOf(origin) : origin
      const inRoom = at => require('./waterguard-access').waterguardRoom(finalOrigin, at)
      let trappedInRoom = false
      if (nearest && !inRoom(nearest) && inRoom(getFeet())) {
        if (nearest.y < origin.y + 6 && typeof approach.outside === 'function') {
          try { if (await approach.outside()) ({ click, nearest } = choose()) } catch {}
        }
        trappedInRoom = inRoom(getFeet())
      }
      if (nearest && !trappedInRoom) {
        const near = () => { const at = getFeet(); return !!at && Math.hypot(at.x - nearest.x, at.y - nearest.y, at.z - nearest.z) < 0.6 }
        const walk = require('../player-build-walk').createBuildWalk({ hands: ctx.hands, getHouse: require('./waterguard-walk-house').walkHouse(ctx, options.origin ?? step.origin), log: ctx.log })
        let out = null
        try { out = await walk(nearest, { done: near, aborted: cancelled, limits: { rise: 8 } }) } catch (error) { lastWhy = error.message }
        if (out?.ok && !cancelled() && ready() && await recenterStand(nearest, () => canPlaceFrom(placeStep, click, getFeet(), getBlock))) {
          const plan = placementPlan(placeStep, click)
          if (house.preview(item, plan) === true) return perform('place', placeStep.position, item, () => house.place(item, plan), completed)
          lastWhy = house.why?.() ?? lastWhy
        } else if (out && !out.ok) lastWhy = out.reason ?? out.why ?? lastWhy
      } else if (trappedInRoom) {
        lastWhy = lastWhy ?? `${step.id} (${step.position.x}, ${step.position.y}, ${step.position.z}) へ向かうため家の外へ出られません`
      }
    }
    return answer('blocked', 'WATERGUARD_PLACEMENT_UNREACHED', { reason: lastWhy && tried.stands ? `${lastWhy}（${step.id}・${triedWhy()}）` : lastWhy ?? `${step.id} (${step.position.x}, ${step.position.y}, ${step.position.z}) に置ける立ち位置がありません（${triedWhy()}）` })
  }
  try {
    if (!await approach.prepare(step)) result = answer('blocked', 'WATERGUARD_CONSTRUCTION_ACCESS_UNCONFIRMED')
    else if (step.kind === 'cut') result = await cut()
    else if (step.kind === 'pool') result = await pool()
    else if (step.kind === 'place') result = await place()
    else if (step.kind === 'refill') result = count(getInventory(), 'minecraft:bucket') < 1 ? answer('blocked', 'WATERGUARD_BUCKET_MISSING')
      : await useAt('refill', step.position, 'minecraft:bucket', () => count(getInventory(), 'minecraft:water_bucket') > 0)
    else if (step.kind === 'source-check') result = await useAt('source-check', step.position, 'minecraft:water_bucket')
    else if (step.kind === 'waterlog') {
      result = await refill()
      if (!result) result = !ready() ? answer('blocked', 'WATERGUARD_DEPENDENCY_UNCONFIRMED') : await useAt('waterlog', step.position, 'minecraft:water_bucket', completed)
    } else if (step.kind === 'toggle') result = await useAt('toggle', step.position, null, completed, step.open)
    else result = answer('blocked', 'WATERGUARD_UNKNOWN_STEP')
  } catch (error) { result = answer(cancelled() ? 'interrupted' : 'blocked', 'WATERGUARD_EXECUTION_FAILED', { reason: String(error.message ?? error).slice(0, 200) }) }
  const stayOnRoof = typeof options.stayOnRoof === 'function' ? options.stayOnRoof() === true : options.stayOnRoof === true
  if (!cancelled() && !(stayOnRoof && result?.status === 'completed')) {
    let exited = false
    try { exited = await approach.finish() } catch (error) { lastWhy = String(error.message ?? error).slice(0, 200) }
    if (!exited) return answer('blocked', 'WATERGUARD_CONSTRUCTION_EXIT_UNCONFIRMED', { ...result, status: 'blocked', code: 'WATERGUARD_CONSTRUCTION_EXIT_UNCONFIRMED', constructionExitRequired: true, ...(lastWhy ? { exitReason: lastWhy } : {}) })
  }
  return result
}

module.exports = { executeWaterguardStep, placementItem, useVisible, waterSources, renewableWaterSource }
