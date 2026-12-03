'use strict'

const crypto = require('node:crypto')
const BLUEPRINT = require('./waterguard-base.json')
const { nativeName, propertiesFor, matchesCell: matchesNativeCell, waterState, OPPOSITE } = require('./waterguard-state')

const ID = BLUEPRINT.id
const HASH = crypto.createHash('sha256').update(JSON.stringify({ palette: BLUEPRINT.palette, placements: BLUEPRINT.placements, assemblies: BLUEPRINT.assemblies, waterlogging: BLUEPRINT.waterlogging })).digest('hex')
const LEGACY_HASHES = Object.freeze(BLUEPRINT.metadata.compatible_blueprint_hashes ?? [])
const isCompatibleHash = hash => hash === HASH || LEGACY_HASHES.includes(hash)
const finalSourceById = new Map(BLUEPRINT.placements.map(cell => [cell.id, cell]))
const ZERO = Object.freeze({ x: 0, y: 0, z: 0 })
const CARDINAL = ['north', 'east', 'south', 'west']
const DELTA = { north: [0, 0, -1], east: [1, 0, 0], south: [0, 0, 1], west: [-1, 0, 0] }
const PHASE = { floor: 10, 'shell.inner': 30, 'entry.shell': 31, 'shell.outer': 35, 'entry.buttons': 36, 'entry.doors': 37, 'lighting.interior': 38, 'access.ladder': 39, 'roof.defensive': 40, 'access.dry_shaft_collar': 41, 'rooftop.deck': 60, 'rooftop.parapet': 65, 'rooftop.firing_rails': 66, 'rooftop.shelter': 67, 'access.hatch': 68, 'lighting.rooftop': 69, 'lighting.shelter': 70 }
const key = p => `${p.x},${p.y},${p.z}`
const point = p => Array.isArray(p) ? { x: p[0], y: p[1], z: p[2] } : { x: p.x, y: p.y, z: p.z }
const turns = rotation => { if (![0, 90, 180, 270].includes(rotation)) throw new Error('Waterguard rotation must be 0, 90, 180 or 270'); return rotation / 90 }
const isWaterguardOrigin = origin => origin?.blueprint === ID

function matchesCell (cell, block, options = {}) {
  if (matchesNativeCell(cell, block, options)) return true
  const retained = cell.source?.retained_existing
  // Old partial builds can already have dry upper slabs under this home.
  // Retain their safe floor height without requiring a bucket or removing
  // a support. Water acceptance stays explicit even on placement checks.
  const fluid = waterState(block)
  if (retained && (retained.allowed_water_states ?? ['source']).includes(fluid) &&
      matchesNativeCell({ ...retained, state: { ...retained.semantic_state, waterlogged: fluid === 'source' } }, block, { ...options, ignoreWater: false })) return true
  const finalSource = cell.source?.reuse_in_final === true && finalSourceById.get(cell.id)
  const finalState = finalSource && BLUEPRINT.palette[finalSource.palette]?.semantic_state
  // During the closed upgrade the home still uses its starter adapter.
  // Received water in a retained floor/roof is progress, not starter damage.
  return cell.state?.waterlogged === false && finalState?.waterlogged === true &&
    matchesNativeCell({ ...cell, state: { ...cell.state, waterlogged: true } }, block, { ...options, ignoreWater: false })
}

function direction (name, rotation = 0) {
  const i = CARDINAL.indexOf(name)
  return i < 0 ? name : CARDINAL[(i + turns(rotation)) % 4]
}

function transform (local, origin = ZERO, rotation = origin.rotation ?? 0) {
  let { x, y, z } = point(local)
  for (let i = 0; i < turns(rotation); i++) [x, z] = [-z, x]
  if (![origin.x, origin.y, origin.z, x, y, z].every(Number.isSafeInteger)) throw new Error('Waterguard origin and coordinates must be integer blocks')
  return { x: origin.x + x, y: origin.y + y, z: origin.z + z }
}

