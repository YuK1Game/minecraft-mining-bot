'use strict'

const { createHash } = require('node:crypto')
const { nextLayerId, MAX_LAYERS } = require('./mine-layers')
const { scheduleSteps } = require('./mine-schedule')
// ladderMove permits at most 192 vertical blocks. A lower bottom-slab stand
// is half a block below its layer Y, leaving 191 whole blocks for the shaft.
const MAX_SHAFT_DEPTH = 191
// The longest side a plan may have. Sites up to 128x128 keep the entrance,
// shaft and full storage room within the initially received view radius while
// outer corridors are verified live cell-by-cell as the Bot approaches them.
const MAX_SIDE = 128
const MAX_STORAGE_PAIRS = 16
const EXTENSION_HORIZON = 52
// Main (width 2 x (height 3 + 1 floor)) + branches (width/3 rows x (height 2 + 1 floor) = width) + lobby/veins.
const defaultDropEstimate = (width, length) => Math.ceil(length * (8 + width) + 320)
const DIRECTIONS = Object.freeze({ east: { x: 1, z: 0 }, south: { x: 0, z: 1 }, west: { x: -1, z: 0 }, north: { x: 0, z: -1 } })
const key = p => `${p.x},${p.y},${p.z}`
const faceOf = p => p.x === 1 ? 5 : p.x === -1 ? 4 : p.z === 1 ? 3 : 2
const integer = p => p && ['x', 'y', 'z'].every(k => Number.isSafeInteger(p[k]))
const copy = value => structuredClone(value)
const indicesByPlan = new WeakMap()

function point (plan, u, y, v) {
  const f = DIRECTIONS[plan.site.direction], r = { x: -f.z, z: f.x }
  return { x: plan.site.anchor.x + f.x * u + r.x * v, y, z: plan.site.anchor.z + f.z * u + r.z * v }
}
function shaftSurfaceLayout (site) {
  const plan = { site }, mid = Math.floor((site.width - 2) / 2), y = site.surfaceY
  const columns = [[0, mid], [1, mid], [0, mid + 1], [1, mid + 1]].map(([u, v]) => {
    const p = point(plan, u, 0, v)
    return { x: p.x, z: p.z }
  })
  const approach = point(plan, 2, y, mid), landing = point(plan, 0, y, mid - 1)
  return { columns, approach: { ...approach, x: approach.x + 0.5, z: approach.z + 0.5 },
    topLanding: { ...landing, x: landing.x + 0.5, z: landing.z + 0.5 }, entryTorch: point(plan, 1, y, mid - 1) }
}
function local (plan, p) {
  const f = DIRECTIONS[plan.site.direction], dx = p.x - plan.site.anchor.x, dz = p.z - plan.site.anchor.z
  return { u: dx * f.x + dz * f.z, v: -dx * f.z + dz * f.x, y: p.y }
}
function lineLength (segment) { return Math.abs(segment.to.x - segment.from.x) + Math.abs(segment.to.z - segment.from.z) + 1 }
function along (segment) {
  return { x: Math.sign(segment.to.x - segment.from.x), z: Math.sign(segment.to.z - segment.from.z) }
}
function segmentPoint (segment, index, across = 0, dy = 0) {
  const f = segment.forward ?? along(segment), r = segment.right ?? { x: -f.z, z: f.x }
  return { x: segment.from.x + f.x * index + r.x * across, y: segment.from.y + dy, z: segment.from.z + f.z * index + r.z * across }
}
function inSegment (segment, p) {
  const f = segment.forward, r = segment.right, dx = p.x - segment.from.x, dz = p.z - segment.from.z
  const u = dx * f.x + dz * f.z, v = dx * r.x + dz * r.z
  return u >= 0 && u < lineLength(segment) && v >= 0 && v < segment.width && Number.isInteger(u) && Number.isInteger(v)
}

