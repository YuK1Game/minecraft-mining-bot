'use strict'

const { standable } = require('./house/house-steps')
const { full, bare, workingPickTier } = require('./dragon-supply-kit')
const { approachOre, searchMine, coolLava, lake, DEPTH } = require('./dragon-early-quarry')
const { roam, ROAM_M, branchOnly } = require('./supply-roam')
const { digTool } = require('./dig-tool')
const { cellRest } = require('./supply-cell-rest')
const { treeAt, beginTree, clearTreeAccess, under: underLog } = require('./dragon-tree')
const { inside, leaveHouse } = require('./house/house-exit')
const { openDoor } = require('./house/house-door')
const { enclosedHome, indoors } = require('./house/house-outdoors')
const { createBuildWalk } = require('./player-build-walk')
const { leaveHome } = require('./house/leave-home')
const { walkableCells } = require('./player-drops')
const { inYard } = require('../safety/house-protection')
const { isWaterguardOrigin } = require('./house/waterguard-blueprint')
const { localFeet } = require('./house/waterguard-access')
const { insideMine } = require('./mining/mine-location')
const { sightPassable } = require('../actions/interaction-sight')
const { isDryAccessPlant, safeAccessPlant } = require('../actions/action-access')
const { uncoverStone, walkStoneStand, hasStoneStand, stoneStands, canCollectBrokenStone, pickUpStone } = require('./dragon-stone-cover')
const { stoneFloor } = require('./stone-depth')
const STONE_HEIGHTS = [0, 1, 2, -1], STONE_LOOK = 48
const { mobRest } = require('./supply-mob-rest')
const { collectObsidian, coolingSurvey, belowLavaSuppressed } = require('./dragon-obsidian')
const { classifyObsidian, isFluid, isLava, standClearOfLava } = require('../actions/obsidian-mining-safety')

// No received lava on, under or around a stand (unknown cells allowed): ordinary gathering walks over ground that is
// not all received, so the strict obsidian rule (standClearOfLava: every neighbour received) would refuse it.
const LAVA_AROUND = [[0, -2, 0], [0, -1, 0], [0, 0, 0], [0, 1, 0], ...[-1, 0, 1].flatMap(dy => [[1, dy, 0], [-1, dy, 0], [0, dy, 1], [0, dy, -1]]), ...[0, 1].flatMap(dy => [[1, dy, 1], [1, dy, -1], [-1, dy, 1], [-1, dy, -1]])]
const noLavaNear = (getBlock, p) => LAVA_AROUND.every(([dx, dy, dz]) => !isLava(getBlock(p.x + dx, p.y + dy, p.z + dz)))

const SOURCES = {
  raw_iron: /^(?:deepslate_)?iron_ore$/, raw_gold: /^(?:deepslate_)?gold_ore$/,
  coal: /^(?:deepslate_)?coal_ore$/, redstone: /^(?:lit_)?(?:deepslate_)?(?:lit_)?redstone_ore$/,
  diamond: /^(?:deepslate_)?diamond_ore$/, cobblestone: /^stone$/, sand: /^(?:red_)?sand$/,
  flint: /^gravel$/, obsidian: /^obsidian$/, soul_sand: /^soul_sand$/, nether_wart: /^nether_wart$/,
  log: require('./wood-names').TRUNK, string: /^web$/
}
// A block buried on every side is not a candidate: the dig needs a face in sight. Only stone had this check; a layer
// of gravel under the dirt north of the house (47 blocks, none with a face in sight) was tried 80 times in twelve
// minutes, each refused 「射程内の採掘面への視線が遮られているか、未取得です」 or with no safe stand, and the long trip
// to look elsewhere was cancelled at once as 「探していたものが見つかった」 (live 2026-12-05 10:29-10:42 JST, flint). Ore is
// another matter: the gathering digs its way to an ore in view through rock (dragon-early-quarry.js `approachOre`).
const NEEDS_FACE = new Set(['cobblestone', 'flint', 'sand'])
const MOBS = { string: 'spider', feather: 'chicken', phantom_membrane: 'phantom', slime_ball: 'slime', magma_cream: 'magma_cube', wool: 'sheep' }
const WOOD_SEARCH_STEPS = 7
const SIDES = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]
const exposedStone = (ctx, p) => SIDES.some(([x, y, z]) => sightPassable(ctx.getBlock(p.x + x, p.y + y, p.z + z)))
// A log buried on all six sides by solid ground cannot be seen or cleared,
// while leaves/vines blocking a log can be cleared with tree_access (user spec 2026-11-27).
const exposedLog = (ctx, p) => SIDES.some(([x, y, z]) => {
  const b = ctx.getBlock(p.x + x, p.y + y, p.z + z)
  return sightPassable(b) || isDryAccessPlant(b) || (b?.known === true && /^minecraft:[a-z0-9_]+_leaves$/.test(b.name ?? '') && !b.protected && !b.protectionSource && !b.extra?.length)
})

function findCells (ctx, test, radius = 12, height = 5) {
  const feet = ctx.getFeet()
  if (!feet) return []
  const out = [], x0 = Math.floor(feet.x), y0 = Math.floor(feet.y), z0 = Math.floor(feet.z)
  for (let dz = -radius; dz <= radius; dz++) for (let dx = -radius; dx <= radius; dx++) for (let dy = -height; dy <= height; dy++) {
    const x = x0 + dx, y = y0 + dy, z = z0 + dz, block = ctx.getBlock(x, y, z)
    if (block?.known && test(block, { x, y, z })) out.push({ x, y, z, distance: dx * dx + dy * dy + dz * dz })
  }
  return out.sort((a, b) => a.distance - b.distance)
}

// The blocks of a material in view that the gathering has not just failed to take (supply-cell-rest.js).
function inView (ctx, name) {
  const re = SOURCES[name]
  if (!re) return []
  const rested = cellRest(ctx.shared, ctx.runtime?.raw?.().dimension, { now: ctx.now, getBlock: ctx.getBlock })
  const taken = unavailable(ctx)
  return findCells(ctx, (b, p) => re.test(bare(b.name)) && !rested.resting(p) && !taken(b, p) &&
    (name === 'log' ? exposedLog(ctx, p) : name === 'obsidian' ? classifyObsidian(ctx.getBlock, p).eligible : !NEEDS_FACE.has(name) || exposedStone(ctx, p)))
}

// `avoid`: cells no hop of the walk ends in (the inside of the house, for wood: house/house-outdoors.js).
async function approach (ctx, target, avoid = null) {
  const feet = ctx.getFeet()
  if (!feet || ctx.cancelled()) return false
  if (Math.hypot(target.x + 0.5 - feet.x, target.y - feet.y, target.z + 0.5 - feet.z) <= 2.8) return true
  return ctx.hands.approach(target, 2.7, { avoid })
}