function stateAt (state, rotation) {
  return Object.fromEntries(Object.entries(state).map(([name, value]) => [name, typeof value === 'string' && CARDINAL.includes(value) ? direction(value, rotation) : value]))
}

function stageOf (source) {
  if (source.component.startsWith('rooftop.') || ['access.hatch', 'lighting.rooftop', 'lighting.shelter'].includes(source.component)) return 'B4'
  if (source.component.startsWith('entry.')) return 'B3'
  if (source.component === 'furniture' || source.component === 'storage') return 'B1'
  return 'B2'
}

const supports = cell => ['full_block', 'slab', 'stairs', 'wall'].includes(cell.shape)
const solid = block => block?.known === true && block.boundingBox === 'block' && !/air$|water|lava|(?:door|chest|bed|fence|wall|pane|ladder)$/.test(block.name ?? '') && Array.isArray(block.extra) && block.extra.length === 0

const caches = new Map()
function plan (origin = ZERO, rotation = origin.rotation ?? 0) {
  // A starter's home marker selects its temporary access adapter, not a
  // different final geometry. Never leak that marker through this cache.
  origin = { x: origin.x, y: origin.y, z: origin.z, blueprint: ID, rotation }
  const cacheKey = `${origin.x},${origin.y},${origin.z},${rotation}`
  if (caches.has(cacheKey)) return caches.get(cacheKey)
  const cells = BLUEPRINT.placements.map(source => {
    const definition = BLUEPRINT.palette[source.palette]
    return { id: source.id, position: transform(source.position, origin, rotation), local: point(source.position), item: definition.item, nativeItem: nativeName(definition.item), shape: definition.shape, state: stateAt(definition.semantic_state, rotation), component: source.component, source }
  })
  const cellById = new Map(cells.map(cell => [cell.id, cell])), cellByPosition = new Map(cells.map(cell => [key(cell.local), cell]))
  const assemblies = BLUEPRINT.assemblies.map(assembly => ({ ...assembly, positions: assembly.positions.map(p => transform(p, origin, rotation)), ...(assembly.front ? { front: direction(assembly.front, rotation) } : {}), ...(assembly.front_access ? { front_access: assembly.front_access.map(p => transform(p, origin, rotation)), frontAccess: assembly.front_access.map(p => transform(p, origin, rotation)) } : {}), ...(assembly.placement_anchor ? { placement_anchor: transform(assembly.placement_anchor, origin, rotation) } : {}), ...(assembly.egress_cells ? { egress_cells: assembly.egress_cells.map(p => transform(p, origin, rotation)) } : {}), ...(assembly.head_direction ? { head_direction: direction(assembly.head_direction, rotation) } : {}) }))
  const assemblyById = new Map(assemblies.map(a => [a.id, a])), anchorByCell = new Map()
  const placements = cells.filter(cell => cell.source.item_cost > 0).map(cell => {
    const assembly = assemblyById.get(cell.source.assembly_id)
    const expectedCells = assembly && assembly.type !== 'double_chest' ? assembly.creates.map(id => cellById.get(id)) : [cell]
    for (const made of expectedCells) anchorByCell.set(made.id, cell.id)
    const a = cell.source.attachment
    const support = a ? { position: transform(a.support_position, origin, rotation), face: direction(a.support_face, rotation) } : null
    const s = cell.state
    // Trapdoor's internal facing opposes player facing, but its open panel
    // is on that facing's opposite side: look toward the desired hinge.
    // https://apidoc.pmmp.io/db/dcf/_trapdoor_8php_source.html (place/shape)
    const look = cell.shape === 'trapdoor' ? s.hinge_side
      : s.head_direction ?? (s.front ? OPPOSITE[s.front] : s.high_side ?? (s.closed_plane_side ? OPPOSITE[s.closed_plane_side] : null))
    const priority = cell.component === 'shell.outer' ? 26 + (cell.local.y - 1) * 2 : cell.component === 'shell.inner' ? 27 + (cell.local.y - 1) * 2 : PHASE[cell.component] ?? (cell.component === 'furniture' ? 15 : 20)
    return { id: cell.id, kind: 'place', item: cell.item, nativeItem: cell.nativeItem, origin: { ...origin, blueprint: ID, rotation }, position: cell.position, cells: expectedCells.map(c => c.position), expectedCells, component: cell.component, stage: stageOf(cell.source), phase: cell.component === 'floor' ? 'foundation' : cell.component, local: cell.local, support, look, half: s.half ?? null, head: expectedCells.find(c => c.state.part === 'head')?.position ?? null, assemblyId: assembly?.id ?? null, pairedPosition: cell.source.paired_position ? transform(cell.source.paired_position, origin, rotation) : null, dependencies: [], priority }
  })
  const byId = new Map(placements.map(step => [step.id, step]))
  const wetByCell = new Map()
  for (const group of BLUEPRINT.waterlogging.target_groups) for (const id of group.target_block_ids) wetByCell.set(id, group.id)
  const waterlogging = BLUEPRINT.waterlogging.target_block_ids.map(id => {
    const base = byId.get(id), group = wetByCell.get(id)
    return { ...base, id: `water:${id}`, kind: 'waterlog', item: 'water_bucket', nativeItem: 'minecraft:water_bucket', group, stage: group === 'floor_and_bridge' ? 'B2' : 'B3', dependencies: [id], priority: base.priority + 0.1 }
  })
  const toggles = placements.filter(s => s.expectedCells[0].shape === 'trapdoor').map(base => ({ ...base, id: `toggle:${base.id}`, kind: 'toggle', item: null, nativeItem: null, open: base.expectedCells[0].state.open, dependencies: [base.id], priority: base.priority + 0.2 }))
  for (const step of [...waterlogging, ...toggles]) byId.set(step.id, step)
  const depend = (step, id) => { if (id && id !== step.id && !step.dependencies.includes(id)) step.dependencies.push(id) }
  for (const step of placements) {
    for (const cell of step.expectedCells) {
      const below = cellByPosition.get(key({ ...cell.local, y: cell.local.y - 1 }))
      // A roof can grow sideways from the stone shell. A chest or bed under
      // it is not a required support and must not pull later storage into B1.
      const structuralBelow = below && (supports(below) || cell.component === 'storage' && below.component === 'storage' || cell.shape === 'ladder' && below.shape === 'ladder')
      if (structuralBelow) {
        depend(step, anchorByCell.get(below.id))
        // Filled floor/roof cells must be inspected BEFORE another block
        // covers their accessible surface. Outer armour is filled sideways.
        if (['floor_and_bridge', 'defensive_roof'].includes(wetByCell.get(below.id))) depend(step, `water:${below.id}`)
      }
    }
    const supportSource = step.expectedCells[0].source.attachment
    if (supportSource) depend(step, anchorByCell.get(cellByPosition.get(key(point(supportSource.support_position)))?.id))
  }
  // The outward-high stairs are placed while their inside standing cells
  // are still clear. Each finished inner-wall layer then supplies the next
  // layer's walking ledge; building the whole inner wall first seals it off.
  for (let y = 1; y <= 3; y++) {
    const outer = placements.filter(s => s.component === 'shell.outer' && s.local.y === y)
    const inner = placements.filter(s => s.component === 'shell.inner' && s.local.y === y)
    for (const wall of inner) for (const armour of outer) depend(wall, armour.id)
    if (y > 1) for (const armour of outer) for (const previous of placements.filter(s => s.component === 'shell.inner' && s.local.y === y - 1)) depend(armour, previous.id)
  }
  // Each horizontal suspended layer grows from supported cells. The dry
  // upper roof starts at the shaft's full backing block; a floor starts from
  // the site's retained surrounding ground, not from an invented air block.
  const anchorIds = new Set()
  for (const y of [...new Set(cells.map(c => c.local.y))].sort((a, b) => a - b)) {
    const layer = placements.filter(s => s.local.y === y && supports(s.expectedCells[0]))
    const waiting = new Set(layer)
    for (const s of layer) if (y === 0 || !(s.expectedCells[0].shape === 'slab' && s.half === 'upper') && s.dependencies.some(id => byId.get(id)?.local.y < y)) { anchorIds.add(s.id); waiting.delete(s) }
    for (;;) {
      let added = 0
      for (const s of waiting) {
        const neighbor = Object.values(DELTA).map(([dx, , dz]) => cellByPosition.get(key({ x: s.local.x + dx, y, z: s.local.z + dz })))
          .filter(c => c && supports(c) && anchorIds.has(anchorByCell.get(c.id)))
          .sort((a, b) => Number(a.component === 'entry.shell' && a.local.z === 13) - Number(b.component === 'entry.shell' && b.local.z === 13))[0]
        if (!neighbor) continue
        depend(s, anchorByCell.get(neighbor.id))
        const dx = s.local.x - neighbor.local.x, dz = s.local.z - neighbor.local.z
        const face = dx > 0 ? 'east' : dx < 0 ? 'west' : dz > 0 ? 'south' : 'north'
        s.preferredSupport = { position: neighbor.position, face: direction(face, rotation) }
        anchorIds.add(s.id); waiting.delete(s); added++
      }
      if (!added) break
    }
    if (waiting.size) throw new Error(`Waterguard layer has unsupported cells: ${[...waiting].map(s => s.id).join(', ')}`)
  }
  const floor = placements.filter(s => s.component === 'floor')
  const roof = placements.filter(s => s.component === 'roof.defensive' || s.component === 'access.dry_shaft_collar' && s.local.y === 4)
  // These short south-facing stair columns become inaccessible when the
  // entry's side walls close behind them. Their north backing is the dry
  // inner wall; retain the south access until each water layer is received.
  const closesEntryWater = s => s.component === 'entry.shell' && [10, 11, 15].includes(s.local.x) && s.local.z === 13
  const inner = placements.filter(s => s.component === 'shell.inner' || s.component === 'entry.shell' && s.expectedCells[0].shape === 'full_block' && !closesEntryWater(s))
  for (const step of waterlogging) for (const base of step.group === 'floor_and_bridge' ? floor : step.group === 'defensive_roof' ? roof : inner) depend(step, base.id)
  for (const closure of placements.filter(s => closesEntryWater(s) && s.local.y <= 3)) depend(closure, `water:stairs-${closure.local.x}-${closure.local.y}-12`)
  for (const y of [2, 3]) depend(byId.get(`wall-0-${y}-0`), `stairs-1-${y}-0`)
  depend(byId.get('cobblestone-0-4-0'), 'cobblestone-1-4-0')
  depend(byId.get('stairs-13-3-12'), 'stairs-12-3-12')
  byId.get('stairs-13-3-12').preferredSupport = { position: transform([12, 3, 12], origin, rotation), face: direction('east', rotation) }
  // The first climb needs its hatch and landing before the rest of the deck.
  // (14,5,9) is a ladder, not a full side support: grow the four upper slabs
  // around it from (15,5,9), using received side faces throughout.
  const accessFirst = ['cobblestone-15-6-9', 'roof-hatch', 'dry_upper_slab-15-5-8', 'dry_upper_slab-14-5-8', 'dry_upper_slab-13-5-8', 'dry_upper_slab-13-5-9']
  for (const [index, id] of accessFirst.entries()) {
    const step = byId.get(id)
    step.priority = 48 + index / 10
    depend(step, 'ladder-5')
    for (const collar of placements.filter(s => s.component === 'access.dry_shaft_collar')) depend(step, collar.id)
  }
  byId.get('toggle:roof-hatch').priority = 48.15
  // Keep the original construction stairs usable while building the shell.
  // Before roofing over them, establish the permanent ladder and its dry
  // standing collar. The few roof supports in that dependency closure are
  // built first from the received starter stair/roof; all other roof cells
  // wait until a second ascent/descent route exists.
  const sideSupport = (id, supportId, side) => {
    const step = byId.get(id), support = byId.get(supportId)
    step.dependencies = step.dependencies.filter(id => byId.get(id)?.local.y !== step.local.y)
    depend(step, supportId)
    step.preferredSupport = { position: support.position, face: direction(side, rotation) }
  }
  // Grow the collar west from the received east wall. The generic layer
  // spanning tree approaches from the north and would roof over the very
  // staircase needed to construct the collar.
  sideSupport('cobblestone-14-4-8', 'lower_slab-15-4-8', 'west')
  sideSupport('lower_slab-13-4-10', 'cobblestone-14-4-10', 'west')
  sideSupport('cobblestone-13-4-9', 'lower_slab-13-4-10', 'north')
  const constructionAccessSteps = BLUEPRINT.development_policy.iron_free_starter.construction_access_step_ids.map(id => byId.get(id))
  const accessDependencies = new Set()
  const prioritizeAccess = step => {
    if (!step || accessDependencies.has(step.id)) return
    accessDependencies.add(step.id)
    step.priority = Math.min(step.priority, 39.5)
    for (const id of step.dependencies) prioritizeAccess(byId.get(id))
  }
  for (const step of constructionAccessSteps) prioritizeAccess(step)
  for (const step of roof) if (!accessDependencies.has(step.id)) {
    for (const access of constructionAccessSteps) depend(step, access.id)
  }
  const chestAssemblies = assemblies.filter(a => a.type === 'double_chest').sort((a, b) => {
    const ap = cellById.get(a.block_ids[0]).local, bp = cellById.get(b.block_ids[0]).local
    return ap.y - bp.y || (Math.abs(ap.x - 13) + Math.abs(ap.z - 10)) - (Math.abs(bp.x - 13) + Math.abs(bp.z - 10)) || bp.z - ap.z || bp.x - ap.x
  })
  const chestPairs = chestAssemblies.map((a, index) => {
    const pair = a.placement_order.map(id => byId.get(id))
    depend(pair[1], pair[0].id)
    pair.forEach(step => { step.storageIndex = index; step.priority = 20 + index / 100; step.stage = index < 2 ? 'B1' : 'B2' })
    Object.assign(pair, { id: a.id, frontAccess: a.frontAccess, slotCount: 54 })
    return pair
  })
  const compare = (a, b) => a.priority - b.priority || a.local.y - b.local.y || a.local.z - b.local.z || a.local.x - b.local.x || a.id.localeCompare(b.id)
  const indegree = new Map(), children = new Map(), available = [], ordered = []
  for (const step of byId.values()) {
    indegree.set(step.id, step.dependencies.length)
    for (const id of step.dependencies) {
      if (!byId.has(id)) throw new Error(`Waterguard dependency is missing: ${id}`)
      if (!children.has(id)) children.set(id, [])
      children.get(id).push(step)
    }
    if (!step.dependencies.length) available.push(step)
  }
  available.sort(compare)
  while (available.length) {
    const next = available.shift(); ordered.push(next)
    for (const child of children.get(next.id) ?? []) {
      const left = indegree.get(child.id) - 1; indegree.set(child.id, left)
      if (left) continue
      let lo = 0, hi = available.length
      while (lo < hi) { const mid = (lo + hi) >>> 1; if (compare(available[mid], child) <= 0) lo = mid + 1; else hi = mid }
      available.splice(lo, 0, child)
    }
  }
  if (ordered.length !== byId.size) throw new Error(`Waterguard dependency cycle: ${[...indegree].filter(([, n]) => n > 0).slice(0, 8).map(([id]) => id).join(', ')}`)
  const value = { origin: { ...origin, blueprint: ID, rotation }, cells, byId, placements, waterlogging, toggles, steps: ordered, chestPairs, assemblies, floor, constructionAccessSteps }
  caches.set(cacheKey, value)
  if (caches.size > 8) caches.delete(caches.keys().next().value)
  return value
}

