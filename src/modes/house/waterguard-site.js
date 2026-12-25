'use strict'

// Only received, unoccupied terrain may become the new base. The retaining
// rim and the ground under the wet floor are preparation, not blueprint cells.
const { PLANT } = require('./house-site')
const model = require('./waterguard-blueprint')
const { receivedBoxes } = require('../../actions/received-block-shape')
const ID = 'waterguard-storage-rooftop'
const AIR = /^minecraft:(?:air|cave_air|void_air)$/
const TERRAIN = /^minecraft:(?:stone|cobblestone|mossy_cobblestone|deepslate|cobbled_deepslate|andesite|diorite|granite|tuff|calcite|dripstone_block|basalt|smooth_basalt|blackstone|dirt|coarse_dirt|rooted_dirt|grass_block|podzol|mycelium|clay|terracotta|(?:white|orange|magenta|light_blue|yellow|lime|pink|gray|light_gray|cyan|purple|blue|brown|green|red|black)_terracotta|(?:deepslate_)?(?:coal|iron|copper|gold|lapis|redstone|diamond|emerald)_ore|netherrack|end_stone)$/
const key = p => `${p.x},${p.y},${p.z}`
const dry = b => b?.known === true && Array.isArray(b.extra) && b.extra.length === 0
// A tree on the plot is cut as the plot is built (waterguard-place.js): in a forest no 17×17 plot stood clear of trees,
// and the first base waited on 「受信済みの空いた地盤を確認します」 (live 2026-11-29 19:38-19:46 JST, new forest start).
const TREE = /^minecraft:(?:[a-z_]+_log|[a-z_]+_leaves|mangrove_roots|muddy_mangrove_roots|vine|cave_vines|cave_vines_body_with_berries|cave_vines_head_with_berries|glow_lichen|moss_carpet)$/
const treePart = b => b?.known === true && !b.protected && !b.protectionSource && TREE.test(b.name ?? '') && !/stripped_/.test(b.name ?? '')
// A block of the build itself (a slab, stairs, a wall, a chest, a door): received, with a shape, and neither ground
// nor a plant or tree.
const built = b => b?.known === true && !AIR.test(b.name ?? '') && !/^minecraft:(?:flowing_)?(?:water|lava)$/.test(b.name ?? '') && !ground(b) && !PLANT.test(b.name ?? '') && !treePart(b) && !cuttable(b)
// Water that is no source: what runs out of a waterlogged block.
const flowing = b => dry(b) && /^minecraft:(?:flowing_)?water$/.test(b.name ?? '') && Number(b.properties?.liquid_depth?.value ?? b.properties?.liquid_depth) !== 0
const open = b => dry(b) && !b.protected && !b.protectionSource && (AIR.test(b.name ?? '') || PLANT.test(b.name ?? '') || treePart(b))
const fullShapes = new Map()
// Any natural full block the levelling rule digs (quarry-rules.js levellingRule, actions/mining.js site_levelling) counts:
// snow blocks, packed mud, sandstone and the like were refused as the plot's ground (user 2026-11-29 23:16 JST:
// 「整地するにはすべてのブロックが掘れないとまずい」). Falling blocks are cut but never stood on, and placed cobblestone is the build's.
const { levellingRule, isGravityName } = require('../../quarry/quarry-rules')
const levellable = b => levellingRule(b?.name ?? '').kind === 'dig' && !/^minecraft:(?:cobblestone|cobbled_deepslate|magma)$/.test(b?.name ?? '')
function fullBlock (b) {
  const id = `${b.name}:${JSON.stringify(b.properties)}`
  if (!fullShapes.has(id)) {
    const boxes = receivedBoxes(b)
    fullShapes.set(id, boxes?.length === 1 && boxes[0].every((v, i) => v === (i < 3 ? 0 : 1)))
    if (fullShapes.size > 256) fullShapes.delete(fullShapes.keys().next().value)
  }
  return fullShapes.get(id) === true
}
// A block the levelling cuts from above the floor: natural, full, dry and unprotected.
function cuttable (b) {
  return dry(b) && b.boundingBox === 'block' && !b.protected && !b.protectionSource && (TERRAIN.test(b.name ?? '') && !/^minecraft:(?:cobblestone|cobbled_deepslate)$/.test(b.name ?? '') || levellable(b)) && fullBlock(b)
}
function ground (b) {
  if (!dry(b) || b.boundingBox !== 'block' || !(TERRAIN.test(b.name ?? '') || levellable(b) && !isGravityName(b.name ?? '')) || b.protected || b.protectionSource) return false
  return fullBlock(b)
}
const MAX_CUT = 4, MAX_FILL = 3, WATER_REACH = 16, DEEPER = 8
const tagged = origin => origin?.blueprint === ID
const overlaps = (a, b, margin = 2) => a.x - 1 <= b.maxX + margin && a.x + 18 >= b.minX - margin && a.z - 1 <= b.maxZ + margin && a.z + 17 >= b.minZ - margin