async function receivedWoodDestination (ctx, feet) {
  const origin = { x: Math.floor(feet.x), y: Math.floor(feet.y), z: Math.floor(feet.z) }
  const approached = cellRest(ctx.shared, 'overworld:wood-approach', { now: ctx.now, getBlock: ctx.getBlock })
  let destination = null, at = null, best = ROAM_M ** 2
  const taken = unavailable(ctx)
  for (let dx = -ROAM_M; dx <= ROAM_M; dx++) {
    if (ctx.cancelled()) return null
    for (let dz = -ROAM_M; dz <= ROAM_M; dz++) {
      const distance = dx * dx + dz * dz
      if (distance >= best || Math.max(Math.abs(dx), Math.abs(dz)) <= 12) continue
      const column = { x: origin.x + dx, y: 0, z: origin.z + dz }
      if (approached.resting(column)) continue
      for (let y = origin.y - 8; y <= origin.y + 8; y++) {
        const p = { ...column, y }, block = ctx.getBlock(p.x, p.y, p.z)
        // A log that hangs on a branch is not a tree to walk to (supply-roam.js `branchOnly`).
        if (block?.known !== true || !SOURCES.log.test(bare(block.name)) ||
            taken(block, p) || branchOnly(ctx, p)) continue
        destination = column
        at = y
        best = distance
        break
      }
    }
    await new Promise(resolve => setImmediate(resolve))
  }
  if (!destination || ctx.cancelled()) return null
  // The last branch check or a missing local planner may still redirect
  // the search. Only reserve this column when its route is actually tried.
  const reserve = target => target.x === destination.x && target.z === destination.z && !ctx.cancelled()
    ? approached.reserveMiss(destination) : null
  return { x: destination.x, y: at, z: destination.z, reserve }
}

// The dig-and-stack road to a received tree the long trip cannot bring nearer (supply-roam.js): to within sight of
// the gathering (collect looks 12 cells round the feet), outside the house.
function buildToWood (ctx) {
  const build = createBuildWalk({ hands: ctx.hands, getHouse: () => ctx.shared.playerHouse, log: ctx.log })
  return wood => build({ x: wood.x, y: wood.y, z: wood.z }, {
    done: cell => Math.max(Math.abs(cell.x - wood.x), Math.abs(cell.z - wood.z)) <= 8 && Math.abs(cell.y - wood.y) <= 5 &&
      !inside(ctx.shared.playerHouse?.origin, { x: cell.x + 0.5, y: cell.y, z: cell.z + 0.5 }),
    aborted: ctx.cancelled
  })
}

// Lava sources received while obsidian is wanted, kept across lives in the expedition's record (at most 16, one per
// 8 blocks). A source now received as anything else is dropped, and sites near a recent lava death are excluded.
function rememberLava (ctx, found) {
  const early = ctx.memory?.early
  if (!early) return []
  const now = (ctx.now ?? Date.now)()
  const deathSites = (early.lavaDeathSites ?? []).filter(d => now - d.at < 30 * 60000)
  if (early.lavaDeathSites) early.lavaDeathSites = deathSites
  const nearDeath = p => deathSites.some(d => Math.hypot(d.x - p.x, d.z - p.z) <= 32 && Math.abs(d.y - p.y) <= 16)
  const list = early.lavaSeen ??= []
  for (const p of found.slice(0, 8)) {
    if (nearDeath(p)) continue
    if (list.some(q => Math.hypot(q.x - p.x, q.y - p.y, q.z - p.z) <= 8)) continue
    list.push({ x: p.x, y: p.y, z: p.z })
    if (list.length > 16) list.shift()
  }
  for (let i = list.length - 1; i >= 0; i--) {
    if (nearDeath(list[i])) { list.splice(i, 1); continue }
    const b = ctx.getBlock(list[i].x, list[i].y, list[i].z)
    const above = ctx.getBlock(list[i].x, list[i].y + 1, list[i].z)
    if ((b?.known === true && !lake(b)) || (above?.known === true && above.boundingBox === 'block')) list.splice(i, 1)
  }
  return list
}

const groundHostile = mob => mob === 'spider' || mob === 'slime'
function huntDistance (actor, feet) {
  if (!feet) return Infinity
  const p = actor.position, above = feet.y + 1.62 - p.y
  const usual = actor.entityType === 'minecraft:sheep' ? 0.6 : 0.3
  const height = require('../combat/hunt-aim').huntAimHeight(actor.entityType, above, usual)
  return Math.hypot(p.x - feet.x, above - height, p.z - feet.z)
}
function mobCandidate (actor, mob, feet, tired) {
  const p = actor?.position
  if (!feet || !p || actor.positionKnown === false || actor.entityType !== full(mob) || actor.alive === false ||
      actor.baby || actor.isBaby || tired.resting(actor.runtimeId)) return false
  // A packet from a cave several floors below the player is not a reason
  // to end a surface search, or to attempt melee through solid ground.
  return !groundHostile(mob) || Math.abs(p.y - feet.y) <= 5
}

function mobInView (ctx, name) {
  const mob = MOBS[name]
  if (!mob) return false
  const feet = ctx.getFeet?.()
  const actors = ctx.operations?.perception?.entities?.() ?? []
  if (!feet || !actors.length) return false
  const tired = mobRest(ctx.shared ?? {}, { now: ctx.now })
  return actors.some(a => mobCandidate(a, mob, feet, tired))
}

async function receivedSourceDestination (ctx, resource, feet, { radius = ROAM_M, nearby = false } = {}) {
  const re = SOURCES[resource]
  if (!re) return null
  const origin = { x: Math.floor(feet.x), y: Math.floor(feet.y), z: Math.floor(feet.z) }
  const approached = cellRest(ctx.shared, `overworld:${resource}-approach`, { now: ctx.now, getBlock: ctx.getBlock })
  const rested = cellRest(ctx.shared, ctx.runtime?.raw?.().dimension ?? 'overworld', { now: ctx.now, getBlock: ctx.getBlock })
  const taken = unavailable(ctx)
  const minDy = resource === 'string' ? -32 : -12
  const maxDy = resource === 'string' ? 16 : 12
  const gravel = resource === 'flint' && require('./dragon-stone-cover').gravelAccess(ctx, { skip: taken, rested })
  let destination = null, at = null, best = radius ** 2
  const lavaBeside = p => SIDES.some(([dx, dy, dz]) => isLava(ctx.getBlock(p.x + dx, p.y + dy, p.z + dz)))
  for (let dx = -radius; dx <= radius; dx++) {
    if (ctx.cancelled()) return null
    for (let dz = -radius; dz <= radius; dz++) {
      const distance = dx * dx + dz * dz
      if (distance >= best || !nearby && Math.max(Math.abs(dx), Math.abs(dz)) <= 12) continue
      const column = { x: origin.x + dx, y: 0, z: origin.z + dz }
      if (!nearby && approached.resting(column)) continue
      for (let dy = maxDy; dy >= minDy; dy--) {
        const p = { x: column.x, y: origin.y + dy, z: column.z }, block = ctx.getBlock(p.x, p.y, p.z)
        if (block?.known !== true || !re.test(bare(block.name)) || rested.resting(p) || taken(block, p)) continue
        if (gravel ? !gravel(p) : NEEDS_FACE.has(resource) && !exposedStone(ctx, p)) continue
        if (lavaBeside(p)) continue
        destination = column
        at = p.y
        best = distance
        break
      }
    }
    await new Promise(resolve => setImmediate(resolve))
  }
  if (!destination || ctx.cancelled()) return null
  if (!nearby) approached.miss(destination, 0, 0)
  return { x: destination.x, y: at, z: destination.z }
}

