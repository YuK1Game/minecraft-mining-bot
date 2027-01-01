'use strict'

const { supportsBedrock, bedrockLabel } = require('../common/bedrock-version')

const { isDeepStrictEqual } = require('node:util')
const { serialize } = require('node:v8')
const { resourceMinHealth } = require('../safety/learning-health')
const { SHULKER_BLOCKS } = require('../inventory/container-types')
const { responseSlot, receivedItem, same: sameItemStack } = require('../inventory/response-delta')
const { interactionSightError, interactionSightFailure, sightPassable } = require('./interaction-sight')
const { containerFace } = require('./open-face')
const { dragonItemPlan } = require('./dragon-item-use')
const { createHousePlan, houseStateMatches } = require('./house-placement')
const { placementNeighbourOk } = require('./placement-neighbour')
const { waterguardUsePlan, waterguardUseReceived, observeWaterguardUse } = require('./waterguard-use')
const { createWaterguardChestEvidence } = require('../modes/house/waterguard-chest-evidence')
const { bottomCobblestoneSlab } = require('../common/cobblestone-slab')

const { stationVisibleFace } = require('./action-access')
const { bedVisibleFace, bedFingerprint, BED_HEIGHT } = require('./portable-bed')

const AIR = new Set(['minecraft:air', 'minecraft:cave_air', 'minecraft:void_air'])
// One floor rule for the placement preview and storage site selection.
const { placementSupportOk, ladderSupportOk } = require('../quarry/storage/storage-site-terrain')
const PLANKS = new Set(['oak', 'spruce', 'birch', 'jungle', 'acacia', 'dark_oak', 'mangrove', 'cherry', 'pale_oak', 'poplar', 'bamboo', 'crimson', 'warped'].map(wood => `minecraft:${wood}_planks`))
// Plain stone blocks are placed as themselves (the player's storage sets a
// small stack down to free a slot; real Realm 2026-11-16 21:04-21:16 JST:
// andesite was refused here every time, 「指定スロットの実アイテムは設置に対応していません」).
const STONES = ['stone', 'andesite', 'diorite', 'granite', 'tuff', 'calcite', 'deepslate', 'netherrack', 'sandstone'].map(name => `minecraft:${name}`)
const PLACEABLE = new Set(['minecraft:brewing_stand', 'minecraft:crafting_table', 'minecraft:furnace', 'minecraft:chest', 'minecraft:cobblestone', 'minecraft:cobbled_deepslate', 'minecraft:dirt', 'minecraft:torch', ...STONES, ...PLANKS, ...SHULKER_BLOCKS])
// Bedrock is a full, unbreakable block: the floor of a quarry dug to Y-59 (live
// 2026-11-11 0:39, the exit pillar's first dirt was refused on it).
const GROUND = new Set([...require('../common/standing-ground').STANDING_GROUND, 'bedrock'].map(name => `minecraft:${name}`))
const CONTAINERS = { brewing: { blocks: ['minecraft:brewing_stand'], types: ['brewing_stand', 4] }, chest: { blocks: ['minecraft:chest', ...SHULKER_BLOCKS], types: ['container', 0] }, shulker: { blocks: SHULKER_BLOCKS, types: ['container', 0] }, workbench: { blocks: ['minecraft:crafting_table'], types: ['workbench', 1] }, furnace: { blocks: ['minecraft:furnace', 'minecraft:lit_furnace'], types: ['furnace', 2] } }
const FACE = [{ x: 0, y: -1, z: 0 }, { x: 0, y: 1, z: 0 }, { x: 0, y: 0, z: -1 }, { x: 0, y: 0, z: 1 }, { x: -1, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }]
const OBSERVATION_PACKETS = new Set(['respawn', 'update_attributes', 'set_health', 'death_info', 'entity_event', 'correct_player_move_prediction', 'server_post_move', 'set_player_game_type', 'update_player_game_type', 'update_block', 'update_block_synced', 'update_subchunk_blocks', 'inventory_content', 'inventory_slot', 'item_stack_response', 'container_open', 'container_close'])
const emptyExtra = () => ({ has_nbt: 'false', can_place_on: [], can_destroy: [] })
const airItem = () => ({ network_id: 0, count: 0, metadata: 0, has_stack_id: false, block_runtime_id: 0, extra: emptyExtra() })
const samePosition = (a, b) => a && b && a.x === b.x && a.y === b.y && a.z === b.z
const inventoryWindow = id => id === 0 || id === 'inventory'
const containerWindow = id => id === 'first' || id === 'last' || Number.isInteger(id) && id > 0 && id <= 100
const copy = value => structuredClone(value)

function integerPosition (position) {
  if (!position || !['x', 'y', 'z'].every(axis => Number.isSafeInteger(position[axis]) && Math.abs(position[axis]) <= 30000000)) throw new Error('対象座標は範囲内の整数で指定してください。')
  return { x: position.x, y: position.y, z: position.z }
}
function finitePosition (position) { return position && ['x', 'y', 'z'].every(axis => Number.isFinite(position[axis])) }
function validItem (raw) { return Boolean(raw && Number.isInteger(raw.network_id) && Number.isInteger(raw.count) && (raw.network_id === 0 ? raw.count === 0 && (raw.has_stack_id !== true || raw.stack_id === 0) : raw.count > 0 && raw.has_stack_id === true && Number.isInteger(raw.stack_id) && raw.stack_id > 0 && raw.stack_id <= 2147483647)) }
function receivedMaterialCount (items, source) {
  if (!Array.isArray(items) || items.length !== 36) return null
  let total = 0
  for (const item of items) {
    if (!Number.isInteger(item?.network_id)) return null
    if (item.network_id !== source.network_id) continue
    if (!Number.isSafeInteger(item.count) || item.count < 1) return null
    total += item.count
  }
  return total
}
function placedBlockMatches (block, expected, wall = false) {
  if (expected === 'minecraft:bed') { const bed = bedFingerprint(block); return bed && [false, 0].includes(bed.properties.head_piece_bit) && [false, 0].includes(bed.properties.occupied_bit) }
  // A torch on a wall (the starter house) faces away from it; one on a floor faces up.
  if (expected === 'minecraft:torch') return block.name === expected && block.boundingBox === 'empty' && !block.extra?.length && (wall ? !!block.properties?.torch_facing_direction && block.properties.torch_facing_direction !== 'top' : block.properties?.torch_facing_direction === 'top')
  return block.name === expected || expected === 'minecraft:furnace' && block.name === 'minecraft:lit_furnace'
}
function overlapsPlayer (block, position, conservative = false) {
  const bottom = position.y - 1.62
  const top = conservative ? position.y + 1.8 : bottom + 1.8
  return block.x < position.x + 0.3 && block.x + 1 > position.x - 0.3 && block.z < position.z + 0.3 && block.z + 1 > position.z - 0.3 && block.y < top && block.y + 1 > bottom
}

