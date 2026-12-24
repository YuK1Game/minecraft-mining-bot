'use strict'

const crypto = require('node:crypto')
const BLUEPRINT = require('./waterguard-starter-base.json')
const final = require('./waterguard-blueprint')
const { OPPOSITE } = require('./waterguard-state')

const ID = BLUEPRINT.id
const HASH = crypto.createHash('sha256').update(JSON.stringify({ palette: BLUEPRINT.palette, placements: BLUEPRINT.placements, assemblies: BLUEPRINT.assemblies, upgrade: BLUEPRINT.upgrade })).digest('hex')
const isStarter = origin => final.isWaterguardOrigin(origin) && origin.constructionStage === 'starter'
const key = p => `${p.x},${p.y},${p.z}`
const point = p => ({ x: p[0], y: p[1], z: p[2] })
const deltas = [[1, 0, 'east'], [-1, 0, 'west'], [0, 1, 'south'], [0, -1, 'north']]
const caches = new Map()

function plan (given = { x: 0, y: 0, z: 0 }, rotation = given.rotation ?? 0) {
  const stamp = `${given.x},${given.y},${given.z},${rotation}`
  if (caches.has(stamp)) return caches.get(stamp)
  const origin = { ...given, blueprint: final.ID, constructionStage: 'starter', rotation }
  const cells = BLUEPRINT.placements.map(source => {
    const definition = BLUEPRINT.palette[source.palette]
    const state = Object.fromEntries(Object.entries(definition.semantic_state).map(([k, v]) => [k, typeof v === 'string' ? final.direction(v, rotation) : v]))
    return { id: source.id, source, position: final.transform(source.position, origin), local: point(source.position), item: definition.item, nativeItem: final.nativeName(definition.item), shape: definition.shape, state, component: source.component }
  })
  const cellById = new Map(cells.map(c => [c.id, c])), cellByPosition = new Map(cells.map(c => [key(c.local), c]))
  const assemblies = BLUEPRINT.assemblies.map(a => ({ ...a, positions: a.positions.map(p => final.transform(p, origin)), ...(a.front ? { front: final.direction(a.front, rotation) } : {}), ...(a.front_access ? { front_access: a.front_access.map(p => final.transform(p, origin)), frontAccess: a.front_access.map(p => final.transform(p, origin)) } : {}), ...(a.head_direction ? { head_direction: final.direction(a.head_direction, rotation) } : {}), ...(a.placement_anchor ? { placement_anchor: final.transform(a.placement_anchor, origin) } : {}), ...(a.egress_cells ? { egress_cells: a.egress_cells.map(p => final.transform(p, origin)) } : {}) }))
  const assemblyById = new Map(assemblies.map(a => [a.id, a])), anchorByCell = new Map()
  const placements = cells.filter(c => c.source.item_cost > 0).map(cell => {
    const a = assemblyById.get(cell.source.assembly_id)
    const expectedCells = a && a.type !== 'double_chest' ? a.creates.map(id => cellById.get(id)) : [cell]
    for (const c of expectedCells) anchorByCell.set(c.id, cell.id)
    const s = cell.state, attachment = cell.source.attachment
    const priority = cell.component === 'floor' ? cell.shape === 'full_block' ? 0 : 10 : cell.component === 'furniture' ? 15 : cell.component === 'storage' ? 16 : cell.component === 'starter.scaffold' ? 20 + cell.local.y : cell.component === 'starter.wall' ? 25 + cell.local.y : cell.component === 'roof.defensive' ? 35 : cell.shape === 'door' ? 40 : 45
    return { id: cell.id, kind: 'place', item: cell.item, nativeItem: cell.nativeItem, origin, position: cell.position, cells: expectedCells.map(c => c.position), expectedCells, component: cell.component, stage: 'B1', phase: cell.component === 'floor' ? 'foundation' : cell.component, local: cell.local, temporary: cell.source.temporary === true,
      support: attachment ? { position: final.transform(attachment.support_position, origin), face: final.direction(attachment.support_face, rotation) } : null,
      look: s.head_direction ?? (s.front ? OPPOSITE[s.front] : s.closed_plane_side ? OPPOSITE[s.closed_plane_side] : null), half: s.half ?? null,
      head: expectedCells.find(c => c.state.part === 'head')?.position ?? null, assemblyId: a?.id ?? null, pairedPosition: cell.source.paired_position ? final.transform(cell.source.paired_position, origin) : null, dependencies: [], priority }
  })
  const byId = new Map(placements.map(s => [s.id, s])), at = local => byId.get(anchorByCell.get(cellByPosition.get(key(local))?.id))
  const depend = (s, dependency) => { if (dependency && dependency.id !== s.id && !s.dependencies.includes(dependency.id)) s.dependencies.push(dependency.id) }
  const supportFrom = (s, other) => {
    const dx = s.local.x - other.local.x, dz = s.local.z - other.local.z
    const face = dx > 0 ? 'east' : dx < 0 ? 'west' : dz > 0 ? 'south' : 'north'
    depend(s, other)
    s.preferredSupport = { position: other.position, face: final.direction(face, rotation) }
  }
  const floor = placements.filter(s => s.component === 'floor'), reached = new Set(floor.filter(s => s.expectedCells[0].shape === 'full_block').map(s => s.id))
  const waiting = new Set(floor.filter(s => !reached.has(s.id)))
  // Full dry plinths can be placed on the known natural subfloor. Every
  // upper slab then grows from an actual side face; no upper slab is sent
  // against the top of the subfloor (which would create a lower slab).
  for (;;) {
    let changed = false
    for (const s of waiting) {
      const neighbor = deltas.map(([dx, dz]) => at({ x: s.local.x + dx, y: 0, z: s.local.z + dz })).find(v => v && reached.has(v.id))
      if (!neighbor) continue
      supportFrom(s, neighbor); reached.add(s.id); waiting.delete(s); changed = true
    }
    if (!changed) break
  }
  if (waiting.size) throw new Error('Starter floor is disconnected from its dry plinth supports')
  for (const step of placements.filter(s => s.component !== 'floor')) {
    for (const cell of step.expectedCells) {
      const below = at({ x: cell.local.x, y: cell.local.y - 1, z: cell.local.z })
      if (below && below.component !== 'furniture' && below.component !== 'storage') depend(step, below)
    }
    if (step.support) depend(step, at(point(step.expectedCells[0].source.attachment.support_position)))
    if (step.component === 'starter.wall' && step.local.x === 12 && step.local.z === 9 && step.local.y === 3) supportFrom(step, at({ x: 12, y: 3, z: 8 }))
  }
  const roof = placements.filter(s => s.component === 'roof.defensive')
  const firstRoof = byId.get(BLUEPRINT.access.construction_stairs.first_roof_cell_id)
  const roofReached = new Set([firstRoof.id]), roofWaiting = new Set(roof.filter(s => s !== firstRoof))
  for (const stair of placements.filter(s => s.component === 'starter.scaffold')) depend(firstRoof, stair)
  let roofOrder = 0
  firstRoof.priority = 35
  for (;;) {
    let changed = false
    for (const s of roofWaiting) {
      const neighbor = deltas.map(([dx, dz]) => at({ x: s.local.x + dx, y: 4, z: s.local.z + dz })).find(v => v && roofReached.has(v.id))
      if (!neighbor) continue
      supportFrom(s, neighbor); s.priority = 35 + (++roofOrder) / 1000; roofReached.add(s.id); roofWaiting.delete(s); changed = true
    }
    if (!changed) break
  }
  if (roofWaiting.size) throw new Error('Starter roof is disconnected from its construction stair landing')
  // A chest is opened from the floor in front of it, and the Bot gets there through the door: those floor cells are laid
  // before the chest. With only the cells below as dependencies, the first pair stood while the doorway's floor was
  // still air (the chests were in hand, the slabs were not), and the pair could not be opened to be proved (live
  // 2026-12-24 13:09-13:50 JST, chest-2-4-0 at (230..231,118,128), floor (231..233,117,129) air).
  const floorAt = new Map(placements.filter(s => s.component === 'floor').map(s => [key(s.position), s]))
  const entry = [BLUEPRINT.access.main_entry.interior_landing, BLUEPRINT.access.main_entry.approach].map(p => at({ x: p[0], y: p[1] - 1, z: p[2] }))
  const chestPairs = final.plan(origin).chestPairs.slice(0, 2).map((original, index) => {
    const pair = original.map(s => byId.get(s.id))
    depend(pair[1], pair[0])
    const ways = [...original.frontAccess.map(p => floorAt.get(key({ ...p, y: p.y - 1 }))), ...entry]
    if (ways.some(step => !step)) throw new Error('Starter chest access floor is missing from the plan')
    pair.forEach(s => { s.storageIndex = index; s.priority = 16 + index / 100; for (const way of ways) depend(s, way) })
    return Object.assign(pair, { id: original.id, frontAccess: original.frontAccess, slotCount: 54 })
  })
  const pending = new Set(placements), ordered = [], done = new Set()
  const compare = (a, b) => a.priority - b.priority || a.local.y - b.local.y || a.local.z - b.local.z || a.local.x - b.local.x || a.id.localeCompare(b.id)
  while (pending.size) {
    const next = [...pending].filter(s => s.dependencies.every(id => done.has(id))).sort(compare)[0]
    if (!next) throw new Error('Starter dependency cycle or missing support')
    pending.delete(next); ordered.push(next); done.add(next.id)
  }
  const temporarySteps = placements.filter(s => s.temporary), scaffoldSteps = temporarySteps.filter(s => s.component === 'starter.scaffold')
  const value = { id: ID, stage: 'starter', hash: HASH, origin, cells, byId, placements, steps: ordered, waterlogging: [], toggles: [], chestPairs, assemblies, floor, temporarySteps, scaffoldSteps, earlyTemporarySteps: temporarySteps.filter(s => s.component !== 'starter.scaffold'), scaffoldReleaseIds: BLUEPRINT.upgrade.scaffold_release_ids, retainedSteps: placements.filter(s => !s.temporary), bounds: BLUEPRINT.footprint, access: BLUEPRINT.access }
  caches.set(stamp, value)
  if (caches.size > 8) caches.delete(caches.keys().next().value)
  return value
}

const standing = (step, getBlock, options) => final.standing(step, getBlock, options)
function inspect (getBlock, origin) {
  const p = plan(origin), missing = p.steps.filter(s => !standing(s, getBlock)), unsettled = p.cells.filter(c => !final.matchesCell(c, getBlock(c.position.x, c.position.y, c.position.z), { ignoreOccupancy: true }))
  return { id: ID, hash: HASH, missing, unsettled, totalCells: p.cells.length, placed: p.placements.length - missing.length, geometryComplete: !missing.length && !unsettled.length, containerVerificationRequired: true }
}

module.exports = { BLUEPRINT, ID, HASH, isStarter, plan, standing, inspect, placements: origin => plan(origin).placements, chestPairs: origin => plan(origin).chestPairs, remaining: (getBlock, origin) => plan(origin).steps.filter(s => !standing(s, getBlock)) }