async function explore (ctx, resource) {
  const feet = ctx.getFeet()
  if (!feet || ctx.cancelled()) return
  const state = ctx.memory?.early ?? ctx.shared
  const step = state.supplySearch ??= {}
  const overworld = ctx.runtime.raw().dimension === 'overworld'
  const wood = resource === 'log' && overworld
  // A cliff at departure used to disable the stop check for the whole
  // trip, even hundreds of blocks away. Look again outside that view,
  // but only at fresh stone with a dry collection stance.
  const visible = () => {
    if (resource === 'flint' && overworld) {
      const rested = cellRest(ctx.shared, 'overworld', { now: ctx.now, getBlock: ctx.getBlock })
      const usable = require('./dragon-stone-cover').gravelAccess(ctx, { skip: unavailable(ctx), rested })
      return findCells(ctx, (b, p) => b.name === 'minecraft:gravel' && usable(p), 7, 4).length > 0
    }
    if (resource !== 'cobblestone' || !overworld) return inView(ctx, resource).length > 0 || mobInView(ctx, resource)
    const here = ctx.getFeet()
    if (!here || Math.hypot(here.x - feet.x, here.z - feet.z) < 12) return false
    const skip = unavailable(ctx)
    const rested = cellRest(ctx.shared, 'overworld', { now: ctx.now, getBlock: ctx.getBlock })
    const stone = findCells(ctx, (b, p) => b.name === 'minecraft:stone' && b.natural !== false &&
      !b.extra?.length && !skip(b, p) && !rested.resting(p) && exposedStone(ctx, p), 5, 2)
    return stone.slice(0, 6).some(p => hasStoneStand(ctx, p, STONE_HEIGHTS, { forPickup: true }))
  }
  if (resource === 'flint' && await require('./stronghold/road-supply').searchAhead(ctx, resource, visible)) return
  const findSource = wood
    ? () => receivedWoodDestination(ctx, feet)
    : (overworld && SOURCES[resource] && !Object.hasOwn(DEPTH, resource) && resource !== 'cobblestone'
        ? () => receivedSourceDestination(ctx, resource, feet)
        : null)
  const buildTo = wood && typeof ctx.hands?.block === 'function' ? buildToWood(ctx) : null
  const shortKey = resource + ':shortWalks'
  // The widening search after short walks is only for what has a received-source finder (logs, webs, gravel...):
  // depth resources (ores) dig on from where they stand instead (dragon-mine-stuck-cell.test.js).
  // An animal has no block finder. A successful sequence of short
  // walks alone used to circle the same clearing indefinitely.
  const flockHome = resource === 'feather' && overworld && require('./stronghold/arrow-feathers').searchHome(ctx)
  const widen = wood || !!findSource || !!flockHome
  if (widen && (step[shortKey] ?? 0) >= WOOD_SEARCH_STEPS) {
    step[shortKey] = 0
    if (await roam(ctx, resource, step, feet, visible, { afterWalks: true, findWood: findSource, buildTo, flockHome })) return
  }
  const offset = Number(step[resource] ?? 0)
  const options = [[1, 0], [0, 1], [-1, 0], [0, -1]]
  const house = resource === 'log' ? enclosedHome(ctx)?.origin : null
  // The hops of a search walk do not end inside the house either (house/house-outdoors.js).
  const avoid = resource === 'log' ? indoors(ctx) : null
  // Spend multiple steps on one heading. A blocked route switches to another
  // heading rather than digging unknown ground or crossing an unseen gap.
  const targetKey = resource + ':roamTarget'
  const target = widen ? step[targetKey] : null
  const dx = target ? target.x - feet.x : 0, dz = target ? target.z - feet.z : 0
  const remaining = Math.hypot(dx, dz)
  const nearTarget = target && remaining > 8 && remaining <= 24
  if (target && !nearTarget) delete step[targetKey]
  const direction = nearTarget
    ? (Math.abs(dx) >= Math.abs(dz) ? [Math.sign(dx), 0] : [0, Math.sign(dz)])
    : options[Math.floor(offset / 7) % 4]
  for (const distance of [12, 8, 5, 3]) {
    if (nearTarget && distance > Math.max(Math.abs(dx), Math.abs(dz))) continue
    const x = Math.floor(feet.x) + direction[0] * distance, z = Math.floor(feet.z) + direction[1] * distance
    for (const dy of [0, 1, -1, 2, -2]) {
      const y = Math.floor(feet.y) + dy
      if (inside(house, { x: x + 0.5, y, z: z + 0.5 })) continue
      if (standable(ctx.getBlock, x, y, z) && noLavaNear(ctx.getBlock, { x, y, z }) && await ctx.hands.approach({ x, y, z }, 1.5, { avoid }) && !inside(house, ctx.getFeet())) {
        step[resource] = offset + 1
        step[resource + ':miss'] = 0
        if (widen) step[shortKey] = (step[shortKey] ?? 0) + 1
        ctx.goal?.reached?.('search:' + resource)
        return
      }
      if (ctx.cancelled()) return
    }
  }
  if (nearTarget) delete step[targetKey]
  step[resource] = (Math.floor(offset / 7) + 1) * 7
  // No heading had a place to walk to (a tunnel underground has none): the long trip goes instead (supply-roam.js).
  // Inside our own branch mine, climb out by its ladder first rather than pillar-climbing straight up to MAX_STEPS.
  const mining = require('./mining/mine-controller')
  if (mining.enabled(ctx) && insideMine(ctx, ctx.memory?.early?.mine?.branch)) {
    const exiting = await mining.beforeSurfaceSupply(ctx)
    if (exiting || ctx.cancelled()) return
  }
  await roam(ctx, resource, step, feet, visible, { findWood: findSource, buildTo, flockHome })
}

function protectedAt (origin, p) {
  // Keep the blueprint and immediate entryway intact even if the raw terrain
  // source has no attribution for a placed block.
  if (isWaterguardOrigin(origin)) {
    const local = localFeet(origin, { x: p.x + 0.5, y: p.y, z: p.z + 0.5 })
    return local.x >= -1 && local.x < 19 && local.z >= -1 && local.z < 18 && local.y >= -3 && local.y <= 9
  }
  return !!origin && p.x >= origin.x - 1 && p.x <= origin.x + 10 && p.z >= origin.z - 1 && p.z <= origin.z + 10 && p.y >= origin.y - 1 && p.y <= origin.y + 5
}

// Also the ground the house stands in (safety/house-protection.js `inYard`): not a source of stone, dirt or sand.
// One test per scan: the dimension and the house are read once, not for each of the thousands of cells a scan
// visits (`raw()` copies the whole server state; 2026-11-24 16:34 JST it was 400〜600ms stalls every 10 s).
function unavailable (ctx) {
  const overworld = ctx.runtime.raw().dimension === 'overworld'
  const house = ctx.shared.playerHouse, progress = ctx.memory?.early?.waterguard
  const origins = overworld ? [house?.origin, ...(house?.protectedOrigins ?? []), progress?.origin, progress?.previousHouse?.origin].filter(Boolean) : []
  // A supply trip can still use an old shaft and its storage rooms.
  // Build the exclusion list once, including any temporary fetch copy.
  const mine = ctx.memory?.early?.mine
  const shafts = overworld ? [mine?.branch, ...(mine?.sites ?? []), ctx.shared.mineFetch?.mine]
    .map(site => shaftBox(site?.plan?.shaft)).filter(Boolean) : []
  return (block, position) => block.protected || !!block.protectionSource ||
    origins.some(origin => protectedAt(origin, position) || inYard(origin, position, block)) || shafts.some(box => inBox(box, position))
}

// The branch mine's shaft, its ladder's wall and the rock one round them: not a source of stone. Live 2026-12-05
// 04:43-06:06 JST the cobblestone gathering took the stone round the shaft top again and again (32 lines of
// 「stone (15361, 73, 11502) を掘れなかった…」 and the like); at 06:06 the wall of rung Y73 (15361,73,11501) was gone,
// the rung with it, and the Bot held on the ladder at Y72 under the gap.
const SHAFT_MARGIN = 1
function shaftBox (shaft) {
  const cells = [...(Array.isArray(shaft?.columns) ? shaft.columns : []), shaft?.ladder, shaft?.ladder?.support].filter(p => p && Number.isSafeInteger(p.x) && Number.isSafeInteger(p.z))
  if (!cells.length || !Number.isSafeInteger(shaft.topY) || !Number.isSafeInteger(shaft.bottomY)) return null
  const xs = cells.map(p => p.x), zs = cells.map(p => p.z)
  return { x0: Math.min(...xs) - SHAFT_MARGIN, x1: Math.max(...xs) + SHAFT_MARGIN, z0: Math.min(...zs) - SHAFT_MARGIN, z1: Math.max(...zs) + SHAFT_MARGIN, y0: shaft.bottomY - 1, y1: shaft.topY + 2 }
}
const inBox = (box, p) => !!box && p.x >= box.x0 && p.x <= box.x1 && p.z >= box.z0 && p.z <= box.z1 && p.y >= box.y0 && p.y <= box.y1