function createInteractions ({ client, getState, world, crafting, getInput, version = '1.26.60', timeoutMs = 8000, onInventory = () => {}, allocateLegacyId, onUncertain = () => {}, onSelectionSent = null }) {
  if (!supportsBedrock(version)) throw new Error(`設置・使用操作の対応版: ${bedrockLabel}。`)
  if (typeof client?.queue !== 'function' || typeof getState !== 'function' || typeof crafting?.rawItem !== 'function' || typeof crafting?.snapshot !== 'function' || typeof crafting?.applyPacket !== 'function' || typeof getInput !== 'function') throw new Error('設置・使用操作には接続、持ち物、入力の取得機能が必要です。')
  if (allocateLegacyId !== undefined && typeof allocateLegacyId !== 'function') throw new Error('allocateLegacyIdは関数で指定してください。')
  if (typeof onUncertain !== 'function') throw new Error('onUncertainは関数で指定してください。')
  const players = new Map()
  let nextLegacyId = -2
  let pending = null
  let selected = { requestedSlot: null, confirmedSlot: null }
  let lastResult = null
  let ownRuntimeId = null

  function notifyUncertain (request, reason) {
    if (!(request.kind === 'place' || request.kind === 'waterguard_use' && request.plan.waterguardUse !== 'toggle') || !request.wireSent || request.serverRejected || request.serverConfirmed || request.uncertaintyNotified) return
    // Combat can interrupt a wall placement between the exact stack ACK
    // and the block update. The placement still fails and must be checked
    // on site. Do not discard an independently confirmed inventory result.
    if (reason === 'user_behavior' && request.sourceAck) {
      try {
        const state = session()
        requireRequestContext(request, state)
        if (state.inventory?.known === true && !state.inventory.uncertain &&
            crafting.snapshot().inventoryKnown === true &&
            sameItemStack(crafting.rawItem(request.plan.slot), request.sourceAck)) return
      } catch { /* Changed life, position or authority: request a fresh inventory. */ }
    }
    request.uncertaintyNotified = true
    // What stood at the moment of the unanswered placement, so its cause can be read from the log: the slot held by
    // the server, the item in the plan's slot now, the target block now, and the distance from the eye (placements and
    // meals went unanswered several times an hour, live 2026-11-29 02:15-02:53 JST).
    let seen = null
    try {
      const state = getState(), t = request.plan?.target, block = t ? world.getBlock(t.x, t.y, t.z) : null, raw = crafting.rawItem(request.plan?.slot)
      const eye = state?.position, point = request.plan?.point
      seen = { slot: request.plan?.slot, serverSlot: observedSelection(state), confirmedSlot: selected.confirmedSlot, requestedSlot: selected.requestedSlot,
        heldBefore: request.plan?.raw?.count, heldNow: raw?.count ?? null, sameStack: raw?.stack_id === request.plan?.raw?.stack_id,
        target: block ? `${block.name}${block.known ? '' : '?'}` : null, reach: eye && point ? Math.round(Math.hypot(point.x - eye.x, point.y - eye.y, point.z - eye.z) * 10) / 10 : null,
        moved: eye && request.origin ? Math.round(Math.hypot(eye.x - request.origin.x, eye.y - request.origin.y, eye.z - request.origin.z) * 10) / 10 : null,
        queuedToSentMs: request.queuedAt && request.sentAt ? request.sentAt - request.queuedAt : null, alignFacing: request.plan?.alignFacing === true,
        expected: request.plan?.expectedBlock ?? null, bottomSlab: request.plan?.bottomSlab === true, materialBefore: request.materialBefore ?? null,
        bagNow: request.plan?.raw ? receivedMaterialCount(Array.from({ length: 36 }, (_, slot) => crafting.rawItem(slot)), request.plan.raw) : null }
    } catch { /* the notice goes out without the snapshot */ }
    // The log line is cut at about 220 characters: the facts that tell the cause come first, in short form.
    const brief = seen ? `t=${seen.target} exp=${String(seen.expected ?? '').replace('minecraft:', '')} held=${seen.heldBefore}->${seen.heldNow} bag=${seen.materialBefore ?? '-'}->${seen.bagNow ?? '-'} same=${seen.sameStack} reach=${seen.reach} slot=${seen.slot}/${seen.serverSlot}` : null
    try { onUncertain({ ...(brief ? { brief } : {}), requestId: request.id, reason: String(reason), ...(seen ? { seen } : {}) }) } catch { /* Reporting cannot prevent operation cleanup. */ }
  }

  function session (bedOnly = false) {
    const state = getState()
    ownRuntimeId = state.runtimeEntityId == null ? null : String(state.runtimeEntityId)
    if (state.dead === true || state.isDead === true || state.health === 0 || state.phase === 'dead') throw new Error('死亡状態では設置・使用操作できません。')
    if (state.phase !== 'spawned' || !finitePosition(state.position)) throw new Error('ワールドへの参加と位置取得が必要です。')
    if (state.gameMode !== 'survival' && state.gameMode !== 0) throw new Error('サバイバルモード専用です。')
    if (!Number.isFinite(state.health) || state.health <= (bedOnly ? 0 : resourceMinHealth(state))) throw new Error('体力を確認できないか、体力が少ないため停止します。')
    if (crafting.snapshot().authority !== true) throw new Error('サーバー権威の持ち物情報を確認できません。')
    return state
  }
  function slotItem (slot) {
    if (!Number.isInteger(slot) || slot < 0 || slot > 8) throw new Error('操作する道具はホットバーの0〜8スロットに置いてください。')
    const raw = crafting.rawItem(slot)
    if (!raw) throw new Error('対象スロットの持ち物をまだ取得できていません。')
    if (!validItem(raw)) throw new Error('有効なアイテムのスタックIDがありません。')
    return raw
  }
  function equip (slot, bedRequest = false) {
    if (pending && pending.plan.slot !== slot) throw new Error('設置・使用操作中に別のスロットへ変更できません。')
    const state = session(bedRequest === true && pending?.plan.expectedBlock === 'minecraft:bed' && ['place', 'bed_use'].includes(pending.kind))
    const raw = slotItem(slot)
    client.queue('mob_equipment', { runtime_entity_id: BigInt(state.runtimeEntityId), item: raw, slot, selected_slot: slot, window_id: 'inventory' })
    if (typeof onSelectionSent === 'function') { try { onSelectionSent(slot) } catch {} }
    selected = { requestedSlot: slot, confirmedSlot: null }
    // A local hotbar selection has no guaranteed server echo. Keep it requested
    // until a server packet or successful item use confirms the relevant state.
    return { phase: 'requested', slot }
  }
  function lineOfSight (point, clicked, bedOnly = false, options = undefined) {
    const eye = session(bedOnly).position
    const failure = interactionSightFailure(pos => world.getBlock(pos.x, pos.y, pos.z), eye, point, clicked, options)
    // `sight` says which of the two it was (OUT_OF_REACH, SIGHT_BLOCKED) to a preview's caller.
    if (failure) throw Object.assign(new Error(failure.message), { sight: failure.code })
  }
  // `sift`: gravel, only when asked for by name, set down on solid ground to be dug again for flint (modes/flint-sift.js).
  function placementPlan ({ position, slot, face, alignFacing = false, sift = false }, requiredBlock = null) {
    if (typeof alignFacing !== 'boolean') throw new Error('設置前の向き合わせは真偽値で指定してください。')
    const state = session(requiredBlock === 'minecraft:bed')
    const target = integerPosition(position)
    const raw = slotItem(slot)
    const observed = crafting.snapshot()
    if (observed.inventoryKnown === false || state.inventory?.known === false || !Array.from({ length: 36 }, (_, index) => crafting.rawItem(index)).every(validItem)) throw new Error('設置前にサーバーの持ち物全体を確認してください。')
    const description = observed.inventory.find(item => item.slot === slot)
    const expectedBlock = description?.name
    const explicitBed = requiredBlock === 'minecraft:bed' && expectedBlock === 'minecraft:bed'
    if ((!PLACEABLE.has(expectedBlock) && !explicitBed && !(sift === true && expectedBlock === 'minecraft:gravel')) || raw.count < 1 || description.count !== raw.count || description.stackId != null && description.stackId !== raw.stack_id) throw new Error('指定スロットの実アイテムは設置に対応していません。')
    if (requiredBlock && expectedBlock !== requiredBlock) throw new Error(requiredBlock === 'minecraft:bed' ? '指定スロットにベッドがありません。' : '指定スロットに作業台がありません。')
    if (explicitBed) {
      const actual = state.inventory.items?.find(item => item.slot === slot)
      if (!Number.isInteger(raw.metadata) || raw.metadata < 0 || raw.metadata > 15 || actual?.name !== 'minecraft:bed' || actual.metadata !== raw.metadata) throw new Error('Bedrock bed colour metadata and the received item must match')
      for (const offset of [{ x: 0, z: 1 }, { x: -1, z: 0 }, { x: 0, z: -1 }, { x: 1, z: 0 }]) {
        const head = { x: target.x + offset.x, y: target.y, z: target.z + offset.z }
        const space = world.getBlock(head.x, head.y, head.z), above = world.getBlock(head.x, head.y + 1, head.z), below = world.getBlock(head.x, head.y - 1, head.z)
        if (space?.known !== true || !AIR.has(space.name) || space.extra?.length || above?.known !== true || !AIR.has(above.name) || above.extra?.length || below?.known !== true || below.boundingBox !== 'block' || (!GROUND.has(below.name) && !PLANKS.has(below.name)) || below.extra?.length || overlapsPlayer(head, state.position) || [...players.values()].some(player => overlapsPlayer(head, player.position, true))) throw new Error('All possible server-selected bed head cells need received empty space and stable support')
      }
    }
    if (expectedBlock === 'minecraft:torch') {
      if (face != null && face !== 1) throw new Error('松明は通常の床の上面だけに設置できます。')
      if (observed.inventoryKnown !== true || state.inventory?.known !== true || description.stackId !== raw.stack_id) throw new Error('松明の実際の持ち物・個数・スタックIDを確認してください。')
    }
    const existing = world.getBlock(target.x, target.y, target.z)
    if (!existing.known || !AIR.has(existing.name) || existing.extra?.length) throw new Error('設置先は取得済みの空気ブロックである必要があります。')
    if (overlapsPlayer(target, state.position)) throw new Error('自分に重なる場所には設置できません。')
    for (const player of players.values()) if (overlapsPlayer(target, player.position, true)) throw new Error('他のプレイヤーに重なる可能性があります。')
    const supportPosition = { x: target.x, y: target.y - 1, z: target.z }
    const support = world.getBlock(supportPosition.x, supportPosition.y, supportPosition.z)
    // A crafting table or furnace also goes on leaves, logs and the nether's rock (station-floor.js).
    const endPillar = state.dimension === 'end' && /^minecraft:(?:cobblestone|cobbled_deepslate|dirt)$/.test(expectedBlock) &&
      support?.known === true && support.name === 'minecraft:end_stone' && support.boundingBox === 'block' &&
      !support.extra?.length && !support.protected && !support.protectionSource
    if (!endPillar && !placementSupportOk(support) && !require('./station-floor').stationFloorOk(expectedBlock, support) &&
      !require('./station-floor').netherFillFloorOk(state.dimension, expectedBlock, support)) throw new Error('設置先の下に安全な通常の地面ブロックが必要です。')
    for (const offset of FACE) {
      const neighbour = world.getBlock(target.x + offset.x, target.y + offset.y, target.z + offset.z)
      // A placed block takes no support away: sand or gravel beside or above
      // the cell stays where it is (real Realm 2026-11-16 09:06 JST: the climb's
      // dirt step was refused beside gravel, three times). Sealed waterlogged
      // solid blocks (e.g. Waterguard outer stairs/slabs/walls) likewise hold
      // their source in place when a pillar block is placed beside them
      // (live 2026-12-04 06:12 JST, pillar at (15324, 79, 11509..11511)).
      if (!placementNeighbourOk(neighbour)) throw new Error('設置先の周囲に未取得領域・液体・落下ブロックがあります。')
    }
    const point = { x: target.x + 0.5, y: target.y, z: target.z + 0.5 }
    lineOfSight(point, supportPosition, explicitBed)
    return { target, clicked: supportPosition, face: 1, clickPos: { x: 0.5, y: 1, z: 0.5 }, point, blockRuntimeId: support.runtimeId, expectedBlock, slot, raw, alignFacing }
  }
  // Quarry seal/plug/stair placement (quarry spec §12.1): the cell may hold
  // air or a plain fluid; the clicked block is any adjacent received full block
  // and the ray may pass through fluid, never through solids or unknown cells.
  const QUARRY_MATERIALS = new Set(['obsidian', 'cobblestone', 'cobbled_deepslate', 'stone', 'deepslate', 'dirt', 'andesite', 'diorite', 'granite', 'tuff', 'netherrack', 'blackstone', 'oak_planks', 'spruce_planks', 'birch_planks'].map(name => `minecraft:${name}`))
  const QUARRY_FLUID = /^minecraft:(?:flowing_)?(?:water|lava)$/
  function quarryPlacementPlan ({ position, slot, clicked, face }) {
    const state = session()
    const target = integerPosition(position)
    const click = integerPosition(clicked)
    if (!Number.isInteger(face) || face < 0 || face > 5) throw new Error('クリックする面を0〜5で指定してください。')
    const normal = FACE[face]
    if (click.x + normal.x !== target.x || click.y + normal.y !== target.y || click.z + normal.z !== target.z) throw new Error('クリック面が設置先に向いていません。')
    const raw = slotItem(slot)
    const observed = crafting.snapshot()
    if (observed.inventoryKnown === false || state.inventory?.known === false) throw new Error('設置前にサーバーの持ち物全体を確認してください。')
    const description = observed.inventory.find(item => item.slot === slot)
    const expectedBlock = description?.name
    if (!QUARRY_MATERIALS.has(expectedBlock) || raw.count < 1 || description.count !== raw.count || description.stackId != null && description.stackId !== raw.stack_id) throw new Error('指定スロットに止水・足場用のブロックがありません。')
    const existing = world.getBlock(target.x, target.y, target.z)
    if (!existing.known || !(AIR.has(existing.name) || QUARRY_FLUID.test(existing.name)) || existing.extra?.length) throw new Error('設置先は取得済みの空気か液体だけのセルである必要があります。')
    if (overlapsPlayer(target, state.position)) throw new Error('自分に重なる場所には設置できません。')
    for (const player of players.values()) if (overlapsPlayer(target, player.position, true)) throw new Error('他のプレイヤーに重なる可能性があります。')
    const support = world.getBlock(click.x, click.y, click.z)
    if (!support.known || support.boundingBox !== 'block' || QUARRY_FLUID.test(support.name) || support.extra?.length) throw new Error('クリックする面は取得済みの通常ブロックである必要があります。')
    const point = { x: click.x + 0.5 + normal.x * 0.5, y: click.y + 0.5 + normal.y * 0.5, z: click.z + 0.5 + normal.z * 0.5 }
    const eye = state.position
    const distance = Math.hypot(point.x - eye.x, point.y - eye.y, point.z - eye.z)
    if (distance > 4.5) throw new Error('操作対象が手の届く範囲外です。')
    const steps = Math.max(1, Math.ceil(distance / 0.05))
    for (let step = 0; step < steps; step++) {
      const ratio = step / steps
      const pos = { x: Math.floor(eye.x + (point.x - eye.x) * ratio), y: Math.floor(eye.y + (point.y - eye.y) * ratio), z: Math.floor(eye.z + (point.z - eye.z) * ratio) }
      if (samePosition(pos, click)) continue
      const block = world.getBlock(pos.x, pos.y, pos.z)
      if (!(sightPassable(block) || block?.known === true && QUARRY_FLUID.test(block.name) && !block.extra?.length)) throw new Error('操作対象への視線が遮られているか、未取得です。')
    }
    return { target, clicked: click, face, clickPos: { x: 0.5 + normal.x * 0.5, y: 0.5 + normal.y * 0.5, z: 0.5 + normal.z * 0.5 }, point, blockRuntimeId: support.runtimeId, expectedBlock, slot, raw }
  }
  const housePlan = createHousePlan({ session, slotItem, crafting, world, overlapsPlayer, players, sightError: (eye, point, clicked, options) => interactionSightError(pos => world.getBlock(pos.x, pos.y, pos.z), eye, point, clicked, options) })
  const interactionScope = state => JSON.stringify([state.profile ?? null, state.realm?.id ?? null, state.dimension, state.connectionId ?? null, state.startedAt ?? null, state.runtimeEntityId ?? null, state.lifecycle?.deathId ?? null])
  // The received World survives behavior reloads. Keep only bounded, scoped
  // chest-pair evidence on it; a reconnect never borrows an earlier pair.
  const chestMemoryKey = Symbol.for('minecraft-mining-bot.waterguardChestEvidence')
  let chestMemory = { scope: null, pairs: new Map() }
  try { chestMemory = world[chestMemoryKey] ?? chestMemory; if (!world[chestMemoryKey]) Object.defineProperty(world, chestMemoryKey, { value: chestMemory }) } catch { /* Frozen test readers can use this instance's memory. */ }
  // A chest's partner belongs to the world, not to a life: a respawn near the base gets no chunks again, and a scope with
  // the death count (or none while dead) dropped every received pair for good (live 2026-11-30 03:01 JST death, pairs []).
  const chestScope = state => JSON.stringify([state.profile ?? null, state.realm?.id ?? null, state.dimension, state.connectionId ?? null, state.startedAt ?? null, state.runtimeEntityId ?? null])
  const chestEvidence = createWaterguardChestEvidence({ memory: chestMemory, getScope: () => { const state = getState(); return state?.runtimeEntityId != null && !['disconnected', 'closed', 'stopped', 'failed'].includes(state.phase) ? chestScope(state) : null }, getBlock: (x, y, z) => world.getBlock(x, y, z) })
  const observeChestPacket = (name, packet) => {
    if (name === 'level_chunk' || name === 'subchunk') {
      // Empty/malformed traffic cannot replace any received chest area. Keep
      // it off the full state snapshot path, including during placements.
      if (name === 'level_chunk' && (!Number.isSafeInteger(packet?.x) || !Number.isSafeInteger(packet?.z))) return
      if (name === 'subchunk' && (!packet?.origin || !Array.isArray(packet.entries) || !packet.entries.length)) return
      const state = getState(), dimension = ['overworld', 'nether', 'end'][packet?.dimension] ?? packet?.dimension
      if (dimension != null && dimension !== state.dimension) return
      chestEvidence.applyPacket(name, packet); return
    }
    // No start_game/change_dimension here: a reload replays the cached start_game without resending chunks, which cleared
    // every received pair (live 2026-11-30 02:01-02:21 JST, 54 slots, partners [null, null]). A real reconnect or
    // dimension change already changes the scope, and that clears the pairs.
    if (['disconnect', 'block_entity_data'].includes(name)) { chestEvidence.applyPacket(name, packet); return }
    if (!chestMemory.pairs.size || !['update_block', 'update_block_synced', 'update_subchunk_blocks'].includes(name)) return
    const targets = name === 'update_subchunk_blocks' ? packet.blocks?.map(row => row.position) ?? [] : [packet.position]
    if (targets.some(at => at && (chestMemory.pairs.has(`${at.x},${at.y},${at.z}`) || [...chestMemory.pairs.values()].some(entry => samePosition(at, entry.pair))))) chestEvidence.applyPacket(name, packet)
  }
  const observedScope = state => state ? {
    profile: state.profile ?? null, realmId: state.realm?.id == null ? null : String(state.realm.id), dimension: state.dimension ?? null,
    connectionId: state.connectionId ?? null, startedAt: state.startedAt ?? null, runtimeEntityId: state.runtimeEntityId == null ? null : String(state.runtimeEntityId),
    life: state.lifecycle?.deathId ?? state.deathId ?? null
  } : null
  const contextFailure = (code, message) => Object.assign(new Error(message), { code })
  function requireRequestContext (request, state) {
    if (state.dimension !== request.dimension) throw contextFailure('INTERACTION_DIMENSION_CHANGED', '操作中に次元が変わりました。')
    if (request.scope !== interactionScope(state)) throw contextFailure('INTERACTION_SCOPE_CHANGED', '操作中に接続またはlifeが変わりました。')
    if (Math.hypot(state.position.x - request.origin.x, state.position.y - request.origin.y, state.position.z - request.origin.z) > 0.3) throw contextFailure('INTERACTION_POSITION_CHANGED', '操作中にプレイヤー位置が30cmを超えて変わりました。')
  }
  function openPlan (position, requestedSlot, container = 'workbench') {
    const state = session()
    const target = integerPosition(position)
    const block = world.getBlock(target.x, target.y, target.z)
    const expected = CONTAINERS[container]
    if (!block.known || !expected.blocks.includes(block.name)) throw new Error(container === 'furnace' ? '対象のかまどを確認できません。' : ['chest', 'shulker'].includes(container) ? '対象のチェストまたはシュルカーボックスを確認できません。' : '対象の作業台を確認できません。')
    const slot = requestedSlot ?? state.rawServerSelectedSlot ?? state.rawSelectedSlot ?? state.selectedSlot
    const raw = slotItem(slot)
    if (container === 'workbench') {
      const visible = stationVisibleFace({ eye: state.position, target, world })
      if (!visible) throw Object.assign(new Error('作業台への既知の視線がありません。安全な足場から再確認してください。'), { code: 'INTERACTION_ACCESS_REQUIRED' })
      return { target, clicked: target, face: visible.face, clickPos: visible.clickPos, point: visible.point, blockRuntimeId: block.runtimeId, expectedBlock: block.name, container, slot, raw }
    }
    const { face, point, clickPos } = containerFace(state.position, target, pos => world.getBlock(pos.x, pos.y, pos.z))
    lineOfSight(point, target)
    return { target, clicked: target, face, clickPos, point, blockRuntimeId: block.runtimeId, expectedBlock: block.name, container, slot, raw }
  }
  // A wooden door is opened or closed by an ordinary click on it; the caller
  // confirms the received open_bit (modes/house/house-door.js).
  function doorUsePlan (position, requestedSlot) {
    const state = session(), target = integerPosition(position), block = world.getBlock(target.x, target.y, target.z)
    if (block?.known !== true || !/^minecraft:[a-z_]*door$/.test(block.name ?? '') || /iron|trapdoor/.test(block.name)) throw new Error('受信した木のドアがありません。')
    const center = { x: target.x + 0.5, y: target.y + 0.5, z: target.z + 0.5 }
    const dx = state.position.x - center.x, dy = state.position.y - center.y, dz = state.position.z - center.z
    const face = Math.abs(dx) >= Math.abs(dz) ? (dx > 0 ? 5 : 4) : (dz > 0 ? 3 : 2)
    const offset = FACE[face]
    const point = { x: center.x + offset.x * 0.5, y: center.y, z: center.z + offset.z * 0.5 }
    if (Math.hypot(point.x - state.position.x, point.y - state.position.y, point.z - state.position.z) > 4.5) throw new Error('操作対象が手の届く範囲外です。')
    void dy
    lineOfSight(point, target)
    const slot = requestedSlot ?? state.rawServerSelectedSlot ?? state.rawSelectedSlot ?? state.selectedSlot
    return { target, clicked: target, face, clickPos: { x: 0.5 + offset.x * 0.5, y: 0.5, z: 0.5 + offset.z * 0.5 }, point, blockRuntimeId: block.runtimeId, expectedBlock: block.name, slot, raw: slotItem(slot) }
  }
  function bedUsePlan (position, requestedSlot) {
    const state = session(true), target = integerPosition(position), block = world.getBlock(target.x, target.y, target.z), bed = bedFingerprint(block)
    if (state.dimension !== 'overworld' || !bed || ![false, 0].includes(bed.properties.occupied_bit)) throw new Error('A received unoccupied Overworld bed is required')
    const visible = bedVisibleFace({ eye: state.position, target, world })
    if (!visible) throw new Error('The real bed shape has no known visible face within normal reach')
    const slot = requestedSlot ?? state.rawServerSelectedSlot ?? state.rawSelectedSlot ?? state.selectedSlot, raw = slotItem(slot)
    const clickPos = { x: visible.hit.x - target.x, y: visible.hit.y - target.y, z: visible.hit.z - target.z }
    if (clickPos.y > BED_HEIGHT + 1e-7) throw new Error('Bed click is above its received collision shape')
    return { target, clicked: target, face: visible.face, point: visible.point, clickPos, blockRuntimeId: block.runtimeId, expectedBlock: block.name, slot, raw }
  }
  function wakeBed (position) {
    const state = session(true), target = integerPosition(position)
    if (state.dimension !== 'overworld' || !bedFingerprint(world.getBlock(target.x, target.y, target.z))) throw new Error('A received Overworld bed is required to request normal wake-up')
    client.queue('player_action', { runtime_entity_id: BigInt(state.runtimeEntityId), action: 'stop_sleeping', position: target, result_position: { ...target }, face: -1 })
    return { phase: 'requested', operation: 'wake_bed', serverConfirmed: false }
  }
  function packedTransaction (plan, id, placing) {
    const data = { action_type: plan.airUse ? 'click_air' : 'click_block', trigger_type: 'player_input', block_position: plan.clicked, face: plan.face, hotbar_slot: plan.slot, hand: 'main_hand', held_item: copy(plan.raw), player_pos: copy(session(plan.expectedBlock === 'minecraft:bed').position), click_pos: plan.clickPos, block_runtime_id: plan.blockRuntimeId, client_prediction: 'success', client_cooldown_state: 'off' }
    return { legacy: { legacy_request_id: id, legacy_transactions: placing ? [{ container_id: 12, changed_slots: [{ slot_id: plan.slot }] }] : null }, actions: placing ? [{ source_type: 'container', window_id: 0, flags: null, slot: plan.slot, old_item: copy(plan.raw), new_item: plan.raw.count > 1 ? { ...copy(plan.raw), count: plan.raw.count - 1 } : airItem() }] : [], data }
  }
  function publishItem (slot, raw) {
    const input = Array.from({ length: 36 }, (_, index) => crafting.rawItem(index))
    if (!input.every(validItem)) throw new Error('実際の持ち物全体が不明なため設置結果を保存できません。')
    input[slot] = copy(raw)
    crafting.applyPacket('inventory_slot', { window_id: 'inventory', slot, item: raw })
    onInventory({ window_id: 'inventory', input, container: { container_id: 'inventory', dynamic_container_id: null }, storage_item: airItem() })
  }
  function finish (result) {
    const request = pending
    if (!request) return
    request.serverConfirmed = true
    pending = null
    clearTimeout(request.timeout)
    clearInterval(request.poll)
    if (request.plan?.holdSneak) request.input.setStationarySneak?.(false)
    if (request.startedInput) request.input.stop()
    lastResult = result
    request.resolve(copy(result))
  }
  function failureReceipt (request, error, inputStopError = null) {
    let state = null, sourceAfter = null, block = null
    try { state = getState() } catch { /* Missing observations cannot prove an unchanged context. */ }
    try { sourceAfter = crafting.rawItem(request.plan.slot) } catch { /* Keep unknown raw inventory unknown. */ }
    try { block = world.getBlock(request.plan.target.x, request.plan.target.y, request.plan.target.z) } catch { /* A failed read is not known air. */ }
    const encode = raw => {
      if (!validItem(raw)) return null
      try { const bytes = serialize(raw); return bytes.length <= 1048576 ? bytes.toString('base64') : null } catch { return null }
    }
    const sourceBeforeEncoded = encode(request.plan.raw), sourceAfterEncoded = encode(sourceAfter)
    const currentPosition = finitePosition(state?.position) ? copy(state.position) : null
    // stop() has no transaction-cancellation receipt. Once queued, a request
    // remains uncertain even if onSent has not run or the sender is stopped.
    const notSent = request.transactionQueued !== true && request.wireSent !== true
    return {
      kind: 'interaction_failure', version: 1, operation: request.kind, requestId: request.id, reasonCode: error.code,
      scope: copy(request.observedScope), currentScope: observedScope(state), scopeKey: request.scope, currentScopeKey: state ? interactionScope(state) : null,
      origin: copy(request.origin), currentPosition, dimension: request.dimension, currentDimension: state?.dimension ?? null,
      positionDelta: currentPosition ? Math.hypot(currentPosition.x - request.origin.x, currentPosition.y - request.origin.y, currentPosition.z - request.origin.z) : null,
      transactionQueued: request.transactionQueued === true, wireSent: request.wireSent === true, serverRejected: request.serverRejected === true,
      notSent, notSentBasis: notSent ? 'not_queued_before_cancel' : null, queuedCancellationConfirmed: false,
      rawEncoding: 'v8-base64', slot: request.plan.slot, sourceBefore: sourceBeforeEncoded, sourceAfter: sourceAfterEncoded,
      sourceUnchanged: sourceBeforeEncoded !== null && sourceAfterEncoded !== null && isDeepStrictEqual(request.plan.raw, sourceAfter),
      targetBlock: { position: copy(request.plan.target), known: block?.known === true, name: typeof block?.name === 'string' ? block.name : null, runtimeId: block?.runtimeId ?? null },
      observedAt: Date.now(), ...(inputStopError ? { inputStopError } : {})
    }
  }
  function cancel (reason = '設置・使用操作を停止しました。') {
    const request = pending
    if (!request) return
    const error = reason instanceof Error ? reason : new Error(String(reason))
    error.code ??= 'INTERACTION_FAILED'
    pending = null
    request.cancelled = true
    clearTimeout(request.timeout)
    clearInterval(request.poll)
    let inputStopError = null
    try {
      if (request.plan?.holdSneak) request.input.setStationarySneak?.(false)
      if (request.startedInput || request.plan.alignFacing && request.transactionQueued && !request.wireSent && request.input.stats().running) request.input.stop()
    } catch (failure) { inputStopError = String(failure?.message ?? failure).slice(0, 256) }
    notifyUncertain(request, error.message)
    const receipt = request.failureReceipt = failureReceipt(request, error, inputStopError)
    error.details = { ...(error.details ?? {}), [request.kind === 'place' ? 'placementFailure' : 'interactionFailure']: receipt }
    lastResult = { phase: 'failed', operation: request.kind, reason: error.message, code: error.code, details: error.details }
    request.reject(error)
  }
  const observedSelection = state => state.rawServerSelectedSlot ?? state.rawSelectedSlot ?? state.selectedSlot ?? null
  function sendRequest (request) {
    if (pending !== request || request.cancelled || request.transactionQueued) return
    request.plan.checkUse?.()
    request.transactionQueued = true
    request.queuedAt = Date.now()
    request.input.sendTransaction(packedTransaction(request.plan, request.id, request.kind === 'place'), { onSent: () => {
      request.wireSent = true
      request.sentAt = Date.now()
      if (request.failureReceipt) Object.assign(request.failureReceipt, { wireSent: true, notSent: false, notSentBasis: null, lateWireSentAt: Date.now() })
      if (request.cancelled) notifyUncertain(request, '停止後に設置要求の送信が確認されました。')
      if (['bed_use', 'door_use', 'dragon_item_use'].includes(request.kind) && !request.cancelled && pending === request) {
        pending = null; clearTimeout(request.timeout); clearInterval(request.poll)
        if (request.startedInput) request.input.stop()
        lastResult = { phase: 'requested', operation: request.kind, position: request.plan.target, confirmedBy: 'queued_item_use', serverConfirmed: false }
        request.resolve(copy(lastResult))
      }
    } })
  }
  function checkAlignment (request, state) {
    const alignment = request.alignment, stats = request.input.stats()
    if (!alignment || getInput() !== request.input || stats.running !== true || stats.owner !== alignment.owner || stats.target || stats.lastError) throw new Error('向き合わせ中に入力の担当・世代または動作が変わりました。')
    if (!Number.isSafeInteger(stats.sent) || stats.sent < alignment.sent || !isDeepStrictEqual(stats.rotation, alignment.rotation)) throw new Error('向き合わせ中に入力の送信状況または視線が変わりました。')
    const slot = observedSelection(state)
    if (selected.requestedSlot !== request.plan.slot || slot !== alignment.selectedSlot && slot !== request.plan.slot) throw new Error('向き合わせ中に選択スロットが変わりました。')
    alignment.selectedSlot = slot
    if (crafting.snapshot().inventoryKnown !== true || state.inventory?.known !== true || state.inventory.uncertain || !isDeepStrictEqual(slotItem(request.plan.slot), request.plan.raw)) throw new Error('向き合わせ中に持ち物が変わりました。')
    // sent advances only after a real queued AuthInput frame. Two completed
    // frames keep item_use out of the first frame carrying the new rotation.
    if (request.transactionQueued || stats.sent - alignment.sent < 2) return
    const plan = request.plan.replan ? request.plan.replan() : placementPlan({ position: request.plan.target, slot: request.plan.slot, face: request.plan.face, alignFacing: true }, request.plan.expectedBlock)
    if (plan.blockRuntimeId !== request.plan.blockRuntimeId || !isDeepStrictEqual(plan.raw, request.plan.raw)) throw new Error('向き合わせ中に設置面または持ち物が変わりました。')
    sendRequest(request)
  }
  function check (sourceReceiptObserved = false, fullInventory = null) {
    if (!pending) return
    try {
      const state = session(pending.plan.expectedBlock === 'minecraft:bed' && ['place', 'bed_use'].includes(pending.kind))
      requireRequestContext(pending, state)
      if (pending.kind === 'dragon_item_use' && !pending.wireSent) {
        pending.plan.checkUse?.()
        if (pending.plan.alignFacing) checkAlignment(pending, state)
        return
      }
      if (pending.kind === 'waterguard_use') {
        if (!pending.wireSent) return
        if (state.inventory?.known !== true || state.inventory.uncertain) throw new Error('拠点操作後の持ち物が未確定です。')
        if (waterguardUseReceived(pending, { world, inventory: crafting.snapshot(), raw: crafting.rawItem(pending.plan.slot) })) finish({ phase: 'completed', operation: pending.plan.waterguardUse, position: pending.plan.target, serverConfirmed: true, confirmedBy: pending.plan.waterguardUse === 'toggle' ? 'server_block_state' : 'server_block_and_bucket_conversion' })
        return
      }
      if (pending.kind === 'place') {
        if (!pending.wireSent) {
          if (pending.plan.alignFacing) checkAlignment(pending, state)
          return
        }
        const inventory = crafting.snapshot()
        if (inventory.inventoryKnown === false || state.inventory?.known === false) throw new Error('設置結果の持ち物が不明になりました。')
        const block = world.getBlock(pending.plan.target.x, pending.plan.target.y, pending.plan.target.z)
        const raw = crafting.rawItem(pending.plan.slot)
        let consumed = validItem(raw) && (raw.network_id === 0 && raw.count === 0 && pending.plan.raw.count === 1 || raw.network_id === pending.plan.raw.network_id && raw.count === pending.plan.raw.count - 1)
        const observedAt = Date.now(), singleBox = pending.plan.raw.count === 1 && SHULKER_BLOCKS.includes(pending.plan.expectedBlock)
        const construction = pending.plan.ladderFacing != null || pending.plan.bottomSlab === true || pending.plan.strictHouse === true
        if (construction && (inventory.inventoryKnown !== true || state.inventory?.known !== true || state.inventory.uncertain)) throw new Error('坑道の設置結果の持ち物が不明になりました。')
        let constructionReceipt = null
        if (construction && raw?.count > 0) {
          const before = pending.plan.raw
          if (consumed && raw.stack_id !== before.stack_id && sourceReceiptObserved && fullInventory &&
              Number.isSafeInteger(pending.materialBefore) && receivedMaterialCount(fullInventory, before) === pending.materialBefore - 1 &&
              raw.metadata === before.metadata && raw.block_runtime_id === before.block_runtime_id && isDeepStrictEqual(raw.extra, before.extra) &&
              !fullInventory.some(item => item?.network_id !== 0 && item?.stack_id === before.stack_id)) {
            // Realms can renumber the remaining stack. A complete received
            // decrement proves that the old stack was not moved to another cell.
            pending.renumberedConstruction = { raw: copy(raw), observedAt }
          }
          const renumbered = pending.renumberedConstruction
          if (renumbered && isDeepStrictEqual(renumbered.raw, raw)) constructionReceipt = renumbered
          // The received block itself, the expected slab or ladder at the target, with the slot one less of the same item:
          // Realms renumbers the remaining stack and sends no whole inventory, so a renumbered stack alone left every such
          // placement unanswered until its timeout (live 2026-11-29 06:18 JST: 「heldBefore 54, heldNow 53, sameStack
          // false」, then 「current_structure_received」; many an hour).
          // Floor slabs only (a ladder keeps its own wall checks), and only when the whole received bag holds exactly one less
          // of the material, so a slab moved to another slot is not taken for one placed.
          const placedHere = block?.known === true && (pending.plan.bottomSlab === true && bottomCobblestoneSlab(block) || pending.plan.strictHouse === true && houseStateMatches(pending.plan, world)) && placedBlockMatches(block, pending.plan.expectedBlock, pending.plan.wall === true)
          const bagNow = Number.isSafeInteger(pending.materialBefore) ? receivedMaterialCount(Array.from({ length: 36 }, (_, slot) => crafting.rawItem(slot)), before) : null
          // A floor slab's renumbered stack may come back with its item fields re-encoded (block runtime id, extra): the
          // received lower slab at the target with the whole bag exactly one less is the receipt (live 2026-12-05
          // 04:15-05:04 JST: 「held=16->15 bag=16->15 same=false」 a dozen times an hour, every slab placed).
          const sameItem = pending.plan.bottomSlab === true || raw.block_runtime_id === before.block_runtime_id && isDeepStrictEqual(raw.extra, before.extra)
          if (!constructionReceipt && consumed && raw.stack_id !== before.stack_id && placedHere && bagNow === pending.materialBefore - 1 && sameItem) constructionReceipt = { raw: copy(raw), observedAt }
          consumed &&= raw.metadata === before.metadata && (raw.stack_id === before.stack_id || constructionReceipt !== null)
        }
        if (pending.plan.strictHouse) {
          if (sourceReceiptObserved && validItem(raw)) pending.houseSourceReceipt = { raw: copy(raw), observedAt }
          consumed &&= !!pending.houseSourceReceipt && isDeepStrictEqual(pending.houseSourceReceipt.raw, raw)
        }
        const support = pending.plan.ladderFacing == null ? null : world.getBlock(pending.plan.clicked.x, pending.plan.clicked.y, pending.plan.clicked.z)
        const constructionMatches = (!pending.plan.bottomSlab || bottomCobblestoneSlab(block)) && (pending.plan.ladderFacing == null ||
          block?.properties?.facing_direction === pending.plan.ladderFacing && !block.extra?.length &&
          ladderSupportOk(support, pending.plan.clicked, p => world.getBlock(p.x, p.y, p.z)) && support.runtimeId === pending.plan.blockRuntimeId)
        const blockMatches = block?.known === true && constructionMatches && houseStateMatches(pending.plan, world) && placedBlockMatches(block, pending.plan.expectedBlock, pending.plan.wall === true)
        if (singleBox) {
          if (inventory.inventoryKnown !== true || state.inventory?.known !== true || state.inventory.uncertain) throw new Error('設置結果の持ち物が不明になりました。')
          if (blockMatches) pending.blockObservedAt ??= observedAt
          else pending.blockObservedAt = null
          if (pending.sourceConsumption || consumed) {
            const main = Array.from({ length: 36 }, (_, slot) => crafting.rawItem(slot))
            if (main.some(item => validItem(item) && item.count > 0 && item.stack_id === pending.plan.raw.stack_id)) throw new Error('設置元のシュルカーボックスが持ち物に戻ったため確認を停止しました。')
            if (main.some(item => !validItem(item)) || !validItem(raw)) return
            const heldName = raw.network_id === 0 ? null : crafting.itemNameOf?.(raw.network_id) ?? inventory.inventory?.find(item => item.slot === pending.plan.slot && item.stackId === raw.stack_id && item.count === raw.count)?.name
            if (raw.count > 0 && (raw.network_id === pending.plan.raw.network_id || SHULKER_BLOCKS.includes(heldName))) throw new Error('設置元のスロットに別のシュルカーボックスがあるため確認を停止しました。')
            if (raw.count > 0 && typeof heldName !== 'string') return
          }
          // Empty is retained only after this request was sent, in this scope.
          // A different item alone never establishes consumption.
          if (consumed && sourceReceiptObserved === true && !pending.sourceConsumption) pending.sourceConsumption = { requestId: pending.id, scope: pending.scope, slot: pending.plan.slot, sourceBefore: serialize(pending.plan.raw).toString('base64'), sourceAfter: serialize(raw).toString('base64'), observedAt }
          const witness = pending.sourceConsumption
          consumed = witness?.requestId === pending.id && witness.scope === pending.scope && witness.slot === pending.plan.slot
        }
        if (blockMatches && consumed) {
          selected.confirmedSlot = pending.plan.slot
          // Preserve what was actually observed now. A later ordinary pickup
          // can fill this slot before the caller resumes its promise.
          const life = state.lifecycle?.deathId ?? state.deathId ?? null
          const witness = singleBox ? pending.sourceConsumption : null
          const placementObservation = { version: 1, scope: { profile: state.profile ?? null, realmId: state.realm?.id == null ? null : String(state.realm.id), dimension: state.dimension, connectionId: state.connectionId ?? null, startedAt: state.startedAt ?? null, runtimeEntityId: state.runtimeEntityId == null ? null : String(state.runtimeEntityId), life }, life, requestId: pending.id, slot: pending.plan.slot, rawEncoding: 'v8-base64', sourceBefore: witness?.sourceBefore ?? serialize(pending.plan.raw).toString('base64'), sourceAfter: witness?.sourceAfter ?? serialize(raw).toString('base64'), sourceObservedAt: witness?.observedAt ?? pending.houseSourceReceipt?.observedAt ?? constructionReceipt?.observedAt ?? observedAt, blockObservedAt: singleBox ? pending.blockObservedAt : observedAt, targetBlock: { position: copy(pending.plan.target), name: block.name, runtimeId: block.runtimeId }, transactionQueued: pending.transactionQueued === true, wireSent: pending.wireSent === true, observedAt }
          finish({ phase: 'completed', operation: 'place', position: pending.plan.target, blockName: block.name, expectedBlock: pending.plan.expectedBlock, requestId: pending.id, placementObservation, confirmedBy: 'server_block_and_inventory' })
        }
      }
    } catch (error) { cancel(error) }
  }
  function begin (kind, plan) {
    if (pending) throw new Error('前の設置・使用操作の結果を待っています。')
    const input = getInput()
    if (!input || typeof input.sendTransaction !== 'function') throw new Error('入力ストリームのitem-use送信機能が必要です。')
    if (input.stats().target) throw new Error('採掘を停止してから操作してください。')
    const bedRequest = plan.expectedBlock === 'minecraft:bed' && ['place', 'bed_use'].includes(kind)
    const state = session(bedRequest)
    const id = kind === 'place' ? (allocateLegacyId ? allocateLegacyId() : nextLegacyId) : 0
    if (kind === 'place' && (!Number.isInteger(id) || id >= 0 || id < -2147483648 || id % 2 !== 0)) throw new Error('Legacy要求IDは32ビット範囲の負の偶数である必要があります。')
    if (kind === 'place' && !allocateLegacyId) nextLegacyId -= 2
    return new Promise((resolve, reject) => {
      const request = pending = { kind, plan, id, input, origin: copy(state.position), dimension: state.dimension, scope: interactionScope(state), observedScope: observedScope(state), startedInput: !input.stats().running, resolve, reject, transactionQueued: false, wireSent: false, serverRejected: false, serverConfirmed: false, uncertaintyNotified: false, cancelled: false }
      if (kind === 'place' && (plan.ladderFacing != null || plan.bottomSlab === true || plan.strictHouse === true)) {
        request.materialBefore = receivedMaterialCount(Array.from({ length: 36 }, (_, slot) => crafting.rawItem(slot)), plan.raw)
      }
      pending.timeout = setTimeout(() => cancel('サーバーから設置・使用の完了を確認できませんでした。'), timeoutMs)
      pending.poll = setInterval(check, plan.alignFacing ? 25 : 100)
      lastResult = { phase: 'requesting', operation: kind, position: plan.target }
      try {
        equip(plan.slot, bedRequest)
        const rotation = input.lookAt(plan.point)
        const beforeStart = input.stats()
        if (plan.alignFacing) {
          const expected = rotation ?? beforeStart.rotation
          if (!expected || !Number.isFinite(expected.pitch) || !Number.isFinite(expected.yaw) || !Number.isSafeInteger(beforeStart.sent)) throw new Error('向き合わせ用の入力送信状況を確認できません。')
          request.alignment = { sent: beforeStart.sent, rotation: copy(expected), selectedSlot: observedSelection(session(bedRequest)) }
        }
        if (plan.holdSneak === true) {
          // A silent no-op here let every chest-on-chest click open the lower chest (live 2026-12-03 17:29-18:18 JST).
          if (typeof input.setStationarySneak !== 'function') throw new Error('しゃがみ入力に対応していない入力経路です。')
          input.setStationarySneak(true)
        }
        input.start()
        if (plan.alignFacing) { request.alignment.owner = input.stats().owner; check() } else sendRequest(request)
      } catch (error) { cancel(error) }
    })
  }
  function applyPacket (name, packet) {
    observeChestPacket(name, packet)
    observeWaterguardUse(pending, name, packet, crafting)
    let sourceReceiptObserved = false
    if (name === 'start_game' || name === 'change_dimension' || name === 'disconnect') {
      cancel(contextFailure(name === 'change_dimension' ? 'INTERACTION_DIMENSION_CHANGED' : 'INTERACTION_SCOPE_CHANGED', '接続・次元が変わりました。')); players.clear(); selected = { requestedSlot: null, confirmedSlot: null }
      ownRuntimeId = name === 'start_game' && packet.runtime_entity_id != null ? String(packet.runtime_entity_id) : null
      return
    }
    // Player occupancy and our own equipment echoes need only small cached
    // identities. Never build the full inventory/world snapshot for chunk or
    // unrelated mob traffic, including while a placement is pending.
    if (name === 'add_player') {
      if (ownRuntimeId == null) { const state = getState(); ownRuntimeId = state.runtimeEntityId == null ? null : String(state.runtimeEntityId) }
      if (String(packet.runtime_id) !== ownRuntimeId && finitePosition(packet.position)) {
        players.set(String(packet.runtime_id), { uniqueId: packet.unique_id == null ? null : String(packet.unique_id), position: copy(packet.position) })
      }
      return
    }
    if (name === 'remove_entity') {
      const targetId = String(packet.entity_id_self)
      for (const [id, player] of players) if (player.uniqueId != null && player.uniqueId === targetId) players.delete(id)
      return
    }
    if (name === 'move_player') {
      if (players.has(String(packet.runtime_id)) && finitePosition(packet.position)) players.get(String(packet.runtime_id)).position = copy(packet.position)
      if (!pending || packet.runtime_id != null && ownRuntimeId != null && String(packet.runtime_id) !== ownRuntimeId) return
    } else if (name === 'mob_equipment') {
      if (ownRuntimeId == null || String(packet.runtime_entity_id) !== ownRuntimeId) return
      if (!pending && selected.requestedSlot == null) return
    } else if (name !== 'player_hotbar') {
      if (!pending || !OBSERVATION_PACKETS.has(name)) return
      const actor = ['update_attributes', 'entity_event', 'respawn', 'update_player_game_type'].includes(name) ? packet.runtime_entity_id : null
      if (actor != null && ownRuntimeId != null && String(actor) !== ownRuntimeId) return
    }
    if (pending) {
      try {
        const current = session(pending.plan.expectedBlock === 'minecraft:bed' && ['place', 'bed_use'].includes(pending.kind))
        requireRequestContext(pending, current)
        if (pending.kind === 'open') {
          const block = world.getBlock(pending.plan.target.x, pending.plan.target.y, pending.plan.target.z)
          if (block?.known !== true || block.name !== pending.plan.expectedBlock) throw new Error('操作対象のブロックが変わりました。')
        }
      } catch (error) { cancel(error) }
    }
    if (name === 'mob_equipment' && inventoryWindow(packet.window_id) && packet.selected_slot === selected.requestedSlot) selected.confirmedSlot = packet.selected_slot
    if (name === 'player_hotbar' && inventoryWindow(packet.window_id) && packet.selected_slot === selected.requestedSlot) selected.confirmedSlot = packet.selected_slot
    if (pending?.plan.alignFacing && !pending.wireSent && inventoryWindow(packet.window_id) && (name === 'player_hotbar' || name === 'mob_equipment' && String(packet.runtime_entity_id) === ownRuntimeId) && packet.selected_slot !== pending.plan.slot) cancel('向き合わせ中に選択スロットが変わりました。')
    if (name === 'item_stack_response' && pending?.kind === 'place') {
      for (const response of packet.responses ?? []) {
        if (response.request_id !== pending?.id) continue
        if (response.status !== 'ok' && response.status !== 0) { pending.serverRejected = true; cancel('サーバーが設置による持ち物変更を拒否しました。'); break }
        const request = pending
        // Only a matching, unambiguous positive remainder can be used
        // independently of the target block. A slot notification alone
        // cannot tie the decrement to the outgoing transaction.
        request.sourceAck = null
        if (request.wireSent && request.plan.raw.count > 1 &&
            packet.responses.filter(r => r.request_id === request.id).length === 1) {
          try {
            const row = responseSlot(response, 'main', request.plan.slot, request.plan.raw.count - 1)
            const after = receivedItem(request.plan.raw, row)
            const current = crafting.rawItem(request.plan.slot)
            if (sameItemStack(current, request.plan.raw) || sameItemStack(current, after)) request.sourceAck = after
          } catch { /* The normal placement still needs both pieces of evidence. */ }
        }
        for (const container of response.containers ?? []) {
          if (!['inventory', 'hotbar', 'hotbar_and_inventory', 12, 28, 29].includes(container.slot_type?.container_id) || container.slot_type?.dynamic_container_id != null) continue
          const slot = container.slots?.find(slot => slot.slot === request.plan.slot && slot.count === request.plan.raw.count - 1)
          if (!slot || slot.count > 0 && (!Number.isInteger(slot.item_stack_id) || slot.item_stack_id <= 0)) continue
          try { publishItem(request.plan.slot, slot.count ? { ...copy(request.plan.raw), count: slot.count, has_stack_id: true, stack_id: slot.item_stack_id } : airItem()); sourceReceiptObserved = true } catch (error) { cancel(error); return }
        }
      }
    }
    if (name === 'container_open' && pending?.kind === 'open' && pending.wireSent && containerWindow(packet.window_id) && CONTAINERS[pending.plan.container].types.includes(packet.window_type) && samePosition(packet.coordinates, pending.plan.target)) {
      selected.confirmedSlot = pending.plan.slot
      finish({ phase: 'completed', operation: 'open', position: pending.plan.target, windowId: packet.window_id, windowType: packet.window_type, blockName: pending.plan.expectedBlock, confirmedBy: 'server_container_open' })
    }
    const fullInventory = name === 'inventory_content' && inventoryWindow(packet.window_id) && Array.isArray(packet.input) && packet.input.length === 36 ? packet.input : null
    if (pending?.kind === 'place' && pending.wireSent) {
      const received = name === 'inventory_slot' && inventoryWindow(packet.window_id) && packet.slot === pending.plan.slot
        ? packet.item : fullInventory?.[pending.plan.slot]
      if (validItem(received) && isDeepStrictEqual(received, crafting.rawItem(pending.plan.slot))) sourceReceiptObserved = true
    }
    check(sourceReceiptObserved, fullInventory)
  }
  function previewPlace (options) {
    try { const plan = placementPlan(options); return { ready: true, position: plan.target, clicked: plan.clicked, face: plan.face, slot: plan.slot, expectedBlock: plan.expectedBlock } } catch (error) { return { ready: false, errors: [error.message] } }
  }
  const openWorkbench = (position, slot) => begin('open', openPlan(position, slot, 'workbench'))
  const openShulker = (position, slot) => begin('open', openPlan(position, slot, 'shulker'))
  const previewOpenShulker = (position, slot) => { try { const plan = openPlan(position, slot, 'shulker'); return { ready: true, position: plan.target, face: plan.face, point: plan.point, blockName: plan.expectedBlock } } catch (error) { return { ready: false, errors: [error.message] } } }
  const previewQuarryPlace = options => { try { const plan = quarryPlacementPlan(options); return { ready: true, position: plan.target, clicked: plan.clicked, face: plan.face, slot: plan.slot, expectedBlock: plan.expectedBlock } } catch (error) { return { ready: false, errors: [error.message] } } }
  const makeDragonUse = options => {
    const checkUse = () => {
      if (options.beforeUse == null) return
      if (typeof options.beforeUse !== 'function') throw new TypeError('Item-use guard must be a synchronous function')
      const allowed = options.beforeUse()
      if (allowed?.then) Promise.resolve(allowed).catch(() => {})
      if (allowed !== true) throw Object.assign(new Error('Item-use observations changed before sending'), { code: 'DRAGON_ITEM_CONTEXT_CHANGED' })
    }
    checkUse()
    const plan = dragonItemPlan(options, { state: session(), raw: slotItem(options.slot), inventory: crafting.snapshot(), world, lineOfSight })
    return { ...plan, checkUse, ...(plan.alignFacing ? { replan: () => makeDragonUse(options) } : {}) }
  }
  const useDragonItem = options => begin('dragon_item_use', makeDragonUse(options))
  const makeWaterguardUse = options => {
    const state = session(), slot = options?.slot ?? state.rawServerSelectedSlot ?? state.rawSelectedSlot ?? state.selectedSlot
    const plan = waterguardUsePlan({ ...options, slot }, { state, raw: slotItem(slot), inventory: crafting.snapshot(), world, lineOfSight })
    return { ...plan, replan: () => makeWaterguardUse({ ...options, slot }) }
  }
  const previewWaterguardUse = options => { try { const plan = makeWaterguardUse(options); return { ready: true, position: plan.target, point: plan.point, face: plan.face, alreadyDone: plan.alreadyDone } } catch (error) { return { ready: false, errors: [error.message] } } }
  const useWaterguardBlock = options => {
    if (pending) throw new Error('前の設置・使用操作の結果を待っています。')
    const plan = makeWaterguardUse(options)
    return plan.alreadyDone ? Promise.resolve({ phase: 'completed', operation: plan.waterguardUse, position: plan.target, serverConfirmed: true, confirmedBy: 'received_existing_state' }) : begin('waterguard_use', plan)
  }
  // Chunk packets skip applyPacket (runtime.js returns early on them); their chest block entities come in here.
  return { chestPair: at => chestEvidence.pairAt(at), observeChunk: (name, packet) => observeChestPacket(name, packet), useWaterguardBlock, previewWaterguardUse, openBrewingStand: (position, slot) => begin('open', openPlan(position, slot, 'brewing')), useDragonItem, equip, previewPlace, previewQuarryPlace, openShulker, previewOpenShulker, placeQuarryBlock: options => begin('place', quarryPlacementPlan(options)), placeBed: options => begin('place', placementPlan(options, 'minecraft:bed')), previewPlaceBed: options => { try { const plan = placementPlan(options, 'minecraft:bed'); return { ready: true, position: plan.target, expectedBlock: plan.expectedBlock } } catch (error) { return { ready: false, errors: [error.message] } } }, useBed: (position, slot) => begin('bed_use', bedUsePlan(position, slot)), useDoor: (position, slot) => begin('door_use', doorUsePlan(position, slot)), previewUseBed: (position, slot) => { try { const plan = bedUsePlan(position, slot); return { ready: true, position: plan.target, face: plan.face } } catch (error) { return { ready: false, errors: [error.message] } } }, wakeBed, previewOpenCraftingTable: (position, slot) => { try { const plan = openPlan(position, slot, 'workbench'); return { ready: true, position: plan.target, face: plan.face, point: plan.point } } catch (error) { return { ready: false, code: error.code ?? null, errors: [error.message] } } }, placeBlock: options => begin('place', placementPlan(options)), placeHouseBlock: options => begin('place', housePlan(options)), previewHouseBlock: options => { try { const plan = housePlan(options); return { ready: true, position: plan.target, expectedBlock: plan.expectedBlock, point: plan.point } } catch (error) { return { ready: false, errors: [error.message] } } }, placeCraftingTable: options => begin('place', placementPlan(options, 'minecraft:crafting_table')), openCraftingTable: openWorkbench, openWorkbench, openFurnace: (position, slot) => begin('open', openPlan(position, slot, 'furnace')), openChest: (position, slot) => begin('open', openPlan(position, slot, 'chest')), previewOpenChest: (position, slot) => { try { const plan = openPlan(position, slot, 'chest'); return { ready: true, position: plan.target, face: plan.face, point: plan.point } } catch (error) { return { ready: false, code: error.sight ?? null, errors: [error.message] } } }, applyPacket, cancel, snapshot: () => ({ equipment: copy(selected), pendingOperation: pending?.kind ?? null, lastResult: copy(lastResult), trackedPlayers: players.size }) }
}

module.exports = { createInteractions }