function siteBounds (origin) {
  const points = [[-1, 0, -1], [-1, 0, 17], [18, 0, -1], [18, 0, 17]].map(p => model.transform(p, origin))
  return { minX: Math.min(...points.map(p => p.x)), maxX: Math.max(...points.map(p => p.x)), minZ: Math.min(...points.map(p => p.z)), maxZ: Math.max(...points.map(p => p.z)) }
}

function protectedAreas (ctx, progress = null) {
  const areas = [], old = progress?.previousHouse ?? ctx.shared.playerHouse
  for (const origin of [old?.origin, ...(old?.protectedOrigins ?? [])].filter(Boolean)) areas.push(tagged(origin) ? siteBounds(origin) : { minX: origin.x - 2, maxX: origin.x + 10, minZ: origin.z - 2, maxZ: origin.z + 11 })
  const chest = progress?.previousBase ?? ctx.shared.playerBase
  if (chest && Number.isFinite(chest.x) && Number.isFinite(chest.z)) areas.push({ minX: chest.x - 2, maxX: chest.x + 2, minZ: chest.z - 2, maxZ: chest.z + 2 })
  const plan = ctx.memory?.early?.mine?.branch?.plan
  for (const entrance of [plan?.shaft?.approach, plan?.shaft?.topLanding, plan?.shaft?.column]) if (entrance && Number.isFinite(entrance.x) && Number.isFinite(entrance.z)) areas.push({ minX: entrance.x - 4, maxX: entrance.x + 4, minZ: entrance.z - 4, maxZ: entrance.z + 4 })
  return areas
}