async function collect (ctx, name, { siftBatch = 1, localOnly = false, actorId = null } = {}) {
  const mining = require('./mining/mine-controller')
  // Bounded construction-stone requests are owned by dragon-supplies.
  // Its fallback here supplies tools/shaft/vein repairs from the surface;
  // entering the same mine again would recursively request that repair.
  if (name !== 'cobblestone' && mining.enabled(ctx) && ctx.runtime.raw().dimension === 'overworld' && mining.MINERALS.has(name)) return mining.requestMine(ctx, { resource: name, targetHeld: Math.max(1, require('./dragon-supply-kit').count(name, ctx.runtime.inventory()?.items ?? []) + 1) })
  const house = name === 'log' ? enclosedHome(ctx) : null
  // Nearby tree targets are visible in the terrain cache from inside the house, but an approach within range can
  // still end behind its wall: out by the door first (house/leave-home.js).
  if (house && !await leaveHome(ctx, house) || ctx.cancelled()) return
  if (name === 'cobblestone' && ctx.runtime.raw().dimension === 'overworld' && await pickUpStone(ctx)) return
  // Surface stone from inside the finished base: every stand outside its walls was asked of the dig-and-build walk,
  // which may not dig the base and found no way out (NO_BUILD_ROUTE, about 250 cells, thirty times in eight minutes,
  // live 2026-12-05 03:42-03:50 JST, cobblestone 0/24). Out by the door first, as for the trees above.
  const stoneHouse = name === 'cobblestone' && ctx.runtime.raw().dimension === 'overworld' ? enclosedHome(ctx) : null
  if (stoneHouse && !await leaveHome(ctx, stoneHouse) || ctx.cancelled()) return
  // The gravel carried is set down and dug again for flint before more is looked for (flint-sift.js), outside the house:
  // inside it no cell beside the feet was taken, and the gathering went on at gravel out of reach for twenty minutes
  // (live 2026-12-05 11:00-11:20 JST, gravel 24, 「arrow 16/32 ← flint 0/1」).
  const siftHouse = name === 'flint' && ctx.runtime.raw().dimension === 'overworld' && (ctx.runtime.inventory()?.items ?? []).some(i => i?.name === 'minecraft:gravel' && i.count > 0) ? enclosedHome(ctx) : null
  if (siftHouse && !await leaveHome(ctx, siftHouse) || ctx.cancelled()) return
  if (name === 'flint') {
    const { pickUpSupply, seekFlintDrops } = require('./supply-drops')
    if (ctx.runtime.raw().dimension === 'overworld' && await pickUpSupply(ctx, 'flint')) return
    if (await require('./flint-sift').siftFlint(ctx, { batch: siftBatch, inside: p => inside(ctx.shared.playerHouse?.origin, { x: p.x + 0.5, y: p.y, z: p.z + 0.5 }) })) return
    const bag = ctx.runtime.inventory()
    if (ctx.cancelled() || ctx.shared.inventoryUncertain || bag?.known !== true || bag.uncertain || ctx.runtime.combatOwns?.()) return
    if (ctx.runtime.raw().dimension === 'overworld' && await pickUpSupply(ctx, 'gravel')) return
    if (ctx.cancelled() || ctx.shared.inventoryUncertain || ctx.runtime.combatOwns?.()) return
    if (!localOnly && !bag.items?.some(i => i?.name === 'minecraft:gravel' && i.count > 0) &&
        await seekFlintDrops(ctx, () => inView(ctx, name).length > 0)) return
  }
  // Logs already lying on the ground near the Bot come first (tree-drops.js).
  if (name === 'log' && ctx.runtime.raw().dimension === 'overworld' && await require('./tree-drops').pickLooseLogs(ctx)) return
  const re = SOURCES[name]
  const mob = MOBS[name]
  // A place where the count has not risen for minutes is left for another (gather-spent-place.js).
  if (!localOnly && re && !mob && name !== 'obsidian' && ctx.runtime.raw().dimension === 'overworld' && typeof ctx.travelTo === 'function') {
    const trip = require('./gather-spent-place').spentPlace(ctx.shared, name, ctx.runtime.inventory()?.items, ctx.getFeet(), (ctx.now ?? Date.now)())
    if (trip) {
      if (name === 'flint' && await require('./stronghold/road-supply').searchAhead(ctx, name, () => inView(ctx, name).length > 0)) return
      ctx.log?.(`プレイヤーモード: ここでは ${name} が ${trip.minutes} 分増えないため（${trip.have} 個）、${Math.round(require('./gather-spent-place').SPENT_TRIP_M)}m 離れた (${trip.destination.x}, ${trip.destination.z}) へ移って探します`)
      // This is a search area, not an exact workstation. A source in the
      // new area or a nearby search origin hands control back to collect;
      // neither condition counts as obtaining the material.
      const rescan = () => {
        const at = ctx.getFeet()
        if (!at || ctx.cancelled()) return false
        if (Math.hypot(at.x - trip.destination.x, at.z - trip.destination.z) <= 15) return true
        return !require('./gather-spent-place').knownSpent(ctx.shared, name, at, (ctx.now ?? Date.now)()) &&
          inView(ctx, name).length > 0
      }
      try { await ctx.travelTo({ destination: trip.destination }, { aborted: ctx.cancelled, until: rescan }) } catch {}
      return
    }
  }
  if (mob) {
    const actors = ctx.operations.perception.entities() ?? []
    if (name === 'wool' && await require('./wool-stock').pickUpWool(ctx, actors)) return
    const feet = ctx.getFeet()
    // An animal the walk could not get to three times rests for five minutes: the others, or the search for another
    // place, get their turn (supply-mob-rest.js).
    const tired = mobRest(ctx.shared, { now: ctx.now })
    const found = actors.filter(a => (actorId == null || a.runtimeId === actorId) && mobCandidate(a, mob, feet, tired))
      .sort((a, b) => Math.hypot(a.position.x - feet.x, a.position.z - feet.z) - Math.hypot(b.position.x - feet.x, b.position.z - feet.z))[0]
    if (found) {
      // The hunt strikes only from close by and refuses from farther (「対象が安全な近接範囲2.8ブロックの外にいます」): asked
      // from where the animal was first seen it threw on every look and the step never came to the walk below (live
      // 2026-11-30 04:35-04:39 JST, a sheep, STEP_THREW for four minutes). The walk first, and a refusal is one miss.
      const animal = mob === 'chicken' || mob === 'sheep'
      if (animal ? huntDistance(found, feet) > 2.8 : groundHostile(mob) && Math.hypot(found.position.x - feet.x, found.position.y - 1.62 - feet.y, found.position.z - feet.z) > 2.8) {
        const far = () => { const at = ctx.getFeet(); return at ? Math.hypot(found.position.x - at.x, found.position.z - at.z) : Infinity }
        const before = far()
        let went = false
        try {
          if (await leaveHome(ctx) && !ctx.cancelled()) went = await ctx.hands.approach(found.position, 2.2)
        } catch { went = false }
        // The walk only measures feet-to-feet distance. A short hop can
        // report arrival above a bird but leave the eye out of reach.
        if (animal && huntDistance(found, ctx.getFeet()) > 2.8) went = false
        if (!localOnly && mob === 'chicken' && !went && far() > before - 1 &&
            await require('./stronghold/arrow-feathers').detour(ctx, found)) return
        if (!ctx.cancelled() && !went && far() > before - 1 && tired.miss(found.runtimeId)) ctx.log?.(`プレイヤーモード: ${mob} (${Math.floor(found.position.x)}, ${Math.floor(found.position.y)}, ${Math.floor(found.position.z)}) へ歩いて近づけないため、しばらくほかを探します`)
        return
      }
      if (animal) {
        try { await ctx.operations.combat.hunt(found.runtimeId) } catch (error) {
          if (!ctx.cancelled() && !ctx.runtime.combatOwns?.()) tired.miss(found.runtimeId)
          ctx.log?.(`プレイヤーモード: ${mob} を狩れませんでした（${String(error?.message ?? error).slice(0, 80)}）`)
          return
        }
      }
      else if (groundHostile(mob)) {
        try { await ctx.operations.combat.engage(found.runtimeId, { signal: ctx.signal }) } catch (error) {
          if (!ctx.cancelled() && tired.miss(found.runtimeId)) ctx.log?.(`プレイヤーモード: ${mob} に攻撃が届かないため別の対象を探します（${String(error?.message ?? error).slice(0, 80)}）`)
          return
        }
      }
      else await ctx.runtime.expeditionStrike(found, 'bow', { signal: ctx.signal })
      if (!ctx.cancelled()) {
        const dropCell = { x: Math.floor(found.position.x), y: Math.floor(found.position.y), z: Math.floor(found.position.z) }
        if (noLavaNear(ctx.getBlock, dropCell)) await approach(ctx, found.position)
      }
      return
    }
  }
  const oreSearch = Object.hasOwn(DEPTH, name) && ctx.runtime.raw().dimension === 'overworld'
  if (name === 'obsidian' && ctx.memory.early?.mine?.pond && await coolLava(ctx, [])) return
  const cooling = name === 'obsidian' && oreSearch ? coolingSurvey(ctx) : null
  if (name === 'obsidian' && ctx.runtime.raw().dimension === 'overworld') {
    const rested = cellRest(ctx.shared, ctx.runtime.raw().dimension, { now: ctx.now, getBlock: ctx.getBlock })
    if (await collectObsidian(ctx, { rested, skip: unavailable(ctx), cooling })) return
  } else if (re) {
    // A block that was tried and not taken rests (supply-cell-rest.js): the next nearest ones get their turn.
    const rested = cellRest(ctx.shared, ctx.runtime.raw().dimension, { now: ctx.now, getBlock: ctx.getBlock })
    const far = cell => { const feet = ctx.getFeet(); return feet ? Math.hypot(cell.x + 0.5 - feet.x, cell.y - feet.y, cell.z + 0.5 - feet.z) : Infinity }
    const skip = unavailable(ctx)
    // Cobblestone is quarried sideways, not down a stair of its own making (stone-depth.js).
    const floor = name === 'cobblestone' && ctx.runtime.raw().dimension === 'overworld' ? stoneFloor(ctx) : -Infinity
    const cells = findCells(ctx, (b, p) => re.test(bare(b.name)) && !skip(b, p) && p.y >= floor &&
      !rested.resting(p) && (name === 'log' ? exposedLog(ctx, p) : !NEEDS_FACE.has(name) || exposedStone(ctx, p)))
    // A stone is one of the six only with a place to take it from (dragon-stone-cover.js `stoneStands`): the nearest
    // STONE_LOOK stones are asked, so a cliff face of six does not send the Bot on a trip.
    // …and a walk to that place: the cells walked to from the feet. From a cell with no walk at all (a ledge, a pillar)
    // every place counts, as before.
    let reach = null
    // Gravel and sand too: a face open to the side (a cliff, a crater wall) is not one in sight from where a walk ends.
    // The gathering took gravel by an open side, walked within 2.7 m, and each dig was refused 「射程内の採掘面への視線が
    // 遮られているか、未取得です」 (24 times in ten minutes, flint 0/5, arrows held at 15/32, live 2026-12-08 02:20-02:31
    // JST). Only blocks with a stand whose eye sees a face are taken, and the walk goes to that stand.
    const faced = NEEDS_FACE.has(name) && name !== 'cobblestone'
    if (name === 'cobblestone' || faced) { const feet = ctx.getFeet(), cells = feet ? walkableCells({ ...feet, y: feet.y + 1.62 }, ctx.getBlock, ctx.runtime.host?.()?.world?.revision?.()) : null; reach = cells?.size > 1 ? cells : null }
    const pickup = { forPickup: true, reach, gravel: name === 'flint' }
    const shallow = name === 'cobblestone' && Number.isFinite(floor)
    const batch = ctx.memory?.early?.waterguard?.materialRequest
    const preferSteps = shallow && (ctx.shared.stoneSteps || ctx.mineSupplyWork || (batch?.name === 'cobblestone' && batch.target - (batch.held ?? 0) >= 16))
    if (preferSteps && await require('./stone-steps').stoneSteps(ctx, { skip, reach, floor })) return
    if (ctx.cancelled()) return
    const takeable = p => canCollectBrokenStone(ctx.getBlock, p, ctx.getFeet(), pickup.gravel) && ctx.hands.canMine(p) || hasStoneStand(ctx, p, STONE_HEIGHTS, pickup)
    const seeable = p => ctx.hands.canMine(p) || hasStoneStand(ctx, p, STONE_HEIGHTS, { reach })
    const six = []
    if (name === 'cobblestone' || faced) { for (const p of cells.slice(0, STONE_LOOK)) { if ((faced && !pickup.gravel ? seeable : takeable)(p)) six.push(p); if (six.length >= 6) break } } else six.push(...cells.slice(0, 6))
    for (const seen of six) {
      // A log is taken as the first of its tree (dragon-tree.js): the lowest one standing, walked to at the trunk's
      // foot (the nearest stand at the height of a log in the crown is on the leaves).
      const trunk = name === 'log' && ctx.runtime.raw().dimension === 'overworld' ? treeAt(ctx.getBlock, seen, skip) : null
      const cell = trunk?.find(p => !rested.resting(p) && exposedLog(ctx, p)) ?? seen
      // A cluster of logs with no trunk under it (a branch over leaves, live 2026-11-28 by the house) is passed over as a new tree.
      if (name === 'log' && !trunk?.some(p => !branchOnly(ctx, p)) && branchOnly(ctx, cell)) continue
      const block = ctx.getBlock(cell.x, cell.y, cell.z)
      // End portal frames are not candidates. Obsidian already in a lit frame
      // is never part of the collection route.
      if (name === 'obsidian' && [[1,0,0],[-1,0,0],[0,1,0],[0,-1,0],[0,0,1],[0,0,-1]].some(([x,y,z]) => /^(?:minecraft:)(?:nether_)?portal$/.test(ctx.getBlock(cell.x+x,cell.y+y,cell.z+z)?.name ?? ''))) continue
      const target = { x: cell.x, y: cell.y, z: cell.z }
      // The pickaxe for this block: the lowest tier that mines it (dig-tool.js), so the better one is kept for
      // what needs it. With none chosen: the best working one, as before.
      const picked = ['raw_iron','raw_gold','redstone','coal','diamond','obsidian','cobblestone'].includes(name)
      const hold = async () => {
        const items = ctx.runtime.inventory().items, minTier = name === 'obsidian' ? 4 : 1
        const tool = digTool(items, block.name, ctx.runtime.raw().heldItem) ?? items.filter(i => workingPickTier(i) >= minTier).sort((a, b) => workingPickTier(b) - workingPickTier(a) || (b.durabilityRemaining ?? 0) - (a.durabilityRemaining ?? 0))[0]
        const equipFn = typeof ctx.operations?.inventory?.equipForMining === 'function' ? ctx.operations.inventory.equipForMining : ctx.operations?.inventory?.equip
        if (tool && typeof equipFn === 'function') await equipFn(tool.slot)
        return !!tool
      }
      if (picked && !await hold()) return
      if (name === 'sand') Object.assign(target, { accessPreparation: 'house_sand', expectedName: block.name })
      if (['flint', 'obsidian', 'string'].includes(name)) Object.assign(target, { accessPreparation: 'quarry', expectedName: block.name, expectedRuntimeId: block.runtimeId, ...(name === 'obsidian' ? { requiredTool: { kind:'pickaxe',tier:4,reserve:1 } } : {}) })
      if (['nether_wart','soul_sand'].includes(name)) Object.assign(target,{accessPreparation:'nether_ingredient',expectedName:block.name})
      if (ctx.cancelled()) return
      const before = far(cell)
      const left = () => {
        if (ctx.cancelled() || !rested.miss(cell, before, far(cell))) return
        ctx.log?.(`プレイヤーモード: ${bare(block.name)} (${cell.x}, ${cell.y}, ${cell.z}) を掘れなかったため、しばらくほかを先に試します${ctx.hands.reason?.(target) ? `（${String(ctx.hands.reason(target)).slice(0, 60)}）` : ''}`)
      }
      if (name === 'cobblestone' || pickup.gravel) {
        const ready = () => canCollectBrokenStone(ctx.getBlock, target, ctx.getFeet(), pickup.gravel) && ctx.hands.canMine(target)
        if (!ready()) await walkStoneStand(ctx, target, ready, STONE_HEIGHTS, pickup)
        if (!ready()) { left(); continue }
      } else {
        const reached = await approach(ctx, trunk ? { x: target.x, y: trunk[0].y, z: target.z } : target, house ? indoors(ctx) : null)
        // No walk to the trunk's foot: the dig-and-stack road to a cell beside it (tree-road.js), once a trunk.
        if (trunk && !reached && !ctx.cancelled() && !ctx.hands.canMine(target)) {
          await require('./tree-road').trunkRoad(ctx, trunk[0], { outside: cell => !inside(ctx.shared.playerHouse?.origin, { x: cell.x + 0.5, y: cell.y, z: cell.z + 0.5 }) })
          if (ctx.cancelled()) return
        }
        if (faced && !ctx.cancelled() && !ctx.hands.canMine(target)) await walkStoneStand(ctx, target, () => ctx.hands.canMine(target), STONE_HEIGHTS, { reach })
      }
      if (ctx.cancelled()) return
      if (!ctx.hands.canMine(target)) {
        if (name === 'log') {
          await clearTreeAccess(ctx, target)
          if (ctx.cancelled()) return
          // A log left overhead with the trunk under it gone (its lowest log beside water and refused, the ones between
          // cut before) is seen from right under it, not from beside the trunk's foot where the crown's leaves stand in
          // the line: 「oak_log (15325, 78, 11537) を掘れなかったため…視線が遮られている」 at 14:06, 16:58 and 22:07 JST
          // (user: 「視線が遮られてるものを掘ろうとしてるってこと？」). The Bot steps under it and looks again.
          if (!ctx.hands.canMine(target)) {
            const below = underLog(ctx.getBlock, target)
            if (below && await ctx.hands.walk(below) && !ctx.cancelled()) await clearTreeAccess(ctx, target)
            if (ctx.cancelled()) return
          }
          // A trunk foot buried on two sides and wrapped in vines on the others, under a closed crown, shows no face
          // from the walk's end and no plant on the ray is in reach (live 2026-12-04 22:18-22:30 JST, oak
          // (15356, 77-81, 11501): 「射程内の採掘面への視線が遮られている」 15 times, the Bot on the canopy at y 83-90).
          // The Bot walks to a place where the log or a vine/leaf against it shows a face, then clears and looks again.
          if (!ctx.hands.canMine(target) && await walkTreeAccess(ctx, target) && !ctx.cancelled()) await clearTreeAccess(ctx, target)
          if (ctx.cancelled()) return
        }
        if (!ctx.hands.canMine(target)) {
          if (!oreSearch || !await approachOre(ctx, target) || ctx.cancelled()) { left(); continue }
          // Tunneling may have equipped another pick. Restore the proper tool
          // before checking the ore's live face and tool requirement again.
          if (picked) await hold()
          if (!ctx.hands.canMine(target)) { left(); continue }
        }
      }
      // With its first log mined the tree is the work until it is down (dragon-tree.js).
      const mined = await ctx.hands.mine(target)
      if (mined && trunk) {
        beginTree(ctx, trunk)
        const search = (ctx.memory?.early ?? ctx.shared).supplySearch
        if (search) {
          delete search['log:shortWalks']
          delete search['log:roamOrigin']
          delete search['log:roamTarget']
          delete search['log:roam']
        }
      }
      if (mined && !ctx.cancelled()) {
        if (standable(ctx.getBlock, target.x, target.y, target.z) && noLavaNear(ctx.getBlock, target)) await ctx.walk({ x: target.x + 0.5, y: target.y, z: target.z + 0.5 })
        return
      }
      left()
    }
    if ((name === 'cobblestone' || name === 'flint') && ctx.runtime.raw().dimension === 'overworld' &&
        await uncoverStone(ctx, { findCells, rested, skip, floor, gravel: name === 'flint' })) return
    if (shallow && !preferSteps && !six.length && await require('./stone-steps').stoneSteps(ctx, { skip, reach, floor })) return
    // Stone in view and no walk to any of it: the dig-and-build way to the nearest place a stone is taken from,
    // before a trip elsewhere. A stone it does not lead to rests like one that was not taken.
    if (name === 'cobblestone' && !six.length && typeof ctx.hands?.block === 'function') {
      for (const p of cells.slice(0, STONE_LOOK)) {
        const stand = stoneStands(ctx, p, STONE_HEIGHTS, { forPickup: true }).next().value
        if (!stand) continue
        const at = { x: Math.floor(stand.x), y: Math.floor(stand.y), z: Math.floor(stand.z) }
        ctx.log?.(`プレイヤーモード: 見えている石へ歩く道がないため、掘る・積む道で石 (${p.x}, ${p.y}, ${p.z}) の前へ向かいます`)
        const build = createBuildWalk({ hands: ctx.hands, getHouse: () => ctx.shared.playerHouse, log: ctx.log })
        let went = null
        try { went = await build(at, { done: cell => cell.x === at.x && cell.y === at.y && cell.z === at.z, aborted: ctx.cancelled }) } catch { went = null }
        if (ctx.cancelled() || went?.ok === true) return
        rested.miss(p, 0, 0)
        break
      }
    }
  }
  if (oreSearch) {
    // Lava received beyond the near look is cooled before more of the mine is dug: down at its level the branches were
    // dug past a recorded lava pool 26 blocks off (live 2026-12-05 18:13-18:19 JST, lava (15372,-55,11632)).
    if (name === 'obsidian') {
      const found = cooling.sources()
      const seen = rememberLava(ctx, found)
      if (await coolLava(ctx, found, cooling.safe)) return
      // The bucket is filled before the trip down to lava, not after a basin is chosen there: the Bot went down with an
      // empty bucket and the climbs and trips between the lava and the surface took the time (live 2026-12-06
      // 02:12-02:34 JST). Five tries in ten minutes, then the trip goes on without it.
      const carried = name => ctx.runtime.inventory().items.some(i => i.name === 'minecraft:' + name && i.count > 0)
      if (!found.length && !carried('water_bucket') && carried('bucket') && typeof ctx.supplies?.acquire === 'function') {
        const at = (ctx.now ?? Date.now)(), first = ctx.memory.early.waterFirst ??= { count: 0, at: 0 }
        if (at - first.at > 10 * 60000) first.count = 0
        // The walks to the water count as tries too: four of the five were spent on the way, the first scoop missed beside
        // the water and the Bot went down with an empty bucket (live 2026-12-31 17:24-17:27 JST, water (5,62,93)). Seven
        // more with a water source received in reach.
        const waterNear = () => findCells(ctx, b => /^minecraft:(?:flowing_)?water$/.test(b.name ?? '') &&
          (b.properties?.liquid_depth?.value ?? b.properties?.liquid_depth) === 0, 16, 8).length > 0
        if (first.count < 5 || first.count < 12 && waterNear()) {
          first.count++; first.at = at
          if (first.count === 1) ctx.log?.('プレイヤーモード: 黒曜石のため、溶岩へ向かう前にバケツへ水を汲みます')
          await ctx.supplies.acquire('water_bucket', 1)
          return
        }
      }
      // No lava in reach: down the mine's shaft to its deepest layer, at lava level, before digging stairs here.
      if (!found.length) {
        const mining = require('./mining/mine-controller')
        if (mining.enabled(ctx) && await mining.descendMine(ctx, { why: 'obsidian' })) return
      }
      // Lava seen before and far off: the Bot goes over it and digs down there, rather than down where it stands. The
      // descents went down and came back up three times with no lava found (live 2026-12-05 17:59, 18:46, 19:44 JST).
      const feet = ctx.getFeet()
      // A lava under a lake is not gone over: the trips ended swimming, one source after another, and nothing was dug
      // down from the water (live 2026-12-06 02:44-02:53 JST, lava (15408,-60,11574) and others under the lake at y 62).
      const underWater = p => { for (let y = 40; y <= 100; y++) { const b = ctx.getBlock(p.x, y, p.z); if (b?.known === true && /^minecraft:(?:flowing_)?water$/.test(b.name ?? '')) return true } return false }
      const now = (ctx.now ?? Date.now)()
      const badLava = (ctx.memory.early.mine?.badLava ?? []).filter(p => p.until > now)
      const deathSites = (ctx.memory.early.lavaDeathSites ?? []).filter(d => now - d.at < 30 * 60000)
      const lavaAvoided = p =>
        badLava.some(b => Math.hypot(b.x - p.x, b.z - p.z) <= 16 && Math.abs(b.y - p.y) <= 8) ||
        deathSites.some(d => Math.hypot(d.x - p.x, d.z - p.z) <= 32 && Math.abs(d.y - p.y) <= 16) ||
        belowLavaSuppressed(ctx, p)
      const far = !found.length && feet && seen
        .filter(p => Math.hypot(p.x + 0.5 - feet.x, p.z + 0.5 - feet.z) > 24 && !underWater(p) && !lavaAvoided(p) && cooling.safe(p))
        .sort((a, b) => Math.hypot(a.x - feet.x, a.z - feet.z) - Math.hypot(b.x - feet.x, b.z - feet.z))[0]
      if (far && feet.y < 0 && far.y < 0 && await searchMine(ctx, name, { toward: far, cooling })) return
      // Over a seen lava already: the way down starts here. Each arrival took the next one just beyond 24 m instead, and
      // three were visited in a minute with nothing dug (live 2027-01-01 00:29:16-00:30:12 JST).
      const under = !found.length && feet && feet.y >= 0 && seen
        .filter(p => p.y < 0 && Math.hypot(p.x + 0.5 - feet.x, p.z + 0.5 - feet.z) <= 24 && !underWater(p) && !lavaAvoided(p) && cooling.safe(p))
        .sort((a, b) => Math.hypot(a.x - feet.x, a.z - feet.z) - Math.hypot(b.x - feet.x, b.z - feet.z))[0]
      if (under && await searchMine(ctx, name, { toward: under, cooling, above: true })) return
      if (far && typeof ctx.travelTo === 'function') {
        const key = `${far.x},${far.y},${far.z}`
        const tries = ctx.memory.early.lavaTrips ??= {}
        if ((tries[key] ?? 0) < 3) {
          if (mining.enabled(ctx) && insideMine(ctx, ctx.memory?.early?.mine?.branch)) {
            const exiting = await mining.beforeSurfaceSupply(ctx)
            if (exiting || ctx.cancelled()) return
          }
          tries[key] = (tries[key] ?? 0) + 1
          ctx.log?.(`プレイヤーモード: 前に見た溶岩 (${far.x}, ${far.y}, ${far.z}) の上へ向かい、そこから下ります（${tries[key]} 回目）`)
          try { await ctx.travelTo({ destination: { x: far.x, z: far.z } }, { aborted: ctx.cancelled }) } catch {}
          return
        }
      }
    }
    if (await searchMine(ctx, name, { cooling })) return
    // A place the mine's search has given up on twice within ten minutes is left by a long trip, not by the short
    // walks of the search for another place: those ended five steps off, the search gave up again there and the walk
    // came back, every few seconds (live 2026-12-05 20:00-20:03 JST, (15329,10,11444) by a pool, 29 times).
    const feet = ctx.getFeet()
    if (name === 'obsidian' && feet && typeof ctx.travelTo === 'function' && ctx.runtime.raw().dimension === 'overworld') {
      const at = (ctx.now ?? Date.now)()
      const state = ctx.memory.early.mine ??= {}
      const gaveUp = (state.gaveUp ?? []).filter(p => at - p.at < 10 * 60000)
      const here = gaveUp.filter(p => Math.hypot(p.x - feet.x, p.z - feet.z) <= 16)
      gaveUp.push({ x: Math.floor(feet.x), z: Math.floor(feet.z), at })
      state.gaveUp = gaveUp.slice(-12)
      if (here.length >= 1 && !(state.leaveBlockedUntil > at)) {
        if (mining.enabled(ctx) && insideMine(ctx, ctx.memory?.early?.mine?.branch)) {
          const exiting = await mining.beforeSurfaceSupply(ctx)
          if (exiting || ctx.cancelled()) return
        }
        const turn = state.leaveTurn = ((state.leaveTurn ?? 0) + 1) % 4
        const [dx, dz] = [[1, 0], [0, 1], [-1, 0], [0, -1]][turn]
        const destination = { x: Math.floor(feet.x) + dx * 64, z: Math.floor(feet.z) + dz * 64 }
        state.gaveUp = []
        ctx.log?.(`プレイヤーモード: ここ (${Math.floor(feet.x)}, ${Math.floor(feet.y)}, ${Math.floor(feet.z)}) のまわりでは ${name} を探して掘り進めないため、64m 離れた (${destination.x}, ${destination.z}) へ移ってから探します`)
        try { await ctx.travelTo({ destination }, { aborted: ctx.cancelled }) } catch {}
        // A trip that did not leave (trapped beside lava, every trip refused) is not started again for five minutes:
        // it was started and refused several times a second (live 2026-12-05 21:28-21:45 JST).
        const after = ctx.getFeet()
        if (after && Math.hypot(after.x - feet.x, after.z - feet.z) < 2) state.leaveBlockedUntil = at + 5 * 60000
        return
      }
    }
  }
  // A remote search is expensive, especially on the first unarmoured
  // days. Give a usable load back to the builder at the exhausted face.
  const wg = ctx.memory?.early?.waterguard, order = wg?.materialRequest
  if (name === 'cobblestone' && ctx.shared.expeditionStarterOnly && wg?.starter && !wg.starter.ready &&
    order?.name === name && order.active && !ctx.shared.inventoryUncertain && !ctx.cancelled()) {
    const bag = ctx.runtime.inventory()
    const held = bag?.known === true && !bag.uncertain && require('./dragon-supply-kit').count(name, bag.items)
    if (held >= Math.max(8, order.target / 2)) {
      order.localExhaustedAtCount = held
      return
    }
  }
  if (!localOnly) await explore(ctx, name)
}
// The places from which a log, or a dry vine/leaf against it, shows a face (the stone stands of dragon-stone-cover.js,
// asked for each of them): at most three walks, the first one after which something is minable ends the search.
const TREE_ACCESS_HEIGHTS = [0, 1, -1, 2, -2]
async function walkTreeAccess (ctx, target) {
  const read = p => { const block = ctx.getBlock(p.x, p.y, p.z); return block ? { ...block, position: { x: p.x, y: p.y, z: p.z } } : block }
  const plants = [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0], [0, -1, 0]]
    .map(([dx, dy, dz]) => read({ x: target.x + dx, y: target.y + dy, z: target.z + dz }))
    .filter(block => safeAccessPlant(block, read, { allowLeaves: true }))
  const ready = () => ctx.hands.canMine(target) || plants.some(plant => ctx.hands.canMine({ ...plant.position, accessPreparation: 'tree_access', expectedName: plant.name }))
  if (ready()) return true
  let walks = 0
  for (const goal of [target, ...plants.map(plant => plant.position)]) {
    for (const feet of stoneStands(ctx, goal, TREE_ACCESS_HEIGHTS)) {
      if (ctx.cancelled() || walks >= 3) return false
      walks++
      if (await ctx.hands.walk(feet) && ready()) return true
      break
    }
  }
  return false
}