// Y is the lowest excavated cell; the bottom slab occupies Y-1 and supports
// feet at Y-0.5. The saved plan contains lines, never a whole terrain snapshot.
function createMineGeometry ({ scope, anchor, direction = 'east', width = 24, length = 24, surfaceY, upperY = 16, lowerY = null, expectedDrops = {}, cargoSlots = 43, progressive = false } = {}) {
  const hasLower = lowerY != null, bottomY = hasLower ? lowerY : upperY
  if (!scope?.profile || !scope.realmId || scope.dimension !== 'overworld' || !anchor || !Number.isSafeInteger(anchor.x) || !Number.isSafeInteger(anchor.z) || !DIRECTIONS[direction] || ![width, length].every(n => Number.isInteger(n) && n >= 12 && n <= MAX_SIDE) || ![surfaceY, upperY, bottomY].every(Number.isInteger) || surfaceY < upperY + 3 || hasLower && upperY < lowerY + 6 || bottomY < -60 || surfaceY > 316 || !Number.isInteger(cargoSlots) || cargoSlots < 1 || cargoSlots > 54) throw Error('MINE_GEOMETRY_INVALID')
  if (surfaceY - bottomY > MAX_SHAFT_DEPTH) throw Error('MINE_SHAFT_DEPTH_EXCEEDED')
  const plan = { version: 1, scope: copy(scope), site: { anchor: { ...anchor }, direction, width, length, surfaceY }, layers: [{ id: 'upper', y: upperY }, ...(hasLower ? [{ id: 'lower', y: lowerY }] : [])], segments: [], storage: [], finish: { floor: 'bottom_slab', torchSpacing: 6, storageTorchSpacing: 4, lightTarget: 8 }, vein: { radius: 3, maxBlocks: 32 }, ...(!hasLower ? { revision: 1, lowerPending: true } : {}) }
  if (progressive) plan.schedule = Object.fromEntries(plan.layers.map(layer => [layer.id, 'progressive_v1']))
  const mid = Math.floor((width - 2) / 2), f = DIRECTIONS[direction], r = { x: -f.z, z: f.x }
  const add = (layer, kind, id, u0, v0, u1, v1, w, h, walkOffset = 0) => {
    const from = point(plan, u0, layer.y, v0), to = point(plan, u1, layer.y, v1)
    const forward = u0 === u1 && v0 !== v1 ? { x: r.x * Math.sign(v1 - v0), z: r.z * Math.sign(v1 - v0) } : f
    plan.segments.push({ id: `${layer.id}:${id}`, layer: layer.id, kind, from, to, width: w, height: h, forward, right: { x: -forward.z, z: forward.x }, walkOffset })
  }
  for (const layer of plan.layers) {
    // Design allowance: excavated rock (including floor slab cuts) plus bounded vein drops.
    // 43 usable slots per 54-slot pair leave room for item types and uneven stack sizes.
    const estimate = expectedDrops[layer.id] ?? defaultDropEstimate(width, length)
    if (!Number.isSafeInteger(estimate) || estimate < 0) throw Error('MINE_DROP_ESTIMATE_INVALID')
    const estimatedDropStacks = Math.ceil(estimate / 64), cargo = Math.max(1, Math.ceil(estimatedDropStacks / cargoSlots)), pairCount = cargo + 1
    if (pairCount > MAX_STORAGE_PAIRS) throw Error('MINE_STORAGE_CAPACITY_EXCEEDED')
    const roomLength = Math.max(4, (Math.ceil(pairCount / 2) - 1) * 3 + 2), roomEnd = 1 + roomLength
    if (roomEnd + 4 >= length) throw Error('MINE_STORAGE_ROOM_TOO_LARGE')
    add(layer, 'storage', 'lobby', 2, mid - 3, roomEnd, mid - 3, 8, 3, 3)
    add(layer, 'main', 'main', roomEnd + 1, mid, length - 1, mid, 2, 3)
    const pairs = []
    for (let i = 0; i < pairCount; i++) {
      const side = i % 2, u = 2 + Math.floor(i / 2) * 3, v = side ? mid + 3 : mid - 2
      pairs.push({ id: `${layer.id}:${i === cargo ? 'supply' : `cargo-${i}`}`, purpose: i === cargo ? 'supply' : 'cargo', positions: [point(plan, u, layer.y, v), point(plan, u + 1, layer.y, v)], facing: side ? { x: -r.x, z: -r.z } : { ...r } })
    }
    plan.storage.push({ layer: layer.id, pairs, estimatedDrops: estimate, estimatedDropStacks, cargoSlots, access: { from: point(plan, 2, layer.y, mid), to: point(plan, roomEnd, layer.y, mid) } })
    for (let u = roomEnd + 2; u < length - 1; u += 3) {
      add(layer, 'branch', `branch-${u}-left`, u, mid - 1, u, 0, 1, 2)
      add(layer, 'branch', `branch-${u}-right`, u, mid + 2, u, width - 1, 1, 2)
    }
  }
  const { columns, approach, topLanding, entryTorch } = shaftSurfaceLayout(plan.site)
  const ladder = columns[0], back = point(plan, -1, 0, mid), backing = { x: back.x, z: back.z }
  plan.shaft = { topY: surfaceY, bottomY, columns, ladder: { ...ladder, face: faceOf(f), support: backing }, fillColumns: columns.slice(1),
    approach, topLanding,
    entryTorch: { position: entryTorch, support: { ...entryTorch, y: surfaceY - 1 }, face: 1, name: 'minecraft:torch' },
    landings: plan.layers.map(layer => ({ layer: layer.id, y: layer.y, clear: [point(plan, 1, layer.y, mid), point(plan, 1, layer.y + 1, mid)], floor: [{ position: point(plan, 1, layer.y - 1, mid), half: 'bottom' }], stand: { ...point(plan, 1, layer.y - 0.5, mid), x: point(plan, 1, layer.y, mid).x + 0.5, z: point(plan, 1, layer.y, mid).z + 0.5 } })) }
  plan.id = createHash('sha256').update(JSON.stringify(plan)).digest('hex').slice(0, 20)
  return plan
}

