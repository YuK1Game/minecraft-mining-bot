'use strict'

// The regular mining action only admits the exact temporary construction
// cell named by a saved Waterguard removal intention. A blueprint coordinate
// or a matching block alone never grants permission to demolish it.
const model = require('../modes/house/waterguard-blueprint')
const starter = require('../modes/house/waterguard-starter-blueprint')
const { stationScope } = require('./station-recovery')
const { toolState } = require('../quarry/quarry-rules')
const { DISPOSABLE_MAX_TIER } = require('../modes/dig-tool')
const { visibleWaterguardFace, receivedFaceContains, NORMAL } = require('./waterguard-geometry')
const { interactionSightError } = require('./interaction-sight')
const AIR = /^minecraft:(?:air|cave_air|void_air)$/
const same = (a, b) => ['x', 'y', 'z'].every(axis => a?.[axis] === b?.[axis])
const fail = message => { throw new Error(`Waterguard temporary removal: ${message}`) }
const originOf = origin => ({ x: origin.x, y: origin.y, z: origin.z, rotation: origin.rotation ?? 0, blueprint: model.ID })
const ownershipKey = (origin, sourceId) => `${starter.HASH}:${origin.x},${origin.y},${origin.z}:${origin.rotation ?? 0}:${sourceId}`

function temporaryScope (state) {
  stationScope(state) // Same observed inventory, connection and living-player prerequisites.
  if (state.dimension !== 'overworld') fail('the construction is in the overworld')
  return JSON.stringify([state.profile, state.realm.id, state.dimension, state.connectionId, state.startedAt, String(state.runtimeEntityId), state.lifecycle.deathId])
}

function temporaryTarget (value) {
  const origin = value?.origin
  if (value?.accessPreparation !== 'waterguard_temporary' ||
      !['x', 'y', 'z'].every(axis => Number.isSafeInteger(value?.[axis]) && Math.abs(value[axis]) <= 30000000 && Number.isSafeInteger(origin?.[axis]) && Math.abs(origin[axis]) <= 30000000) ||
      origin?.blueprint !== model.ID || ![0, 90, 180, 270].includes(origin.rotation ?? 0) || value.blueprintHash !== starter.HASH ||
      typeof value.sourceId !== 'string' || value.sourceId.length > 100 || value.ownershipKey !== ownershipKey(origin, value.sourceId) ||
      typeof value.expectedName !== 'string' || !Number.isSafeInteger(value.expectedRuntimeId) || value.expectedRuntimeId < 0 || value.expectedRuntimeId > 4294967295) fail('an exact owned blueprint cell and received runtime ID are required')
  const at = originOf(origin), step = starter.plan(at).temporarySteps.find(step => step.id === value.sourceId)
  if (!step || !same(step.position, value) || !['full_block', 'slab', 'door'].includes(step.expectedCells[0].shape) ||
      !require('../modes/house/waterguard-state').itemMatches(step.item, value.expectedName)) fail('only removable owned walls, dry roof edges, stairs and the wooden door are allowed')
  return { x: value.x, y: value.y, z: value.z, accessPreparation: 'waterguard_temporary', origin: at, sourceId: step.id,
    blueprintHash: starter.HASH, expectedName: value.expectedName, expectedRuntimeId: value.expectedRuntimeId, ownershipKey: value.ownershipKey }
}

function verifyOwnedWaterguardTemporary ({ shared, state, target, block, getBlock }) {
  try {
    const request = temporaryTarget(target), checkpoint = shared?.playerWaterguard, pending = checkpoint?.pending, progress = checkpoint?.starter
    if (!checkpoint?.origin || !same(checkpoint.origin, request.origin) || (checkpoint.origin.rotation ?? 0) !== request.origin.rotation ||
        checkpoint.blueprint !== model.ID || !model.isCompatibleHash(checkpoint.hash) || progress?.hash !== starter.HASH ||
        progress.upgrade?.started !== true || progress.upgrade.completed || !progress.owned?.includes(request.sourceId) || progress.upgrade.removed?.includes(request.sourceId) ||
        pending?.action !== 'remove' || pending.stepId !== `remove:${request.sourceId}` || !same(pending.position, request) || pending.scope !== temporaryScope(state) || typeof getBlock !== 'function') return false
    const step = starter.plan(request.origin).byId.get(request.sourceId)
    if (block?.known !== true || !Array.isArray(block.extra) || block.extra.length) return false
    if (AIR.test(block.name ?? '')) return true // Receipt of destruction, never of item pickup.
    return block.name === request.expectedName && block.runtimeId === request.expectedRuntimeId &&
      step.expectedCells.every(cell => model.matchesCell(cell, getBlock(cell.position.x, cell.position.y, cell.position.z), { ignoreOpen: true }))
  } catch { return false }
}