const STARTER = { west: 0, east: 15, north: 5, south: 12 }
const FULL = { west: -1, east: 18, north: -1, south: 17 }
async function findWaterguardSite (getBlock, center, { radius = 24, avoid = [], cancelled = () => false, starterOnly = false, requireWater = !starterOnly } = {}) {
  if (!center || ![center.x, center.y, center.z].every(Number.isFinite)) return null
  const { west, east, north, south } = starterOnly ? STARTER : FULL
  const cx = Math.floor(center.x), cy = Math.floor(center.y), cz = Math.floor(center.z), columns = new Map(), sources = []
  const read = (x, z) => columns.get(`${x},${z}`)
  for (let x = cx - radius - 1; x <= cx + radius + 18; x++) {
    if (cancelled()) return null
    for (let z = cz - radius - 1; z <= cz + radius + 17; z++) {
      let floor = null
      // A hillside above the Bot is read too: from y+5 its higher ground read as a hill's inside and no plot fitted
      // (live 2026-11-29 21:05 JST, 1,631 of 4,692 columns 「stone above the ground」).
      // And the valley below a Bot on a hilltop (live 2026-11-29 21:10 JST: from y 105 the plot at y 78 was not read).
      for (let y = cy + 12; y >= cy - 28; y--) {
        const b = getBlock(x, y, z)
        if (dry(b) && /^minecraft:(?:flowing_)?water$/.test(b.name ?? '') && (b.properties?.liquid_depth?.value ?? b.properties?.liquid_depth) === 0 && open(getBlock(x, y + 1, z))) sources.push({ x, y, z })
        if (!ground(b)) continue
        if (Array.from({ length: 10 }, (_, n) => getBlock(x, y + n + 1, z)).every(open)) floor = y + 1
        break
      }
      columns.set(`${x},${z}`, floor)
    }
    if ((x - cx) % 4 === 0) await new Promise(resolve => setImmediate(resolve))
  }
  let best = null
  if (requireWater && !sources.length) return null
  // The plot search yields between rows: in one pass it held the event loop 8-11 s at a time (live 2026-11-29 20:54 JST,
  // 「処理の停止を検知: 11401ms」 in chooseSite), long enough for a creeper to come and go unanswered.
  let lastRow = null
  for (let x = cx - radius; x <= cx + radius; x++) for (let z = cz - radius; z <= cz + radius; z++) {
    if (x !== lastRow) { lastRow = x; await new Promise(resolve => setImmediate(resolve)) }
    if (cancelled()) return null
    if (avoid.some(box => overlaps({ x, z }, box))) continue
    const heights = [], anchor = read(x, z + (starterOnly ? north : 0))
    if (anchor == null) continue
    let fits = true
    for (let dx = west; dx <= east && fits; dx++) for (let dz = north; dz <= south; dz++) {
      const h = read(x + dx, z + dz)
      if (h == null || Math.abs(h - anchor) > MAX_CUT + MAX_FILL) { fits = false; break }
      heights.push(h)
    }
    if (!fits) continue
    // The plot is levelled first (user 2026-11-29 20:44 JST: 「事前に整地する仕様にしてほしい」): ground above the floor is
    // cut, ground below it filled. The floor is the height that moves the least earth within those bounds.
    const lo = Math.min(...heights), hi = Math.max(...heights)
    let y = null, moved = Infinity
    for (let level = Math.max(lo, hi - MAX_CUT); level <= Math.min(hi, lo + MAX_FILL); level++) {
      const m = heights.reduce((n, h) => n + Math.abs(h - level), 0)
      if (m < moved) { moved = m; y = level }
    }
    if (y == null) continue
    // A lower column needs additional roof clearance at the chosen common
    // floor height. Check the backing now too, before saving an unbuildable
    // plot whose first preparation step would stop on unknown underground.
    for (let dx = west; dx <= east && fits; dx++) for (let dz = north; dz <= south; dz++) {
      const cx = x + dx, cz = z + dz, h = read(cx, cz)
      for (let up = h + 10; up < y + 10 && fits; up++) fits = open(getBlock(cx, up, cz))
      // A higher column is cut down to the floor: only natural ground may stand there.
      for (let cut = y; cut < h && fits; cut++) { const b = getBlock(cx, cut, cz); fits = ground(b) || open(b) }
      let supported = ground(getBlock(cx, y - 4, cz))
      for (let fill = y - 3; fill < h && fits; fill++) {
        const b = getBlock(cx, fill, cz)
        supported = ground(b) || open(b) && supported
        if (!supported) fits = false
      }
      if (!fits) break
    }
    if (!fits) continue
    const nearWater = sources.filter(p => Math.abs(p.y + 1 - y) <= 2)
    const waterDistance = nearWater.length ? Math.min(...nearWater.map(p => Math.hypot(Math.max(x - p.x, 0, p.x - x - 17), Math.max(z - p.z, 0, p.z - z - 16)))) : requireWater ? Infinity : 0
    if (requireWater && waterDistance > WATER_REACH) continue
    const cost = Math.hypot(x + 8.5 - center.x, z + 8 - center.z) + moved * 0.5 + (starterOnly ? 0 : waterDistance * 2)
    if (!best || cost < best.cost) best = { cost, origin: { x, y, z, blueprint: ID, rotation: 0 } }
  }
  return best?.origin ?? null
}