// An extension owns only the newly surveyed lower construction. The original
// mine identity and every upper line, chest, doorway and shaft column survive;
// received progress remains history and is not recertified by this change.
function extendMineGeometry (plan, { lowerY, expectedDrops = {}, resources = null, stacked = false, progressive = true, between = false } = {}) {
  if (!plan?.id || !plan.layers?.length || plan.layers.length >= MAX_LAYERS || plan.layers[0].id !== 'upper' || plan.shaft.bottomY !== Math.min(...plan.layers.map(layer => layer.y)) || !Number.isInteger(lowerY)) throw Error('MINE_EXTENSION_INVALID')
  if (between ? lowerY <= plan.shaft.bottomY || lowerY >= plan.layers[0].y || plan.layers.some(l => Math.abs(l.y - lowerY) < 6)
    : lowerY > plan.shaft.bottomY - 6) throw Error('MINE_EXTENSION_INVALID')
  const id = nextLayerId(plan)
  // Intermediate floors serve observed seams. Keep the site's width and
  // shaft, and size their new rooms and lines to the forward survey.
  const length = between ? Math.min(plan.site.length, EXTENSION_HORIZON) : plan.site.length
  const candidate = createMineGeometry({ scope: plan.scope, ...plan.site, length, upperY: plan.layers[0].y, lowerY,
    expectedDrops: { upper: plan.storage.find(room => room.layer === 'upper')?.estimatedDrops, lower: expectedDrops[id] ?? expectedDrops.lower } })
  if (candidate.layers.length !== 2) throw Error('MINE_EXTENSION_INVALID')
  const rename = value => ({ ...value, ...(value.id ? { id: value.id.replace(/^lower(?=:|$)/, id) } : {}), ...(value.layer ? { layer: id } : {}) })
  const layer = { ...rename(candidate.layers.find(layer => layer.id === 'lower')), ...(resources ? { resources: [...resources] } : {}), ...(stacked ? { stacked: true } : {}) }
  if (between) layer.length = length
  const room = rename(candidate.storage.find(room => room.layer === 'lower'))
  room.pairs = room.pairs.map(rename)
  const { evaluation, ...previous } = copy(plan)
  return { ...previous, revision: (plan.revision ?? 1) + 1, lowerPending: false,
    ...(progressive ? { schedule: { ...plan.schedule, [id]: 'progressive_v1' } } : {}),
    layers: [...copy(plan.layers), layer],
    segments: [...copy(plan.segments), ...candidate.segments.filter(segment => segment.layer === 'lower').map(rename)],
    storage: [...copy(plan.storage), room],
    shaft: { ...copy(plan.shaft), bottomY: Math.min(plan.shaft.bottomY, lowerY), landings: [...copy(plan.shaft.landings), rename(candidate.shaft.landings.find(landing => landing.layer === 'lower'))] } }
}

function mineSteps (plan, { layer = null } = {}) {
  if (plan?.version !== 1 || !Array.isArray(plan.segments) || layer != null && !plan.layers.some(item => item.id === layer)) throw Error('MINE_PLAN_INVALID')
  const result = []
  for (const segment of plan.segments) if (layer == null || segment.layer === layer) {
    for (let offset = 0; offset < lineLength(segment); offset += 3) result.push({ id: `${segment.id}:${offset}`, segmentId: segment.id, layer: segment.layer, kind: segment.kind, offset, count: Math.min(3, lineLength(segment) - offset) })
  }
  return scheduleSteps(plan, layer, result)
}