const FALLING_ABOVE = /(?:sand$|gravel$|concrete_powder$|anvil$|pointed_dripstone|bubble_column)/

function safeDiamondOre (getBlock, cell) {
  for (const [dx, dy, dz] of SIDES) {
    const n = getBlock(cell.x + dx, cell.y + dy, cell.z + dz)
    if (n?.known !== true || isFluid(n)) return false
    if (dy === 1 && FALLING_ABOVE.test(bare(n.name))) return false
  }
  return true
}

// When already deep underground outside the saved mine (e.g. after a diamond pickaxe breaks in a deep cave),
// mine a directly reachable, strictly lava-free diamond ore nearby before climbing to the surface.
async function collectSafeNearbyDiamond (ctx) {
  if (ctx.cancelled?.() || ctx.runtime?.raw?.()?.dimension !== 'overworld') return false
  const feet = ctx.getFeet?.()
  if (!feet || feet.y > 16 || typeof ctx.getBlock !== 'function' || typeof ctx.hands?.canMine !== 'function' || typeof ctx.hands?.mine !== 'function') return false
  const items = ctx.runtime?.inventory?.()?.items ?? []
  const pick = items
    .filter(item => workingPickTier(item) >= 3)
    .sort((a, b) => workingPickTier(b) - workingPickTier(a) || (b.durabilityRemaining ?? 0) - (a.durabilityRemaining ?? 0))[0]
  if (!pick) return false
  const rested = cellRest(ctx.shared, 'overworld', { now: ctx.now, getBlock: ctx.getBlock })
  const taken = unavailable(ctx)
  const ores = findCells(ctx, (b, p) => SOURCES.diamond.test(bare(b.name)) && !rested.resting(p) && !taken(b, p) && safeDiamondOre(ctx.getBlock, p), 10, 4).slice(0, 4)
  if (!ores.length) return false
  const equipFn = typeof ctx.operations?.inventory?.equipForMining === 'function'
    ? ctx.operations.inventory.equipForMining
    : ctx.operations?.inventory?.equip
  const cellOf = p => ({ x: Math.floor(p.x), y: Math.floor(p.y + 0.05), z: Math.floor(p.z) })
  for (const ore of ores) {
    if (ctx.cancelled?.()) return true
    const block = ctx.getBlock(ore.x, ore.y, ore.z)
    if (block?.known !== true || !SOURCES.diamond.test(bare(block.name))) continue
    const target = { x: ore.x, y: ore.y, z: ore.z, expectedName: block.name, expectedRuntimeId: block.runtimeId }
    const startFeet = ctx.getFeet?.()
    if (!startFeet) return false
    const beforeDist = Math.hypot(ore.x + 0.5 - startFeet.x, ore.y - startFeet.y, ore.z + 0.5 - startFeet.z)
    let ready = standClearOfLava(ctx.getBlock, cellOf(startFeet)) && ctx.hands.canMine(target)
    if (!ready && typeof ctx.hands?.walk === 'function') {
      const stands = stoneStands(ctx, ore, [0, 1, -1, 2, -2])
        .filter(s => Math.hypot(s.x - startFeet.x, s.z - startFeet.z) <= 8 && standClearOfLava(ctx.getBlock, cellOf(s)))
        .slice(0, 3)
      for (const stand of stands) {
        if (ctx.cancelled?.()) return true
        try { await ctx.hands.walk(stand) } catch {}
        if (ctx.cancelled?.()) return true
        const nowFeet = ctx.getFeet?.()
        if (nowFeet && standClearOfLava(ctx.getBlock, cellOf(nowFeet)) && ctx.hands.canMine(target)) {
          ready = true
          break
        }
      }
    }
    if (!ready) {
      const nowFeet = ctx.getFeet?.()
      const afterDist = nowFeet ? Math.hypot(ore.x + 0.5 - nowFeet.x, ore.y - nowFeet.y, ore.z + 0.5 - nowFeet.z) : Infinity
      rested.miss(ore, beforeDist, afterDist)
      continue
    }
    if (typeof equipFn === 'function') {
      try {
        const eq = await equipFn(pick.slot)
        if (eq?.phase === 'failed') return false
      } catch {
        return false
      }
    }
    if (ctx.cancelled?.()) return true
    const mined = await ctx.hands.mine(target)
    if (ctx.cancelled?.()) return true
    const afterBlock = ctx.getBlock(ore.x, ore.y, ore.z)
    if (mined || (afterBlock?.known === true && !SOURCES.diamond.test(bare(afterBlock.name)))) {
      if (standable(ctx.getBlock, ore.x, ore.y, ore.z) && standClearOfLava(ctx.getBlock, ore) && typeof ctx.walk === 'function') {
        try { await ctx.walk({ x: ore.x + 0.5, y: ore.y, z: ore.z + 0.5 }) } catch {}
      }
      return true
    }
    const nowFeet = ctx.getFeet?.()
    const afterDist = nowFeet ? Math.hypot(ore.x + 0.5 - nowFeet.x, ore.y - nowFeet.y, ore.z + 0.5 - nowFeet.z) : Infinity
    rested.miss(ore, beforeDist, afterDist)
  }
  return false
}

module.exports = { shaftBox, collect, collectSafeNearbyDiamond, findCells, inView, mobInView, approach, explore, rememberLava, walkTreeAccess, unavailable, receivedSourceDestination, SOURCES, MOBS }