function standing (step, getBlock, options = {}) {
  return step.expectedCells.every(cell => matchesCell(cell, getBlock(cell.position.x, cell.position.y, cell.position.z), { ignoreWater: step.kind === 'place', ignoreOpen: step.kind === 'place', ignoreOccupancy: true, ...options }))
}

// A small pocket under a floor slab, closed by solid blocks on every side and below: the water a watered slab drips
// into it stays there. The fill of such a pocket cannot be reached once the slab is laid, and without this the last
// slab of the floor, water:upper_slab-0-0-4 over the two-cell pocket (15325, 77, 11508..11509), was never ready, and
// every later step of the build waited behind it (live 2026-12-02 07:45 JST).
const POCKET_CELLS = 8
function sealedPocket (read, start) {
  const hollow = block => block?.known === true && /^minecraft:(?:air|cave_air|void_air|water|flowing_water)$/.test(block.name ?? '') && Array.isArray(block.extra) && block.extra.length === 0
  if (!hollow(read(start))) return false
  const seen = new Set([key(start)]), queue = [start]
  for (let index = 0; index < queue.length; index++) {
    const at = queue[index]
    for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, -1, 0]]) {
      const next = { x: at.x + dx, y: at.y + dy, z: at.z + dz }, found = read(next)
      if (solid(found) || seen.has(key(next))) continue
      if (!hollow(found) || seen.size >= POCKET_CELLS) return false
      seen.add(key(next)); queue.push(next)
    }
  }
  return true
}