// Reverse the three-block step layout for a body cell. A side opening
// may touch more than one segment, so any matching prefix suffices.
function prefixContains (plan, layer, prefix, p) {
  for (const s of plan.segments) {
    if (s.layer !== layer || p.y < s.from.y || p.y >= s.from.y + s.height || !inSegment(s, p)) continue
    const offset = (p.x - s.from.x) * s.forward.x + (p.z - s.from.z) * s.forward.z
    if (prefix.has(`${s.id}:${offset - offset % 3}`)) return true
  }
  return false
}

function belowChest (plan, p) {
  for (const room of plan.storage) for (const pair of room.pairs) {
    for (const chest of pair.positions) if (chest.y === p.y + 1 && chest.x === p.x && chest.z === p.z) return true
  }
  return false
}

function stepCells (plan, step) {
  const segment = plan.segments.find(item => item.id === step?.segmentId)
  if (!segment || !Number.isInteger(step.offset) || step.offset < 0 || step.offset % 3 || step.id !== `${segment.id}:${step.offset}` || step.layer !== segment.layer || step.count !== Math.min(3, lineLength(segment) - step.offset) || step.count < 1) throw Error('MINE_STEP_INVALID')
  const clear = [], floor = [], torch = [], protectedCells = []
  for (let i = step.offset; i < step.offset + step.count; i++) for (let w = 0; w < segment.width; w++) {
    for (let y = 0; y < segment.height; y++) clear.push(segmentPoint(segment, i, w, y))
    const p = segmentPoint(segment, i, w, -1)
    if (!belowChest(plan, p)) floor.push({ position: p, half: 'bottom' })
    protectedCells.push(p)
  }
  const torchSpacing = segment.kind === 'storage' ? plan.finish.storageTorchSpacing : plan.finish.torchSpacing
  // Put the main's first torch at the end of its first three-block step. A
  // torch at offset zero leaves the far lane of the next step at light seven
  // until the following six-block torch has actually been installed.
  const torchPhase = segment.kind === 'main' ? 2 : 0
  for (let i = step.offset; i < step.offset + step.count; i++) if (i % torchSpacing === torchPhase || i === lineLength(segment) - 1) {
    for (const w of [0, segment.width - 1]) {
      const p = segmentPoint(segment, i, w, 1), sign = w === 0 ? -1 : 1
      const support = { x: p.x + segment.right.x * sign, y: p.y, z: p.z + segment.right.z * sign }
      if (plan.segments.some(other => support.y >= other.from.y && support.y < other.from.y + other.height && inSegment(other, support))) continue
      torch.push({ position: p, support, face: faceOf({ x: -segment.right.x * sign, z: -segment.right.z * sign }), name: 'minecraft:torch' })
      protectedCells.push(p, support)
      if (segment.kind !== 'storage') break
    }
  }
  const end = segmentPoint(segment, step.offset + step.count - 1, segment.walkOffset), before = segmentPoint(segment, step.offset - 1, segment.walkOffset)
  const feet = p => ({ x: p.x + 0.5, y: p.y - 0.5, z: p.z + 0.5 })
  return { clear, floor, torch, ladder: [], fill: [], stand: feet(end), approach: feet(before), protected: protectedCells }
}

// Every floor is one block below its layer; every wall torch and its
// support are one above. Build these three lookups together on first
// use of the level. No received terrain or construction status is cached.
function levelIndex (plan, y) {
  const layer = plan.layers.find(row => row.y === y)
  if (!layer) return null
  let indices = indicesByPlan.get(plan)
  if (!indices) indicesByPlan.set(plan, indices = new Map())
  let index = indices.get(y)
  if (index && index.segments === plan.segments && index.storage === plan.storage) return index
  index = { id: layer.id, segments: plan.segments, storage: plan.storage, targets: new Set(), supports: new Map(), floors: new Map() }
  for (const step of mineSteps(plan, { layer: layer.id })) {
    const cells = stepCells(plan, step)
    for (const torch of cells.torch) {
      index.targets.add(key(torch.position))
      const wall = key(torch.support)
      if (!index.supports.has(wall)) index.supports.set(wall, { torch, stepId: step.id })
    }
    for (const floor of cells.floor) {
      const cell = key(floor.position)
      if (!index.floors.has(cell)) index.floors.set(cell, step.id)
    }
  }
  indices.set(y, index)
  return index
}