function assertOwnedTemporary ({ state, target, block, verifyOwnedWaterguardTemporary: verify, scope = null, isProtected = () => false }) {
  const current = temporaryScope(state)
  if (scope !== null && current !== scope) fail('connection or player life changed')
  if (block?.known !== true || !Array.isArray(block.extra) || block.extra.length || block.protected === true || block.protectionSource || isProtected(target, state, block)) fail('the target is unknown, wet or separately protected')
  const air = AIR.test(block.name ?? '')
  if (!air && (block.name !== target.expectedName || block.runtimeId !== target.expectedRuntimeId || block.diggable === false)) fail('the received target changed')
  if (typeof verify !== 'function' || verify(state, target, block) !== true) fail('the durable owned removal intention is missing or changed')
  if (!air && ['minecraft:cobblestone', 'minecraft:cobblestone_slab'].includes(block.name)) {
    const held = state.inventory.items.find(item => item.slot === state.selectedSlot && item.name === state.heldItem?.name && item.count > 0)
    const tool = held && toolState(held, { reserveMinUses: 2, disposableMaxTier: DISPOSABLE_MAX_TIER })
    if (!Number.isInteger(state.selectedSlot) || state.selectedSlot < 0 || state.selectedSlot > 8 || !tool?.usable || tool.kind !== 'pickaxe' || tool.tier < 1) fail('a received selected usable pickaxe is required')
  }
  return air
}

function sealedNeighbour (target, offset, block) {
  if (offset.x !== 0 || offset.z !== 0 || ![-1, 1].includes(offset.y) || model.waterState(block) !== 'source') return false
  const at = { x: target.x, y: target.y + offset.y, z: target.z }
  const cell = model.plan(target.origin).cells.find(cell => same(cell.position, at))
  // Water in an upper floor slab is below its solid top; water in the lower
  // ceiling slab is above its solid bottom. Neither opens toward this cell.
  const slab = cell?.shape === 'slab' ? cell.state : cell?.source?.retained_existing?.shape === 'slab' ? cell.source.retained_existing.semantic_state : null
  return !!slab && slab.half === (offset.y < 0 ? 'upper' : 'lower') && model.matchesCell(cell, block)
}

// The block straight under a cell being levelled is a watered upper slab: its water is under its own solid top and
// does not open toward the cell. The dirt of the Bot's own scaffold, left on the watered floor, was refused as 「対象の
// 隣に液体・落下ブロックなどがあります」 again and again, three cells in turn, and nothing else of the build was done
// while they stood (live 2026-12-02 06:21-06:25 JST, cut:15335..15337,79,11518 over the floor's slabs at y 78).
function wateredFloorBelow (offset, block) {
  if (offset.x !== 0 || offset.z !== 0 || offset.y !== -1 || block?.known !== true || !/_slab$/.test(block.name ?? '') || /double/.test(block.name)) return false
  const half = block.properties?.['minecraft:vertical_half']?.value ?? block.properties?.['minecraft:vertical_half'] ?? block.properties?.vertical_half
  if (!Array.isArray(block.extra) || block.extra.length !== 1 || !/^minecraft:(?:flowing_)?water$/.test(block.extra[0]?.name ?? '')) return false
  if (half === 'top') return true
  // A watered lower slab of the defensive roof: water does not rise, so the cell over it may be cut too. The Bot's own
  // scaffold dirt on those slabs blocked the dry deck, every cut 「対象の隣に液体・落下ブロックなどがあります。」 (live
  // 2026-12-04 03:06-03:27 JST, dirt at (15337, 83, 11515), (15330, 83, 11512) and five more, count frozen at 1078/602).
  const depth = block.extra[0]?.properties?.liquid_depth
  return half === 'bottom' && (depth?.value ?? depth) === 0
}

