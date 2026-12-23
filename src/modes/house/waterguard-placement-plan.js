'use strict'

// Pure construction geometry. Every face and standing floor comes from the
// received Bedrock shapes; a preview never makes unknown cells into air.
const { houseClickGeometry, waterloggedSupport } = require('../../actions/house-placement')
const { receivedBoxes, receivedFaceContains, NORMAL } = require('../../actions/waterguard-geometry')
const { interactionSightError } = require('../../actions/interaction-sight')
const { propertiesFor, FACE } = require('./waterguard-state')
const { upperSlab } = require('../low-block')
const AIR = /^minecraft:(?:air|cave_air|void_air)$/
const HAZARD = /water|lava|fire|magma|cactus|campfire|powder_snow|cobweb|sand$|gravel$|concrete_powder$/
const USABLE = /(?:chest|barrel|shulker_box|furnace|smoker|crafting_table|_door|_trapdoor|fence_gate|_button|lever|_bed|anvil|hopper|dispenser|dropper|lectern|loom|grindstone|stonecutter|cartography_table|smithing_table|enchanting_table|brewing_stand|beacon|bell|note_block|repeater|comparator|daylight_detector|cake|composter|respawn_anchor|cauldron|jukebox)$/
const LOOK = { north: [0, -1], east: [1, 0], south: [0, 1], west: [-1, 0] }
const read = (getBlock, at) => getBlock(at.x, at.y, at.z)
const eyeAt = feet => ({ x: feet.x, y: feet.y + 1.62, z: feet.z })
const plainAir = block => block?.known === true && AIR.test(block.name ?? '') && Array.isArray(block.extra) && !block.extra.length
const plainWater = block => block?.known === true && Array.isArray(block.extra) && !block.extra.length && /^minecraft:(?:flowing_)?water$/.test(block.name ?? '')
const shallowWater = block => plainWater(block) && Number(block.properties?.liquid_depth) >= 0 && Number(block.properties?.liquid_depth) < 8
const same = (a, b) => a.x === b.x && a.y === b.y && a.z === b.z
// A source-watered lower slab of the defensive roof: movement (navigation.js / waterlogged-slab.js wetLowerSlab) walks
// on its top at y+0.5; only its inside (below 0.5) is refused. Keeping it unstandable left rooftop deck cells with no
// stand on the unbuilt side of a side-face click (live 2026-12-04 03:37 JST, count 1111/602).
const wetLowerSlab = block => block?.known === true && /_slab$/.test(block.name ?? '') && !/double/.test(block.name ?? '') && !upperSlab(block) && waterloggedSupport(block)

function bodyClear (block, bottom = 0, top = 1, bounds = [0.2, 0.2, 0.8, 0.8], { allowShallowWater = false } = {}) {
  if (block?.known !== true || !Array.isArray(block.extra) || /_door$/.test(block.name ?? '')) return false
  if (allowShallowWater === true && bottom === 0 && shallowWater(block)) return true
  if (HAZARD.test(block.name ?? '')) return false
  if (block.extra.length && !(wetLowerSlab(block) && bottom >= 0.5 - 1e-7)) return false
  const boxes = receivedBoxes(block)
  return !!boxes && boxes.every(box => box[3] <= bounds[0] || box[0] >= bounds[2] || box[5] <= bounds[1] || box[2] >= bounds[3] || box[4] <= bottom || box[1] >= top)
}

function standable (getBlock, feet, { allowShallowWater = false } = {}) {
  if (!feet || !Number.isInteger(feet.y * 2)) return false
  const at = { x: Math.floor(feet.x), y: Math.floor(feet.y - 1e-6), z: Math.floor(feet.z) }, floor = read(getBlock, at)
  const bounds = [feet.x - at.x - 0.3, feet.z - at.z - 0.3, feet.x - at.x + 0.3, feet.z - at.z + 0.3]
  if (bounds[0] < 0 || bounds[1] < 0 || bounds[2] > 1 || bounds[3] > 1) return false
  if (floor?.known !== true || floor.boundingBox !== 'block' || HAZARD.test(floor.name ?? '') || !Array.isArray(floor.extra)) return false
  if (floor.extra.length && !((upperSlab(floor) || wetLowerSlab(floor)) && waterloggedSupport(floor))) return false
  const boxes = receivedBoxes(floor)
  if (!boxes?.some(b => b[0] <= bounds[0] && b[2] <= bounds[1] && b[3] >= bounds[2] && b[5] >= bounds[3] && Math.abs(at.y + b[4] - feet.y) < 1e-6)) return false
  // For half-block floors (e.g. a waterlogged lower slab at y=78 with feet.y=78.5), the shallow water runs in
  // y = Math.ceil(feet.y) (= 79) while y = Math.floor(feet.y) (= 78) holds the slab itself; integer floors share both.
  for (let y = Math.floor(feet.y); y < feet.y + 1.8 - 1e-7; y++) if (!bodyClear(read(getBlock, { ...at, y }), Math.max(0, feet.y - y), Math.min(1, feet.y + 1.8 - y), bounds, { allowShallowWater: allowShallowWater && y === Math.ceil(feet.y) })) return false
  return true
}

