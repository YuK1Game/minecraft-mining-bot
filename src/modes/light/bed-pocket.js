'use strict'

// Closed pockets of air within the house bed's reach where a monster can stand, found from the received blocks, and
// the window through which one torch lights each.
//
// The game refuses the bed while a monster is within 8 blocks across and 5 up or down of it, walls or not
// (house/bed-answer.js). A pocket of air closed off on every side is dark, so monsters spawn in it, and one that spawns
// there can neither leave nor be reached: it keeps the bed every night. Live 2026-12-25 12:14-14:44 JST every night in
// the house was refused 「近くに敵がいる（tile.bed.notSafe）」, and from 13:40 to 14:03 the same zombie stood at
// (228, 112, 136), six below and six south of the bed (229, 118, 130), in a pocket of eight cells two high under the
// plot's south edge, closed by the plot's own rim fill at z 137 (the plot's fill counts such a pocket as ground:
// house/waterguard-site.js `sealedPocket`). The surface lighting leaves the plot and whatever is closed off alone
// (dragon-surface-light.js, light/surface-dark.js).
//
// - A pocket: received air joined on its six sides, at most POCKET_MAX cells, all within SEARCH of the bed's box, every
//   cell round it received. Anything else is open (the surface, a cave) or not known yet, and left alone.
// - Where a monster stands in it: an air cell on a whole block with air over it, its feet in the bed's box (BED_ACROSS
//   across, BED_DOWN below to BED_UP above the bed), dark by the light worked out from the blocks round the pocket
//   (light/block-light.js; a torch in the pocket's window lights it).
// - The window: one whole block of the pocket's side, natural ground or cobblestone (`mayCut`, the caller's: never a
//   block of the house), with ground under it that takes a torch and nothing round it the placement refuses (liquid,
//   sand or gravel, cells not received), and open air outside it, level with it or above,
//   that is not closed off itself (the side the Bot works from). The torch stands in the window, so its light enters
//   the pocket there; a window one block high lets no monster through. The window that lights the most dark cells
//   comes first.
// - Where the Bot stands for it: a received stand on the window's outer side from which the window's outer face and the
//   floor of the window (the window read as air) are in reach and in sight (actions/interaction-sight.js, as the mining
//   and the placement check).
const { AIR, FULL, UNKNOWN, kindOf, createLightBox } = require('./block-light')
const { interactionSightFailure } = require('../../actions/interaction-sight')
const { placementNeighbourOk } = require('../../actions/placement-neighbour')
const { placementSupportOk } = require('../../quarry/storage/storage-site-terrain')

const BED_ACROSS = 9, BED_DOWN = 6, BED_UP = 4, SEARCH = 8, POCKET_MAX = 64, TORCH_LIGHT = 14, EYE = 1.62
const STAND_ACROSS = 4, STAND_DOWN = 3, STAND_UP = 2
const SIDES = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]
const NO_TORCH_FLOOR = /crafting_table|furnace|smoker|barrel|chest|_bed$|door$|shulker|farmland|stonecutter|loom|anvil|grindstone|table$|tnt|ice$|cactus|leaves|sand$|gravel$|glass|slab|stairs/
const key = p => `${p.x},${p.y},${p.z}`
const at = (p, [dx, dy, dz]) => ({ x: p.x + dx, y: p.y + dy, z: p.z + dz })

// The cells whose monsters keep the bed (bed-answer.js `blockers`): the feet of one, across and up or down.
function bedBox (bed) {
  return { minX: bed.x - BED_ACROSS, maxX: bed.x + BED_ACROSS, minZ: bed.z - BED_ACROSS, maxZ: bed.z + BED_ACROSS, minY: bed.y - BED_DOWN, maxY: bed.y + BED_UP }
}
const inside = (box, p) => p.x >= box.minX && p.x <= box.maxX && p.y >= box.minY && p.y <= box.maxY && p.z >= box.minZ && p.z <= box.maxZ