function reservedCell (progress, p) {
  const o = progress?.origin
  if (!o || !p || ![p.x, p.y, p.z].every(Number.isFinite) || ![0, 90, 180, 270].includes(o.rotation ?? 0)) return false
  let x = p.x - o.x, z = p.z - o.z
  for (let n = 0; n < (o.rotation ?? 0) / 90; n++) [x, z] = [z, -x]
  return x >= -1 && x <= 18 && z >= -1 && z <= 17 && p.y >= o.y - 3 && p.y <= o.y + 9
}

// Fill from the received ground upwards. The rim also supplies the first
// upper slab's side face, and keeps floor water out of the outside walkways.
// True when the open cell is part of a pocket of at most POCKET cells closed in by ground or cobblestone on every side,
// above and below: nothing stands in it and no stand reaches it.
const POCKET = 24
function sealedPocket (getBlock, start) {
  const wall = b => ground(b) || b?.known === true && b.name === 'minecraft:cobblestone' && b.boundingBox === 'block'
  const seen = new Set([key(start)]), queue = [start]
  for (let index = 0; index < queue.length; index++) {
    const at = queue[index]
    for (const [ox, oy, oz] of [[0, 1, 0], [0, -1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]]) {
      const next = { x: at.x + ox, y: at.y + oy, z: at.z + oz }, b = getBlock(next.x, next.y, next.z)
      if (wall(b) || seen.has(key(next))) continue
      if (!open(b) || seen.size >= POCKET) return false
      seen.add(key(next)); queue.push(next)
    }
  }
  return true
}

// Under an existing platform, a low outside fill can close the only
// line of sight to a taller recess. Work from the inside out, keeping
// the usual bottom-up order within each column.
function coveredFillDepth (origin, getBlock) {
  const { minX, maxX, minZ, maxZ } = siteBounds(origin)
  const cache = new Map()
  return step => {
    if (cache.has(step)) return cache.get(step)
    const { x, y, z } = step.position
    const depth = Math.min(x - minX, maxX - x, z - minZ, maxZ - z)
    let priority = 0
    if (depth > 0 && !step.curb) {
      for (let h = y + 1; h <= origin.y; h++) {
        const b = getBlock(x, h, z)
        if (ground(b)) { priority = depth; break }
        if (!open(b)) break
      }
    }
    cache.set(step, priority)
    return priority
  }
}