const isMineTorchTarget = (plan, p) => levelIndex(plan, p.y - 1)?.targets.has(key(p)) ?? false
const floorStepOf = (plan, p) => integer(p) ? levelIndex(plan, p.y + 1)?.floors.get(key(p)) ?? null : null
const torchSupportOf = (plan, p) => integer(p) ? levelIndex(plan, p.y - 1)?.supports.get(key(p)) ?? null : null

function classifyMineCell (plan, p) {
  if (!integer(p)) return { allowedDig: false, protected: true, role: 'invalid' }
  if (plan.shaft.columns.some(c => c.x === p.x && c.z === p.z) && p.y >= plan.shaft.bottomY - 1 && p.y <= plan.shaft.topY + 2) return { allowedDig: false, protected: true, role: 'shaft' }
  for (const storage of plan.storage) for (const pair of storage.pairs) if (pair.positions.some(c => c.x === p.x && c.z === p.z && Math.abs(c.y - p.y) <= 1)) return { allowedDig: false, protected: true, role: 'storage', layer: storage.layer }
  const entry = plan.shaft.entryTorch, cell = key(p)
  if (entry && (key(entry.position) === cell || key(entry.support) === cell)) return { allowedDig: false, protected: true, role: 'lighting', layer: 'surface' }
  const light = levelIndex(plan, p.y - 1)
  if (light && (light.targets.has(cell) || light.supports.has(cell))) return { allowedDig: false, protected: true, role: 'lighting', layer: light.id }
  for (const segment of plan.segments) if (p.y >= segment.from.y - 1 && p.y < segment.from.y + segment.height && inSegment(segment, p)) {
    if (p.y === segment.from.y - 1) return { allowedDig: false, protected: true, role: 'floor', layer: segment.layer }
    if (p.y >= segment.from.y && p.y < segment.from.y + segment.height) return { allowedDig: true, protected: false, role: segment.kind, layer: segment.layer }
  }
  const at = local(plan, p), within = at.u >= 0 && at.u < plan.site.length && at.v >= 0 && at.v < plan.site.width
  return { allowedDig: false, protected: !within, role: within ? 'vein_candidate' : 'outside' }
}

// Expand an unstarted site plan (shaft-only, no lobby or corridors dug yet) to
// a larger rectangle while keeping the exact same shaft columns, ladder and entrance.
function upgradeMineGeometry (plan, { width = MAX_SIDE, length = MAX_SIDE } = {}) {
  if (!plan?.site || !DIRECTIONS[plan.site.direction] || !Array.isArray(plan.layers) || !plan.layers.length || plan.layers.length > 2) return null
  const { anchor, direction, width: oldWidth, length: oldLength, surfaceY } = plan.site
  if (oldWidth >= width && oldLength >= length) return null
  const f = DIRECTIONS[direction], r = { x: -f.z, z: f.x }
  const oldMid = Math.floor((oldWidth - 2) / 2), newMid = Math.floor((width - 2) / 2)
  const newAnchor = { x: anchor.x + r.x * (oldMid - newMid), z: anchor.z + r.z * (oldMid - newMid) }
  const upperY = plan.layers.find(l => l.id === 'upper')?.y
  const lowerY = plan.layers.find(l => l.id === 'lower')?.y ?? null
  if (!Number.isInteger(upperY)) return null
  const upgraded = createMineGeometry({ scope: plan.scope, anchor: newAnchor, direction, width, length, surfaceY, upperY, lowerY, progressive: true })
  upgraded.layers = copy(plan.layers)
  if (JSON.stringify(upgraded.shaft) !== JSON.stringify(plan.shaft)) return null
  const { id, ...identity } = upgraded
  upgraded.id = createHash('sha256').update(JSON.stringify(identity)).digest('hex').slice(0, 20)
  return upgraded
}

module.exports = { createMineGeometry, extendMineGeometry, upgradeMineGeometry, mineSteps, stepCells, prefixContains, classifyMineCell, isMineTorchTarget, torchSupportOf, floorStepOf, shaftSurfaceLayout, point, local, lineLength, segmentPoint, defaultDropEstimate, DIRECTIONS, MAX_SHAFT_DEPTH, MAX_SIDE, EXTENSION_HORIZON, MAX_STORAGE_PAIRS, key }