// Where a waterlogged cell's water would run out of the build: an open cell beside it or under it that is no cell of the
// blueprint, outside the footprint or under the floor, and not a small sealed pocket. The corner wall (local 0, 1, 0)
// was watered with the rim beside it open at y +1, and its water ran over the rim and down the slope west of the plot,
// where the Bot stood in it for twenty-five minutes unable to walk (live 2026-12-02 19:35-19:57 JST, the stream from
// (15325, 79, 11505) down to (15317, 69, 11505)). Those cells are curbed with cobblestone by the plot's preparation
// (waterguard-site.js), which runs before any other step; unknown ones are reported as unknown.
const FOOTPRINT = new Set(BLUEPRINT.footprint.xz_cells.map(([x, z]) => `${x},${z}`))
const SPILL = [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, -1, 0]]
const cellKeys = new WeakMap()
function spillCells (step, getBlock, prepared) {
  // Walls only: a wall is a post, open on every side, and its water ran out sideways (live, above). A stair of the outer
  // armour shows its full back to the outside; no stair has been seen to run out, and curbing all 183 would wall the
  // building in.
  if (step.kind !== 'waterlog' || !step.local || !/_wall$/.test(step.expectedCells?.[0]?.nativeItem ?? '')) return []
  const read = p => getBlock(p.x, p.y, p.z)
  if (!cellKeys.has(prepared)) cellKeys.set(prepared, new Set(prepared.cells.map(c => key(c.position))))
  const own = cellKeys.get(prepared), out = []
  for (const [dx, dy, dz] of SPILL) {
    const local = { x: step.local.x + dx, y: step.local.y + dy, z: step.local.z + dz }
    if (FOOTPRINT.has(`${local.x},${local.z}`) && local.y >= 0) continue
    const at = transform(local, prepared.origin), found = read(at)
    if (own.has(key(at))) continue
    if (found?.known !== true) { out.push({ position: at, unknown: true }); continue }
    const runs = /^minecraft:(?:air|cave_air|void_air|water|flowing_water)$/.test(found.name ?? '') && Array.isArray(found.extra) && found.extra.length === 0
    if (runs && !sealedPocket(read, at)) out.push({ position: at, unknown: false })
  }
  return out
}