// A watered lower slab directly above the cell being levelled or opened: its bottom half is solid, so water sits above
// the slab and never falls down into the cleared cell (live 2026-12-04 07:00-07:12 JST: every y=81 opener cobblestone
// under the defensive roof's lower slabs was refused 「対象の隣に液体・落下ブロックなどがあります。」 57 times).
function wateredCeilingAbove (offset, block) {
  if (offset.x !== 0 || offset.z !== 0 || offset.y !== 1 || block?.known !== true || !/_slab$/.test(block.name ?? '') || /double/.test(block.name)) return false
  const half = block.properties?.['minecraft:vertical_half']?.value ?? block.properties?.['minecraft:vertical_half'] ?? block.properties?.vertical_half
  if (half !== 'bottom' || !Array.isArray(block.extra) || block.extra.length !== 1 || !/^minecraft:(?:flowing_)?water$/.test(block.extra[0]?.name ?? '')) return false
  const depth = block.extra[0]?.properties?.liquid_depth
  return (depth?.value ?? depth) === 0
}

// A waterlogged straight/inner-corner stair beside the cell being dug whose solid full-height back face points toward
// the cell: its water is sealed behind that solid face and never flows out (live 2026-12-04 07:32-07:41 JST: scaffold
// dirt at (15338,79..81,11522) beside south-facing waterlogged porch stairs (15338,79..81,11521) failed 16 cuts with
// 「対象の隣に液体・落下ブロックなどがあります。」 and pillar descent with 「Pillar descent needs received dry surroundings」).
const STAIR_SEAL = { 0: [-1, 0], 1: [1, 0], 2: [0, -1], 3: [0, 1] }
function wateredStairBackBeside (offset, block) {
  if (!offset || offset.y !== 0 || Math.abs(offset.x) + Math.abs(offset.z) !== 1) return false
  if (block?.known !== true || !/_stairs$/.test(block.name ?? '')) return false
  if (!Array.isArray(block.extra) || block.extra.length !== 1 || !/^minecraft:(?:flowing_)?water$/.test(block.extra[0]?.name ?? '')) return false
  const depth = block.extra[0]?.properties?.liquid_depth
  if ((depth?.value ?? depth) !== 0) return false
  const corner = block.properties?.['minecraft:corner']?.value ?? block.properties?.['minecraft:corner']
  if (corner && !['none', 'inner_left', 'inner_right'].includes(corner)) return false
  const dir = block.properties?.weirdo_direction?.value ?? block.properties?.weirdo_direction
  const sealed = STAIR_SEAL[dir]
  return !!sealed && offset.x === sealed[0] && offset.z === sealed[1]
}

function temporaryAim ({ eye, target, world, previousAim }) {
  const block = world.getBlock(target.x, target.y, target.z)
  let face
  if (previousAim) {
    const click = { x: previousAim.point.x - target.x, y: previousAim.point.y - target.y, z: previousAim.point.z - target.z }, n = NORMAL[previousAim.face]
    if (!n || !receivedFaceContains(block, previousAim.face, click) || (eye.x - previousAim.point.x) * n.x + (eye.y - previousAim.point.y) * n.y + (eye.z - previousAim.point.z) * n.z <= 0 ||
        interactionSightError(p => world.getBlock(p.x, p.y, p.z), eye, previousAim.point, target)) return null
    face = { ...previousAim, distance: Math.hypot(eye.x - previousAim.point.x, eye.y - previousAim.point.y, eye.z - previousAim.point.z) }
  } else face = visibleWaterguardFace({ eye, target, block, getBlock: (x, y, z) => world.getBlock(x, y, z) })
  return face && { ...face, hit: { ...face.point }, selectionBlock: { known: true, name: block.name, runtimeId: block.runtimeId, properties: { ...block.properties } } }
}

module.exports = { temporaryTarget, temporaryScope, verifyOwnedWaterguardTemporary, assertOwnedTemporary, ownershipKey, sealedNeighbour, wateredFloorBelow, wateredCeilingAbove, wateredStairBackBeside, temporaryAim }