function preparationSteps (origin, getBlock, { starterOnly = false } = {}) {
  const result = []
  const plotPlan = starterOnly ? require('./waterguard-starter-blueprint').plan(origin) : model.plan(origin)
  const floor = new Set(plotPlan.floor.map(step => key(step.position))), planned = new Set()
  // The dry starter spans X1..14 and Z6..11 including its approach and
  // construction steps. Leave one walking cell around it in local axes.
  const outside = (x, z) => starterOnly && (x < STARTER.west || x > STARTER.east || z < STARTER.north || z > STARTER.south)
  // The cells a corner wall's water would run into (its curbs, below): a block standing there holds that water in and is
  // never levelled away. The Bot's own scaffold dirt stood in a curb cell, was cut as "high ground", and the curb was
  // placed into the air again and again (live 2026-12-02 22:33-22:43 JST: cut:15335,81,11522 then ground:15335,81,11522
  // PLACEMENT_UNREACHED, 16 cuts, no placement).
  const AIR_ONLY = () => ({ known: true, name: 'minecraft:air', extra: [] })
  const curbCells = new Set(plotPlan.waterlogging.flatMap(step => model.spillCells(step, AIR_ONLY, plotPlan)).map(cell => key(cell.position)))
  // Levelling first (user 2026-11-29 20:44 JST: 「事前に整地する仕様にしてほしい」): natural ground and trees above the
  // floor, up to the roof's height, are cut from the top down before any cell is filled or built.
  for (let dx = -1; dx <= 18; dx++) for (let dz = -1; dz <= 17; dz++) {
    if (outside(dx, dz)) continue
    const rim = dx === -1 || dx === 18 || dz === -1 || dz === 17
    const at = model.transform([dx, 0, dz], origin)
    const top = origin.y + (!starterOnly && (rim || !floor.has(key(at))) ? 0 : -1)
    // Up to the roof's walking height (Y6), which is reached from the ground: higher leaves on a blueprint cell are cut
    // as that cell is built (waterguard-place.js), and the plot's ground never rises more than MAX_CUT above the floor.
    // Up to +4: the leaves at +5 and +6 hang where only the roof's own blocks go, and those cells clear their leaves as they
    // are built; from the ground they were out of reach (live 2026-11-29 22:34-22:38 JST, 65 cuts left, all leaves at +5/+6).
    // Over a floor cell whose slab is laid nothing natural stands: what is there is the Bot's own scaffold (the dirt of a
    // dig-and-stack way up to the wall's top). Levelled away after every use, it was built again for the next block of
    // the top row, each time a long way round, and the build made three placements in twenty minutes (live 2026-12-02
    // 07:09-07:31 JST: cut:15335..15337,79,11518, then 「足場を置く 4-9 個」 again and again). A scaffold block in a cell
    // of the blueprint is cleared when that cell is built (waterguard-place.js `stray`).
    if (!rim && floor.has(key(at)) && built(getBlock(at.x, origin.y, at.z))) continue
    for (let y = origin.y + 4; y > top; y--) {
      const position = { ...at, y }, block = getBlock(position.x, y, position.z)
      if (block?.known !== true) return { blocked: position, code: 'WATERGUARD_SITE_UNKNOWN', steps: result }
      // Only natural ground and trees: the blueprint's blocks (cobblestone and its shapes, chests, doors) are never cut,
      // and anything else is left to the blueprint's own placement check.
      if (!treePart(block) && !cuttable(block)) continue
      if (curbCells.has(key(position)) && !treePart(block)) continue
      result.push({ id: `cut:${key(position)}`, kind: 'cut', position, cells: [position], component: 'site.cut', stage: 'B0' })
    }
  }
  if (result.length) return { steps: result, blocked: null }
  for (let dx = -1; dx <= 18; dx++) for (let dz = -1; dz <= 17; dz++) {
    if (outside(dx, dz)) continue
    const rim = dx === -1 || dx === 18 || dz === -1 || dz === 17
    const at = model.transform([dx, 0, dz], origin)
    const top = origin.y + (!starterOnly && (rim || !floor.has(key(at))) ? 0 : -1)
    for (let y = origin.y - 3; y <= top; y++) {
      const position = { ...at, y }, block = getBlock(position.x, y, position.z)
      if (ground(block)) continue
      // Water that runs (no source) is filled like an open cell. The first waterlogged slabs of the outer wall spilled
      // into the rim beside them where it was not yet filled (flowing water at (15324, 77..78, 11505..11508)): that was
      // 「occupied」 and the build stood on 「拠点の地盤を確認しています」 for 24 minutes; left alone, the rim stayed a hole
      // two deep and the floor's watering was never ready (blueprint `environmentReady`, 208 cells waiting on four rim
      // cells: live 2026-12-02 03:13-04:05 JST). A source is still occupied.
      if (!open(block) && !flowing(block)) return { blocked: position, code: block?.known === true ? 'WATERGUARD_SITE_OCCUPIED' : 'WATERGUARD_SITE_UNKNOWN', steps: result }
      // An open cell with the build's own block already standing over it (the floor's slab laid, the ground under it
      // gone since): the fill was for laying that block, and no stand sees the cell any more. One such cell,
      // ground:15325,77,11509 under the slab at y 78 with the wall's water running beside it, was PLACEMENT_UNREACHED
      // three times over and held the whole build on 「施工場所までの安全な経路とクリック面を確認します」 (live 2026-12-02
      // 03:45-03:52 JST).
      if (y === top && built(getBlock(position.x, y + 1, position.z))) continue
      // A pocket sealed on every side and above under the floor's own fill lets no water in and carries nothing, and no stand
      // reaches it: it is ground already. Two such pockets stood the build at 227 of 233 (live 2026-11-30 05:22-05:52 JST,
      // ground:15331,76,11506 and ground:15337,75,11506, each PLACEMENT_UNREACHED three times).
      if (y < top && [[0, 1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]].every(([ox, oy, oz]) => { const b = getBlock(position.x + ox, y + oy, position.z + oz); return ground(b) || b?.known === true && b.name === 'minecraft:cobblestone' && b.boundingBox === 'block' })) continue
      // …and a run of such cells, sealed as one: five open cells in a row under the laid floor (ground:15325..15328,76,11521
      // and 15326,76,11520), each with the next open cell beside it and so not "sealed on every side", stood the expansion
      // on 「施工場所までの安全な経路とクリック面を確認します」 (live 2026-11-30 22:08-22:13 JST).
      if (y < top && sealedPocket(getBlock, position)) continue
      const below = getBlock(position.x, y - 1, position.z)
      if (ground(below) || planned.has(key({ ...position, y: y - 1 }))) {
        result.push({ id: `ground:${key(position)}`, kind: 'ground', item: 'cobblestone', nativeItem: 'minecraft:cobblestone', position, cells: [position], component: 'site.ground', stage: 'B0' })
        planned.add(key(position))
      } else {
        // A hole that goes on below the three layers looked at (dug by the Bot's own routes, or where a tree stood): filled
        // from its floor, up to DEEPER more. Without that the first open cell had nothing under it, the whole plot answered
        // 「拠点の地盤を確認しています」 and the build stood for eighteen minutes (live 2026-11-30 12:03-12:21 JST, the rim
        // column (15330, 74..77, 11522) open down to stone at y 73).
        const hole = []
        let low = y - 1
        while (low >= origin.y - 3 - DEEPER && (open(getBlock(position.x, low, position.z)) || flowing(getBlock(position.x, low, position.z)))) hole.push(low--)
        if (!hole.length || !ground(getBlock(position.x, low, position.z))) return { blocked: position, code: 'WATERGUARD_GROUND_UNSUPPORTED', steps: result }
        for (const fill of [...hole.reverse(), y]) {
          const at = { ...position, y: fill }
          result.push({ id: `ground:${key(at)}`, kind: 'ground', item: 'cobblestone', nativeItem: 'minecraft:cobblestone', position: at, cells: [at], component: 'site.ground', stage: 'B0' })
          planned.add(key(at))
        }
      }
    }
  }
  if (starterOnly) return { steps: result, blocked: null }
  // Curbs: where the water of a watered wall of the build is seen running out of the plot (blueprint `spillCells`), the
  // cell it runs into is filled with cobblestone, into the running water. Each needs a block under it.
  const prepared = model.plan(origin)
  for (const step of prepared.waterlogging) {
    // Before it is watered (user 2026-12-02 21:09 JST: 「外側をふさいでから入れる」), and beside one already watered
    // where its water is seen running.
    const wet = model.standing(step, getBlock)
    if (!wet && !model.ready(step, getBlock, { prepared, checkEnvironment: false })) continue
    for (const spill of model.spillCells(step, getBlock, prepared)) {
      const at = spill.position
      if (spill.unknown || planned.has(key(at)) || wet && !flowing(getBlock(at.x, at.y, at.z))) continue
      const below = getBlock(at.x, at.y - 1, at.z)
      if (!ground(below) && !(below?.known === true && below.name === 'minecraft:cobblestone' && below.boundingBox === 'block') && !planned.has(key({ ...at, y: at.y - 1 }))) continue
      result.push({ id: `ground:${key(at)}`, kind: 'ground', item: 'cobblestone', nativeItem: 'minecraft:cobblestone', position: at, cells: [at], component: 'site.ground', stage: 'B0', curb: true })
      planned.add(key(at))
    }
  }
  return { steps: result, blocked: null }
}

module.exports = { treePart, cuttable, ID, tagged, open, flowing, ground, protectedAreas, findWaterguardSite, preparationSteps, reservedCell, siteBounds, coveredFillDepth }