function environmentReady (step, getBlock, prepared) {
  const read = p => getBlock(p.x, p.y, p.z)
  if (step.kind !== 'waterlog') return true
  if (step.group === 'floor_and_bridge') {
    const p = step.position
    if (!solid(read({ ...p, y: p.y - 1 })) && !sealedPocket(read, { ...p, y: p.y - 1 })) return false
  }
  if (['floor_and_bridge', 'outer_armor'].includes(step.group)) {
    // Dry full ground, or a received one-block drainage void with a solid
    // bottom, must surround the footprint. Unknown boundary is not drainage.
    const floorKeys = new Set(prepared.floor.map(s => key(s.position)))
    for (const base of prepared.floor) for (const [dx, , dz] of Object.values(DELTA)) {
      const outside = { x: base.position.x + dx, y: base.position.y, z: base.position.z + dz }
      if (floorKeys.has(key(outside))) continue
      const found = read(outside)
      if (solid(found)) continue
      if (found?.known !== true || !/minecraft:(?:air|cave_air|void_air|water|flowing_water)$/.test(found.name ?? '') || !solid(read({ ...outside, y: outside.y - 1 }))) return false
    }
  }
  if (step.group === 'defensive_roof') {
    for (const local of BLUEPRINT.access.roof_ladder.positions) {
      const at = transform(local, prepared.origin), found = read(at)
      if (found?.known !== true || !Array.isArray(found.extra) || found.extra.length || !/^minecraft:(?:air|cave_air|void_air|ladder)$/.test(found.name ?? '')) return false
    }
  }
  return true
}