function placementClicks (step, getBlock) {
  const at = step.position, cell = step.expectedCells[0], upper = cell.state?.half === 'upper'
  const candidates = [], add = (position, face) => {
    const n = NORMAL[face]
    if (!n || !same({ x: position.x + n.x, y: position.y + n.y, z: position.z + n.z }, at)) return
    if (cell.shape === 'slab' && (upper && face === 1 || !upper && face === 0)) return
    if (cell.shape === 'stairs' && (upper && face === 1 || !upper && face === 0)) return
    const support = read(getBlock, position)
    if (support?.known !== true || support.boundingBox === 'empty' || HAZARD.test(support.name ?? '') || !Array.isArray(support.extra) || support.extra.length && !waterloggedSupport(support)) return
    const click = { clicked: { ...position }, face, clickY: ['slab', 'stairs', 'trapdoor'].includes(cell.shape) ? upper ? 0.75 : 0.25 : 0.5 }
    // A deep one-cell foundation hole hides the bottom and the
    // centre of the far side. Aim higher on that same solid face.
    if (step.component === 'site.ground' && face >= 2 && cell.shape === 'full_block') click.clickY = 0.9
    if (cell.shape === 'door' && face === 1) {
      const hinge = cell.state.hinge_side
      if (hinge === 'west' || hinge === 'east') click.clickX = hinge === 'west' ? 0.15 : 0.85
      if (hinge === 'north' || hinge === 'south') click.clickZ = hinge === 'north' ? 0.15 : 0.85
    }
    if (face < 2) {
      const x = click.clickX ?? 0.5, z = click.clickZ ?? 0.5
      const boxes = (receivedBoxes(support) ?? []).filter(b => x >= b[0] && x <= b[3] && z >= b[2] && z <= b[5])
      if (!boxes.length) return
      click.clickHeight = face === 1 ? Math.max(...boxes.map(b => b[4])) : Math.min(...boxes.map(b => b[1]))
      if (click.clickHeight < 0 || click.clickHeight > 1) return
    }
    const geometry = houseClickGeometry(position, face, click.clickY, null, click.clickX, click.clickZ, click.clickHeight)
    if (!receivedFaceContains(support, face, geometry.clickPos)) return
    if (candidates.some(c => c.face === face && same(c.clicked, position))) return
    candidates.push({ ...click, point: geometry.point })
  }
  if (step.support) { add(step.support.position, FACE[step.support.face]); return candidates }
  if (step.preferredSupport) add(step.preferredSupport.position, FACE[step.preferredSupport.face])
  // Door/bed placement needs the top of the received supporting floor.
  const faces = ['door', 'bed'].includes(cell.shape) ? [1] : [1, 2, 3, 4, 5, 0]
  for (const face of faces) { const n = NORMAL[face]; add({ x: at.x - n.x, y: at.y - n.y, z: at.z - n.z }, face) }
  // Clicking a chest, door or other usable block opens/uses it unless the
  // server honours the held sneak; any plain support is tried first.
  const usable = c => USABLE.test(read(getBlock, c.clicked)?.name ?? '') ? 1 : 0
  return candidates.map((c, i) => [c, i]).sort((a, b) => usable(a[0]) - usable(b[0]) || a[1] - b[1]).map(([c]) => c)
}

function looking (feet, point, look) {
  if (!look) return true
  const [x, z] = LOOK[look] ?? [], dx = point.x - feet.x, dz = point.z - feet.z
  const along = dx * x + dz * z, across = Math.abs(dx * z - dz * x)
  return Number.isFinite(along) && along > 0.25 && along > across + 0.05
}

function canPlaceFrom (step, click, feet, getBlock) {
  if (!feet || !looking(feet, click.point, step.look)) return false
  const eye = eyeAt(feet), n = NORMAL[click.face]
  if ((eye.x - click.point.x) * n.x + (eye.y - click.point.y) * n.y + (eye.z - click.point.z) * n.z <= 1e-6) return false
  if (step.expectedCells.some(cell => cell.shape !== 'ladder' && feet.x + 0.3 > cell.position.x && feet.x - 0.3 < cell.position.x + 1 && feet.z + 0.3 > cell.position.z && feet.z - 0.3 < cell.position.z + 1 && feet.y < cell.position.y + 1 && feet.y + 1.8 > cell.position.y)) return false
  return !interactionSightError(p => read(getBlock, p), eye, click.point, click.clicked, step.intoWater === true ? { throughWater: true } : step.intoFlow === true ? { throughRunningWater: true } : undefined)
}

function nearbyStands (getBlock, target, from, { radius = 4, filter = () => true, allowShallowWater = false } = {}) {
  const out = []
  for (let dx = -radius; dx <= radius; dx++) for (let dz = -radius; dz <= radius; dz++) for (let dy = -5; dy <= 3; dy += 0.5) {
    const feet = { x: target.x + dx + 0.5, y: target.y + dy, z: target.z + dz + 0.5 }
    if (Math.hypot(feet.x - target.x - 0.5, feet.y + 1.62 - target.y - 0.5, feet.z - target.z - 0.5) > 5 || !standable(getBlock, feet, { allowShallowWater }) || !filter(feet)) continue
    out.push(feet)
  }
  const cost = feet => Math.hypot(feet.x - from.x, feet.z - from.z) + Math.abs(feet.y - from.y) * 3
  return out.sort((a, b) => cost(a) - cost(b))
}

function placementPlan (step, click) {
  return { position: step.position, ...click, head: step.head ?? null, alignFacing: !!step.look, holdSneak: true, allowWaterloggedSupport: true, ...(step.intoWater === true ? { intoWater: true } : step.intoFlow === true ? { intoFlow: true } : {}),
    expectedProperties: propertiesFor(step.expectedCells[0], { open: false }),
    extraCells: step.expectedCells.slice(1).map(cell => ({ position: cell.position, expectedBlock: cell.nativeItem, properties: propertiesFor(cell, { open: false }) })) }
}

module.exports = { placementClicks, placementPlan, canPlaceFrom, nearbyStands, standable, bodyClear, plainAir, eyeAt, read }