// One look at the received blocks round the bed: each cell read once.
function createView (getBlock, bed, { max = POCKET_MAX } = {}) {
  const box = bedBox(bed)
  const search = { minX: box.minX - SEARCH, maxX: box.maxX + SEARCH, minY: box.minY - SEARCH, maxY: box.maxY + SEARCH, minZ: box.minZ - SEARCH, maxZ: box.maxZ + SEARCH }
  const kinds = new Map(), regions = new Map()
  const kind = p => { const k = key(p); let found = kinds.get(k); if (found === undefined) { found = kindOf(getBlock(p.x, p.y, p.z)); kinds.set(k, found) } return found }
  // The air joined to `start`: { state: 'closed' | 'open' | 'unknown', cells, sides } (sides: the blocks round it).
  function region (start) {
    const known = regions.get(key(start))
    if (known) return known
    const found = { state: 'closed', cells: [start], sides: [] }, mine = new Set([key(start)]), sides = new Set()
    for (let index = 0; index < found.cells.length && found.state === 'closed'; index++) {
      for (const side of SIDES) {
        const next = at(found.cells[index], side), k = key(next)
        if (mine.has(k) || sides.has(k)) continue
        if (!inside(search, next)) { found.state = 'open'; break }
        const there = kind(next)
        if (there === UNKNOWN) { found.state = 'unknown'; break }
        if (there !== AIR) { sides.add(k); found.sides.push(next); continue }
        const other = regions.get(k)
        if (other) { found.state = other.state === 'closed' ? 'open' : other.state; break }
        if (found.cells.length >= max) { found.state = 'open'; break }
        mine.add(k)
        found.cells.push(next)
      }
    }
    found.keys = mine
    for (const cell of found.cells) regions.set(key(cell), found)
    return found
  }
  return { box, search, kind, region, read: p => getBlock(p.x, p.y, p.z) }
}

// The dark cells of a closed pocket where a monster stands with its feet in the bed's box.
function darkCells (view, getBlock, pocket) {
  const xs = pocket.cells.map(c => c.x), ys = pocket.cells.map(c => c.y), zs = pocket.cells.map(c => c.z)
  const bounds = { minX: Math.min(...xs) - 1, maxX: Math.max(...xs) + 1, minY: Math.min(...ys) - 1, maxY: Math.max(...ys) + 1, minZ: Math.min(...zs) - 1, maxZ: Math.max(...zs) + 1 }
  const light = createLightBox(getBlock, bounds), sources = []
  for (let x = bounds.minX; x <= bounds.maxX; x++) for (let y = bounds.minY; y <= bounds.maxY; y++) for (let z = bounds.minZ; z <= bounds.maxZ; z++) { const emitted = light.read(x, y, z); if (emitted) sources.push([x, y, z, emitted]) }
  for (const [x, y, z, emitted] of sources) light.spread(x, y, z, emitted)
  return pocket.cells.filter(cell => inside(view.box, cell) && view.kind(at(cell, [0, -1, 0])) === FULL && pocket.keys.has(key(at(cell, [0, 1, 0]))) && light.level(cell.x, cell.y, cell.z) === 0)
}

// The closed pockets round the bed with a dark cell where a monster stands: [{ cells, sides, dark, keys }], the most
// dark cells first.
function findPockets (getBlock, bed, options = {}) {
  if (!bed || typeof getBlock !== 'function' || ![bed.x, bed.y, bed.z].every(Number.isFinite)) return []
  const view = createView(getBlock, bed, options), found = []
  const { box } = view
  for (let x = box.minX; x <= box.maxX; x++) {
    for (let z = box.minZ; z <= box.maxZ; z++) {
      for (let y = box.minY; y <= box.maxY; y++) {
        const cell = { x, y, z }
        if (view.kind(cell) !== AIR) continue
        const pocket = view.region(cell)
        if (pocket.state !== 'closed' || found.includes(pocket)) continue
        pocket.dark = darkCells(view, getBlock, pocket)
        if (pocket.dark.length) found.push(pocket)
      }
    }
  }
  // The look the windows and stands are worked out from (`windowsFor`, `standsFor`).
  Object.defineProperty(found, 'view', { value: view })
  return found.sort((a, b) => b.dark.length - a.dark.length)
}