function ready (step, getBlock, { origin = step.origin ?? ZERO, rotation = origin.rotation ?? 0, prepared = plan(origin, rotation), checkEnvironment = true } = {}) {
  return step.dependencies.every(id => { const dependency = prepared.byId.get(id); return dependency && standing(dependency, getBlock) }) && (!checkEnvironment || environmentReady(step, getBlock, prepared))
}

function remaining (getBlock, origin = ZERO, { rotation = origin.rotation ?? 0, kind = null, chestLimit = 30 } = {}) {
  return plan(origin, rotation).steps.filter(step => (!kind || step.kind === kind) && (step.storageIndex == null || step.storageIndex < chestLimit) && !standing(step, getBlock))
}

function inspect (getBlock, origin = ZERO, options = {}) {
  const p = plan(origin, options.rotation ?? origin.rotation ?? 0), missing = p.steps.filter(s => !standing(s, getBlock))
  const unsettled = p.cells.filter(c => !matchesCell(c, getBlock(c.position.x, c.position.y, c.position.z), { ignoreOccupancy: true }))
  return { id: ID, hash: HASH, totalCells: p.cells.length, placementCount: p.placements.length, waterloggingCount: p.waterlogging.length, toggleCount: p.toggles.length, placed: p.placements.filter(s => standing(s, getBlock)).length, waterlogged: p.waterlogging.filter(s => standing(s, getBlock)).length, configured: p.toggles.filter(s => standing(s, getBlock)).length, unknown: p.cells.filter(c => getBlock(c.position.x, c.position.y, c.position.z)?.known !== true).length, missing, unsettled, geometryComplete: missing.length === 0 && unsettled.length === 0, containerVerificationRequired: true }
}

module.exports = { sealedPocket, spillCells, BLUEPRINT, ID, HASH, LEGACY_HASHES, isCompatibleHash, isWaterguardOrigin, transform, direction, plan, placements: (origin, rotation) => plan(origin, rotation).placements, waterloggingSteps: (origin, rotation) => plan(origin, rotation).waterlogging, steps: (origin, rotation) => plan(origin, rotation).steps, chestPairs: (origin, rotation) => plan(origin, rotation).chestPairs, assemblies: (origin, rotation) => plan(origin, rotation).assemblies, matchesCell, propertiesFor, nativeName, waterState, standing, stepMatches: standing, ready, remaining, inspect }
