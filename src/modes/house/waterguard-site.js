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
const TREE = /^minecraft:(?:[a-z_]+_log|[a-z_]+_leaves|mangrove_roots|muddy_mangrove_roots)$/
const treePart = b => b?.known === true && !b.protected && !b.protectionSource && TREE.test(b.name ?? '') && !/stripped_/.test(b.name ?? '')
const open = b => dry(b) && !b.protected && !b.protectionSource && (AIR.test(b.name ?? '') || PLANT.test(b.name ?? '') || treePart(b))
const fullShapes = new Map()
function ground (b) {
  if (!dry(b) || b.boundingBox !== 'block' || !TERRAIN.test(b.name ?? '') || b.protected || b.protectionSource) return false
  const id = `${b.name}:${JSON.stringify(b.properties)}`
  if (!fullShapes.has(id)) {
    const boxes = receivedBoxes(b)
    fullShapes.set(id, boxes?.length === 1 && boxes[0].every((v, i) => v === (i < 3 ? 0 : 1)))
    if (fullShapes.size > 256) fullShapes.delete(fullShapes.keys().next().value)
  }
  return fullShapes.get(id) === true
}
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

async function findWaterguardSite (getBlock, center, { radius = 24, avoid = [], cancelled = () => false, requireWater = true } = {}) {
  if (!center || ![center.x, center.y, center.z].every(Number.isFinite)) return null
  const cx = Math.floor(center.x), cy = Math.floor(center.y), cz = Math.floor(center.z), columns = new Map(), sources = []
  const read = (x, z) => columns.get(`${x},${z}`)
  for (let x = cx - radius - 1; x <= cx + radius + 18; x++) {
    if (cancelled()) return null
    for (let z = cz - radius - 1; z <= cz + radius + 17; z++) {
      let floor = null
      for (let y = cy + 5; y >= cy - 6; y--) {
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
  for (let x = cx - radius; x <= cx + radius; x++) for (let z = cz - radius; z <= cz + radius; z++) {
    if (cancelled()) return null
    if (avoid.some(box => overlaps({ x, z }, box))) continue
    const heights = [], anchor = read(x, z)
    if (anchor == null) continue
    let fits = true
    for (let dx = -1; dx <= 18 && fits; dx++) for (let dz = -1; dz <= 17; dz++) {
      const y = read(x + dx, z + dz)
      if (y == null || Math.abs(y - anchor) > 2) { fits = false; break }
      heights.push(y)
    }
    if (!fits) continue
    const y = Math.max(...heights)
    if (Math.min(...heights) < y - 2) continue
    // A lower column needs additional roof clearance at the chosen common
    // floor height. Check the backing now too, before saving an unbuildable
    // plot whose first preparation step would stop on unknown underground.
    for (let dx = -1; dx <= 18 && fits; dx++) for (let dz = -1; dz <= 17; dz++) {
      const cx = x + dx, cz = z + dz, h = read(cx, cz)
      for (let up = h + 10; up < y + 10 && fits; up++) fits = open(getBlock(cx, up, cz))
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
    if (requireWater && waterDistance > 16) continue
    const cost = Math.hypot(x + 8.5 - center.x, z + 8 - center.z) + heights.reduce((n, h) => n + y - h, 0) * 0.25 + waterDistance * 2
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
function preparationSteps (origin, getBlock) {
  const result = []
  const floor = new Set(model.plan(origin).floor.map(step => key(step.position))), planned = new Set()
  for (let dx = -1; dx <= 18; dx++) for (let dz = -1; dz <= 17; dz++) {
    const rim = dx === -1 || dx === 18 || dz === -1 || dz === 17
    const at = model.transform([dx, 0, dz], origin)
    const top = origin.y + (rim || !floor.has(key(at)) ? 0 : -1)
    for (let y = origin.y - 3; y <= top; y++) {
      const position = { ...at, y }, block = getBlock(position.x, y, position.z)
      if (ground(block)) continue
      if (!open(block)) return { blocked: position, code: block?.known === true ? 'WATERGUARD_SITE_OCCUPIED' : 'WATERGUARD_SITE_UNKNOWN', steps: result }
      const below = getBlock(position.x, y - 1, position.z)
      if (ground(below) || planned.has(key({ ...position, y: y - 1 }))) {
        result.push({ id: `ground:${key(position)}`, kind: 'ground', item: 'cobblestone', nativeItem: 'minecraft:cobblestone', position, cells: [position], component: 'site.ground', stage: 'B0' })
        planned.add(key(position))
      } else return { blocked: position, code: 'WATERGUARD_GROUND_UNSUPPORTED', steps: result }
    }
  }
  return { steps: result, blocked: null }
}

module.exports = { treePart, ID, tagged, open, ground, protectedAreas, findWaterguardSite, preparationSteps, reservedCell, siteBounds }