// The ways to light a pocket: [{ window, below, outside, lights }], the window that lights the most dark cells first.
// `mayCut(position, block)`: a block the Bot may open (the caller's rule).
function windowsFor (getBlock, pocket, view, { mayCut = () => false } = {}) {
  const out = []
  for (const side of pocket.sides) {
    const block = getBlock(side.x, side.y, side.z)
    if (view.kind(side) !== FULL || mayCut(side, block) !== true) continue
    // The torch's floor and the cells round the window as the placement itself checks them (actions/interactions.js).
    const below = at(side, [0, -1, 0]), floor = getBlock(below.x, below.y, below.z)
    if (view.kind(below) !== FULL || pocket.keys.has(key(below)) || NO_TORCH_FLOOR.test(floor?.name ?? '') || !placementSupportOk(floor)) continue
    if (!SIDES.every(dir => { const n = at(side, dir); return placementNeighbourOk(getBlock(n.x, n.y, n.z)) })) continue
    if (!SIDES.some(dir => pocket.keys.has(key(at(side, dir))))) continue
    const outside = SIDES.filter(([, dy]) => dy >= 0).map(dir => at(side, dir))
      .filter(cell => !pocket.keys.has(key(cell)) && view.kind(cell) === AIR && view.region(cell).state === 'open')
    if (!outside.length) continue
    // The torch's light, one level less each cell into the pocket.
    const steps = new Map(), queue = []
    for (const dir of SIDES) { const cell = at(side, dir), k = key(cell); if (pocket.keys.has(k) && !steps.has(k)) { steps.set(k, 1); queue.push(cell) } }
    for (let index = 0; index < queue.length; index++) {
      const here = queue[index], step = steps.get(key(here))
      if (step >= TORCH_LIGHT - 1) continue
      for (const dir of SIDES) { const next = at(here, dir), k = key(next); if (pocket.keys.has(k) && !steps.has(k)) { steps.set(k, step + 1); queue.push(next) } }
    }
    const lights = pocket.dark.filter(cell => (steps.get(key(cell)) ?? Infinity) < TORCH_LIGHT).length
    if (lights) out.push({ window: side, below, outside, lights, name: block?.name ?? null })
  }
  return out.sort((a, b) => b.lights - a.lights || Math.min(...a.outside.map(c => c.y)) - Math.min(...b.outside.map(c => c.y)) || key(a.window).localeCompare(key(b.window)))
}

// The stands from which the window is opened and its torch set: a received stand (air two high on a whole block, open,
// not in a pocket) that sees the window's outer face and, the window read as air, the top of the block under it.
function standsFor (getBlock, choice, view, feet = null) {
  const { window: w, below } = choice
  const read = p => getBlock(p.x, p.y, p.z)
  const opened = p => p.x === w.x && p.y === w.y && p.z === w.z ? { known: true, name: 'minecraft:air', extra: [], boundingBox: 'empty' } : read(p)
  const floorPoint = { x: w.x + 0.5, y: w.y, z: w.z + 0.5 }
  const out = []
  for (let x = w.x - STAND_ACROSS; x <= w.x + STAND_ACROSS; x++) {
    for (let z = w.z - STAND_ACROSS; z <= w.z + STAND_ACROSS; z++) {
      for (let y = w.y - STAND_DOWN; y <= w.y + STAND_UP; y++) {
        const stand = { x, y, z }
        if (view.kind(stand) !== AIR || view.kind(at(stand, [0, 1, 0])) !== AIR || view.kind(at(stand, [0, -1, 0])) !== FULL) continue
        // On the window's outer side only (an open window joins the pocket to the outside: its cells are no stand).
        if (view.region(stand).state !== 'open' || !choice.outside.some(o => (x - w.x) * (o.x - w.x) + (y - w.y) * (o.y - w.y) + (z - w.z) * (o.z - w.z) >= 1)) continue
        const eye = { x: x + 0.5, y: y + EYE, z: z + 0.5 }
        const face = choice.outside.find(cell => !interactionSightFailure(read, eye, { x: w.x + 0.5 + (cell.x - w.x) * 0.5, y: w.y + 0.5 + (cell.y - w.y) * 0.5, z: w.z + 0.5 + (cell.z - w.z) * 0.5 }, w))
        if (!face || interactionSightFailure(opened, eye, floorPoint, below)) continue
        out.push(stand)
      }
    }
  }
  const away = p => feet ? Math.hypot(p.x + 0.5 - feet.x, p.y - feet.y, p.z + 0.5 - feet.z) : 0
  return out.sort((a, b) => away(a) - away(b))
}

// True when a mob standing at `position` is shut in a closed pocket of air (as above: at most POCKET_MAX cells joined on
// their six sides, every cell round them received): it reaches nobody. Not received, or not standing in air: false.
function sealedIn (getBlock, position, { max = POCKET_MAX } = {}) {
  if (typeof getBlock !== 'function' || ![position?.x, position?.y, position?.z].every(Number.isFinite)) return false
  const cell = { x: Math.floor(position.x), y: Math.floor(position.y + 0.001), z: Math.floor(position.z) }
  const view = createView(getBlock, cell, { max })
  return view.kind(cell) === AIR && view.region(cell).state === 'closed'
}

module.exports = { findPockets, windowsFor, standsFor, sealedIn, bedBox, createView, BED_ACROSS, BED_DOWN, BED_UP, POCKET_MAX }
