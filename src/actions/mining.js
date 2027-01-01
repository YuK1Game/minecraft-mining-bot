'use strict'
const { isDeepStrictEqual } = require('node:util')

const { resourceMinHealth } = require('../safety/learning-health')

const { selectVisibleBlockFace, traceBlockFace } = require('../combat/aim')
const { isDryAccessPlant } = require('./action-access')
const { bedVisibleFace, BED_HEIGHT } = require('./portable-bed')
const { isShulkerBlock } = require('../inventory/container-types')
const { fluidRoofNeighbourSafe } = require('../quarry/quarry-fluid-roof-safety')
const { stationTarget, stationScope, assertOwnedStation } = require('./station-recovery')
const { waterloggedSupport } = require('./house-placement')
const temporaryRemoval = require('./waterguard-owned-removal')
const { validateObsidianMine } = require('./obsidian-mining-safety')

const AIR = new Set(['air', 'cave_air', 'void_air'])
const { caveStone, unsafeSulfur, ordinaryStone } = require('../common/stronghold-rock')
const STRONGHOLD = new Set(['minecraft:mob_spawner', 'minecraft:stonebrick', 'minecraft:stone_bricks', 'minecraft:cracked_stone_bricks', 'minecraft:mossy_stone_bricks'])
// Ground plants break at a touch and stand wherever something is built or dug on the surface: a site's short grass
// was refused 「このブロックは自動採掘の対象外です: short_grass」 and the Waterguard levelling stood on it (live
// 2026-11-29 22:58-23:04 JST at (15325, 77, 11520), the same answer every ten seconds).
const GROUND_PLANTS = ['short_grass', 'tall_grass', 'tallgrass', 'fern', 'large_fern', 'dead_bush', 'deadbush', 'leaf_litter', 'short_dry_grass', 'tall_dry_grass', 'bush', 'firefly_bush', 'pink_petals', 'wildflowers', 'snow_layer',
  'dandelion', 'poppy', 'blue_orchid', 'allium', 'azure_bluet', 'red_tulip', 'orange_tulip', 'white_tulip', 'pink_tulip', 'oxeye_daisy', 'cornflower', 'lily_of_the_valley',
  // A sapling on a building plot is a plant to clear like the others (it grows into the build: live 2026-11-30 11:14 JST).
  'oak_sapling', 'spruce_sapling', 'birch_sapling', 'jungle_sapling', 'acacia_sapling', 'dark_oak_sapling', 'cherry_sapling', 'sapling',
  // What grows on the nether's ground and in its caves: a mushroom in a cell of the tunnel was refused
  // 「自動採掘の対象外です: brown_mushroom」 and the cell given up (live 2026-12-09 18:56 JST, (1950, 65, 1524)).
  'brown_mushroom', 'red_mushroom', 'crimson_roots', 'warped_roots', 'nether_sprouts', 'crimson_fungus', 'warped_fungus']
// Podzol and mycelium: the dig-and-stack routes plan through them, and the dig was refused 「自動採掘の対象外です: podzol」
// eight times in a spruce wood (live 2027-01-01 16:48 JST, (93, 109, -96)).
const HAND = new Set(['dirt', 'grass_block', 'podzol', 'mycelium', 'grass', 'coarse_dirt', 'rooted_dirt', 'moss_block', 'vine', 'soul_sand', 'soul_soil', ...GROUND_PLANTS])
const PICK = new Map([
  ...['stone', 'cobblestone', 'deepslate', 'cobbled_deepslate', 'andesite', 'diorite', 'granite', 'tuff', 'calcite', 'dripstone_block', 'netherrack', 'coal_ore', 'deepslate_coal_ore', 'nether_quartz_ore',
    // The Nether's own rock (live 2026-12-08 07:07 JST: the tunnel by the gate refused 「自動採掘の対象外です: blackstone」).
    'blackstone', 'basalt', 'smooth_basalt', 'polished_basalt', 'magma', 'magma_block', 'nether_gold_ore', 'gilded_blackstone',
    // Bedrock's name for nether quartz ore is `quartz_ore`: the tunnel turned from every one it met (live 2026-12-09
    // 18:52 JST, (1932, 51, 1489) 「自動採掘の対象外です: quartz_ore」). Glowstone, bone and wart blocks lie in the same rock.
    'quartz_ore', 'glowstone', 'bone_block', 'nether_wart_block', 'warped_wart_block', 'shroomlight',
    'crimson_nylium', 'warped_nylium', 'nether_bricks', 'nether_brick', 'red_nether_bricks', 'red_nether_brick', 'end_stone',
    // Packed and blue ice do not melt; the travel plans dig through them. With neither here the Bot stood on an
    // iceberg refusing 「自動採掘の対象外です: packed_ice」 about 69 times (live 2026-12-12 01:13 JST, (16894, 71, 13020)).
    'packed_ice', 'blue_ice'].map(name => [name, 1]),
  ...['iron_ore', 'deepslate_iron_ore', 'copper_ore', 'deepslate_copper_ore', 'lapis_ore', 'deepslate_lapis_ore'].map(name => [name, 2]),
  // Redstone ore glows (lit_) for a while after it is touched or stepped near; it is the same ore (live 2026-12-05
  // 06:50 JST: a branch cell refused 「自動採掘の対象外です: lit_deepslate_redstone_ore」 four times).
  ...['gold_ore', 'deepslate_gold_ore', 'redstone_ore', 'deepslate_redstone_ore', 'lit_redstone_ore', 'lit_deepslate_redstone_ore', 'diamond_ore', 'deepslate_diamond_ore', 'emerald_ore', 'deepslate_emerald_ore'].map(name => [name, 3])
])
// dripstone_block is mined like stone (live 2026-11-26 02:31 JST: a branch cell refused 「自動採掘の対象外です: dripstone_block」
// held the mine for 10+ minutes); a pointed dripstone beside the target may fall or drop, so it still denies.
const HAZARDS = /(?:water|lava|sand$|gravel$|concrete_powder$|anvil$|dragon_egg|scaffolding|pointed_dripstone)/
const FALLING_FOOTING = /(?:^|:)(?:gravel|sand|red_sand|suspicious_gravel|suspicious_sand)$/
const QUARRY_HAZARDS = /(?:water|lava|bubble_column)/
const WOOD = /^(?:minecraft:)?[a-z0-9_]+_(?:log|stem|wood|hyphae)$/
const WATER = /^(?:flowing_)?water$/
// Water, or a non-hazard block holding water as its only extra layer (waterlogged leaves, seagrass in water).
const waterOnly = block => {
  const n = String(block?.name ?? '').replace(/^minecraft:/, '')
  const layers = (block?.extra ?? []).map(layer => String(layer?.name ?? layer).replace(/^minecraft:/, '')).filter(layer => !/air$/.test(layer))
  if (WATER.test(n)) return layers.every(layer => WATER.test(layer))
  return layers.length > 0 && layers.every(layer => WATER.test(layer)) && !HAZARDS.test(n)
}
// Plain rock a hand breaks within the block timeout (no ore, nothing that drops something worth a tool).
// The nether's plain rock too: netherrack breaks by hand in two seconds (stone in seven and a half). With no pickaxe
// and no cobblestone in the tunnel home every dig-and-stack step was refused 「適切なツルハシの装備を確認できません:
// netherrack」 and the Bot stood 350 m from the gate (live 2026-12-11 15:40:54 JST on, (1932, 114, 1797)).
const HAND_ROCK = new Set(['stone', 'andesite', 'diorite', 'granite', 'cobblestone', 'deepslate', 'cobbled_deepslate', 'tuff', 'netherrack', 'blackstone', 'basalt', 'smooth_basalt'])
const FALLING_BELOW = /(?:sand$|gravel$|concrete_powder$)/
const { blockRule: quarryRule, toolOf: quarryTool, levellingRule } = require('../quarry/quarry-rules')
const blockName = block => String(block?.name ?? '').replace(/^minecraft:/, '')
const REDSTONE_ORE = /^(?:minecraft:)?(?:lit_)?(deepslate_)?(?:lit_)?redstone_ore$/
const sameRedstone = (a, b) => { const x = REDSTONE_ORE.exec(String(a ?? '')), y = REDSTONE_ORE.exec(String(b ?? '')); return !!x && !!y && (x[1] ?? '') === (y[1] ?? '') }
const { pointKey: key } = require('../common/vec3')
const adjacent = [{ x: 1, y: 0, z: 0 }, { x: -1, y: 0, z: 0 }, { x: 0, y: 1, z: 0 }, { x: 0, y: -1, z: 0 }, { x: 0, y: 0, z: 1 }, { x: 0, y: 0, z: -1 }]

function targetList (targets) {
  if (!Array.isArray(targets) || targets.length < 1 || targets.length > 8) throw new Error('targetsには1〜8個の座標を指定してください。')
  const result = targets.map(position => {
    if (!position || !['x', 'y', 'z'].every(axis => Number.isSafeInteger(position[axis]) && Math.abs(position[axis]) <= 30000000)) {
      throw new Error('採掘座標のx/y/zは範囲内の整数で指定してください。')
    }
    const target = { x: position.x, y: position.y, z: position.z, ...(position.onLadder === true ? { onLadder: true } : {}), ...(position.travelStep === true ? { travelStep: true } : {}) }
    if (position.accessPreparation === 'owned_bed') {
      if (position.expectedName !== 'minecraft:bed' || typeof position.ownershipKey !== 'string' || !position.ownershipKey.length || position.ownershipKey.length > 200) throw new Error('Owned-bed mining requires an exact ownership key')
      Object.assign(target, { accessPreparation: 'owned_bed', expectedName: 'minecraft:bed', ownershipKey: position.ownershipKey })
    } else if (position.accessPreparation === 'owned_station') {
      Object.assign(target, stationTarget(position))
    } else if (position.accessPreparation === 'waterguard_temporary') {
      if (targets.length !== 1) throw new Error('Waterguard temporary removal requires one journalled target')
      Object.assign(target, temporaryRemoval.temporaryTarget(position))
    } else if (position.accessPreparation === 'owned_shulker') {
      if (typeof position.expectedName !== 'string' || !position.expectedName.startsWith('minecraft:') || !isShulkerBlock(position.expectedName) || typeof position.ownershipKey !== 'string' || !position.ownershipKey.length || position.ownershipKey.length > 200 || position.expectedRuntimeId != null && (!Number.isSafeInteger(position.expectedRuntimeId) || position.expectedRuntimeId < 0 || position.expectedRuntimeId > 4294967295)) throw new Error('Owned-shulker mining requires an actual block name, ownership key and optional received runtime ID')
      const rt = position.requiredTool
      if (rt != null && (rt.kind !== 'pickaxe' || !Number.isSafeInteger(rt.tier) || rt.tier < 1 || rt.tier > 4 || !Number.isSafeInteger(rt.reserve) || rt.reserve < 1)) throw new Error('Owned-shulker pickaxe requirement is invalid')
      Object.assign(target, { accessPreparation: 'owned_shulker', expectedName: position.expectedName, ownershipKey: position.ownershipKey, expectedRuntimeId: position.expectedRuntimeId ?? null, ...(rt ? { requiredTool: { kind: 'pickaxe', tier: rt.tier, reserve: rt.reserve } } : {}) })
    } else if (position.accessPreparation === 'travel_down') {
      // Long travel only: the block directly under the feet (checked in validate).
      Object.assign(target, { accessPreparation: 'travel_down' })
      if (position.expectedName === 'minecraft:snow' && Number.isSafeInteger(position.expectedRuntimeId)) {
        Object.assign(target, { expectedName: position.expectedName, expectedRuntimeId: position.expectedRuntimeId })
      }
    } else if (position.accessPreparation === 'site_levelling') {
      // Levelling a building site (house/waterguard-place.js `cut`): the caller names the block it received.
      if (typeof position.expectedName !== 'string' || !/^minecraft:[a-z0-9_]+$/.test(position.expectedName)) throw new Error('整地で掘るブロックの名前が必要です。')
      Object.assign(target, { accessPreparation: 'site_levelling', expectedName: position.expectedName, ...(position.clearOwn === true ? { clearOwn: true } : {}), ...(position.onLadder === true ? { onLadder: true } : {}), ...(position.waterguardOpener === true ? { waterguardOpener: true } : {}) })
    } else if (position.accessPreparation === 'house_door') {
      if (typeof position.expectedName !== 'string' || !/^minecraft:[a-z_]+_door$/.test(position.expectedName) || /iron/.test(position.expectedName)) throw new Error('House door mining needs the expected wooden door')
      Object.assign(target, { accessPreparation: 'house_door', expectedName: position.expectedName })
    } else if (position.accessPreparation === 'travel_snow') {
      if (position.expectedName !== 'minecraft:snow' || !Number.isSafeInteger(position.expectedRuntimeId)) throw Error('通路をふさぐ雪ブロックの受信が必要です。')
      Object.assign(target, { accessPreparation: 'travel_snow', expectedName: position.expectedName, expectedRuntimeId: position.expectedRuntimeId })
    } else if (position.accessPreparation === 'stronghold_access') {
      if (!(STRONGHOLD.has(position.expectedName) || caveStone(position.expectedName)) || !Number.isSafeInteger(position.expectedRuntimeId)) throw Error('受信した要塞通路の対象ブロックが必要です。')
      Object.assign(target, { accessPreparation: 'stronghold_access', expectedName: position.expectedName, expectedRuntimeId: position.expectedRuntimeId })
    } else if (position.accessPreparation === 'end_expedition') {
      if (!['minecraft:iron_bars', 'minecraft:end_stone', 'minecraft:obsidian'].includes(position.expectedName)) throw Error('エンドの鉄格子・エンドストーン・黒曜石だけを掘ります。')
      Object.assign(target, { accessPreparation: 'end_expedition', expectedName: position.expectedName })
    } else if (position.accessPreparation === 'nether_ingredient') {
      if (!['minecraft:nether_wart', 'minecraft:soul_sand'].includes(position.expectedName)) throw new Error('醸造用のネザー素材を指定してください。')
      Object.assign(target, { accessPreparation: 'nether_ingredient', expectedName: position.expectedName })
    } else if (position.accessPreparation === 'farm_harvest') {
      if (!['minecraft:wheat', 'minecraft:short_grass', 'minecraft:tallgrass'].includes(position.expectedName) || !Number.isSafeInteger(position.expectedRuntimeId) || position.expectedRuntimeId < 0) throw new Error('畑には受信した作物か種用の草を指定してください。')
      Object.assign(target, { accessPreparation: 'farm_harvest', expectedName: position.expectedName, expectedRuntimeId: position.expectedRuntimeId })
    } else if (position.accessPreparation === 'house_sand') {
      // Player mode's house glass: sand or red sand with open air above (checked in validate).
      Object.assign(target, { accessPreparation: 'house_sand' })
    } else if (position.accessPreparation === 'mine_gravel') {
      // Planned branch mine: top-exposed natural gravel cleared top-down (hazard checks still enforce no gravel above).
      Object.assign(target, { accessPreparation: 'mine_gravel', expectedName: 'minecraft:gravel', expectedRuntimeId: position.expectedRuntimeId ?? null })
    } else if (position.accessPreparation === 'mine_floor') {
      // Planned branch mine: the corridor's own floor slab lifted off an ore under it and laid again after
      // (mine-excavate.js `sealsNothing` checked it holds nothing back).
      if (typeof position.expectedName !== 'string' || !/^minecraft:[a-z0-9_]+_slab$/.test(position.expectedName)) throw new Error('Mine floor lifting needs the received slab name')
      Object.assign(target, { accessPreparation: 'mine_floor', expectedName: position.expectedName, expectedRuntimeId: position.expectedRuntimeId ?? null })
    } else if (position.accessPreparation === 'hand_dig') {
      // The player's climb with every pickaxe worn out: plain rock by hand,
      // slowly and without a drop (checked in validate).
      Object.assign(target, { accessPreparation: 'hand_dig' })
    } else if (position.accessPreparation === 'pillar_descent') {
      // Descending the bot's own dirt pillar one block at a time (2026-11-10):
      // only a received dirt block directly under the feet, with a received
      // solid block right below it, so every drop is exactly one block.
      // The player's climb also stands on the cobblestone it mined on the way.
      if (!['minecraft:dirt', 'minecraft:grass_block', 'minecraft:cobblestone', 'minecraft:cobbled_deepslate'].includes(position.expectedName)) throw new Error('Pillar descent mines only the dirt under the feet')
      Object.assign(target, { accessPreparation: 'pillar_descent', expectedName: position.expectedName, expectedRuntimeId: position.expectedRuntimeId ?? null })
    } else if (position.accessPreparation === 'shaft_descent') {
      // Planned branch-mine direct-down shaft: only the single block directly
      // under the feet, with a received solid dry block below it (user spec 2026-11-27).
      if (typeof position.expectedName !== 'string' || !/^minecraft:[a-z0-9_]+$/.test(position.expectedName)) throw new Error('Shaft descent requires an expected received block name')
      Object.assign(target, { accessPreparation: 'shaft_descent', expectedName: position.expectedName, expectedRuntimeId: position.expectedRuntimeId ?? null })
    } else if (position.accessPreparation === 'quarry' || position.accessPreparation === 'quarry_fluid_roof') {
      // Quarry targets: the quarry planner already chose the block, the tool
      // and checked falling/fluid dependencies; mining re-checks them live.
      const rt = position.requiredTool
      if (rt?.reserve != null && (!Number.isSafeInteger(rt.reserve) || rt.reserve < 1)) throw new Error('Quarry tool reserve must leave at least one received durability use')
      if (typeof position.expectedName !== 'string' || !/^minecraft:[a-z0-9_]+$/.test(position.expectedName) || !(quarryRule(position.expectedName).kind === 'dig' || position.exitShaftOre === true && position.accessPreparation === 'quarry' && quarryRule(position.expectedName).reason === 'PROTECTED_ORE') || position.expectedRuntimeId != null && !Number.isSafeInteger(position.expectedRuntimeId) || rt != null && (!['pickaxe', 'shovel', 'axe', 'hoe', 'shears'].includes(rt.kind) || !Number.isSafeInteger(rt.tier) || rt.tier < 0 || rt.tier > 4)) throw new Error('Quarry mining needs an expected diggable block and a valid tool requirement')
      Object.assign(target, { accessPreparation: position.accessPreparation, expectedName: position.expectedName, expectedRuntimeId: position.expectedRuntimeId ?? null, requiredTool: rt ? { kind: rt.kind, tier: rt.tier, ...(rt.reserve != null ? { reserve: rt.reserve } : {}) } : null, ...(position.allowFullInventory === true ? { allowFullInventory: true } : {}), ...(position.exitShaftOre === true && position.accessPreparation === 'quarry' ? { exitShaftOre: true } : {}) })
      if (position.expectedName === 'minecraft:leaf_litter') {
        const props = position.expectedProperties
        if (!Number.isInteger(position.expectedRuntimeId) || position.expectedRuntimeId < 0 || position.expectedRuntimeId > 4294967295 || rt != null || !props || Array.isArray(props) || Object.keys(props).length !== 2 || !Number.isInteger(props.growth) || props.growth < 0 || props.growth > 3 || !['north', 'south', 'east', 'west'].includes(props['minecraft:cardinal_direction'])) throw new Error('Leaf-litter quarry mining requires exact received growth0..3 properties, runtime and non-tool hand')
        target.expectedProperties = structuredClone(props)
      }
      if (position.accessPreparation === 'quarry_fluid_roof') {
        const source = position.fluidSource, p = source?.position, rule = quarryRule(position.expectedName)
        if (targets.length !== 1 || rule.gravity || !rt || !Number.isSafeInteger(rt.reserve) || rt.reserve < 1 || rule.needs && (rt.kind !== rule.needs || rt.tier < rule.tier) || !p || !['x', 'y', 'z'].every(axis => Number.isSafeInteger(p[axis]) && Math.abs(p[axis]) <= 30000000) || p.x !== target.x || p.y !== target.y - 1 || p.z !== target.z || !['minecraft:lava', 'minecraft:flowing_lava', 'minecraft:water', 'minecraft:flowing_water'].includes(source.expectedName) || !Number.isSafeInteger(source.expectedRuntimeId) || source.expectedRuntimeId < 0 || source.expectedRuntimeId > 4294967295) throw new Error('Fluid-roof mining requires one non-gravity roof, a reserved proper tool and its exact immediately-below water/lava source')
        target.fluidSource = { position: { x: p.x, y: p.y, z: p.z }, expectedName: source.expectedName, expectedRuntimeId: source.expectedRuntimeId }
      }
    } else if (position.accessPreparation === 'obsidian_mine') {
      const rt = position.requiredTool ?? { kind: 'pickaxe', tier: 4, reserve: 1 }
      if (targets.length !== 1 || position.expectedName !== 'minecraft:obsidian' || (position.expectedRuntimeId != null && !Number.isSafeInteger(position.expectedRuntimeId)) || rt.kind !== 'pickaxe' || !Number.isSafeInteger(rt.tier) || rt.tier < 4 || !Number.isSafeInteger(rt.reserve) || rt.reserve < 1) {
        throw new Error('Obsidian mining requires one received obsidian target and a reserved diamond/netherite pickaxe')
      }
      Object.assign(target, { accessPreparation: 'obsidian_mine', expectedName: 'minecraft:obsidian', expectedRuntimeId: position.expectedRuntimeId ?? null, requiredTool: { kind: 'pickaxe', tier: rt.tier, reserve: rt.reserve } })
    } else if (position.accessPreparation != null || position.expectedName != null) {
      if (position.accessPreparation !== 'tree_access' || !(['minecraft:leaf_litter', 'minecraft:vine'].includes(position.expectedName) || /^minecraft:[a-z0-9_]+_leaves$/.test(position.expectedName ?? ''))) throw new Error('植物の準備採掘には許可された対象名が必要です。')
      Object.assign(target, { accessPreparation: 'tree_access', expectedName: position.expectedName })
    }
    return target
  })
  if (new Set(result.map(key)).size !== result.length) throw new Error('同じ採掘座標を重複して指定できません。')
  return result
}

function pickTier (state) {
  if (!Number.isInteger(state.selectedSlot) || !state.heldItem?.name) return 0
  const tool = quarryTool(state.heldItem)
  return tool?.kind === 'pickaxe' ? tool.tier : 0
}

function createMining ({ getState, world, getInput, verifyOwnedBed = null, verifyOwnedShulker = null, verifyOwnedStation = null, verifyOwnedWaterguardTemporary = null, getRawItem = null, isProtected = () => false, now = Date.now, blockTimeoutMs = 15000, logAllowance = () => false, travelDownAllowance = () => false }) {
  if (getRawItem !== null && typeof getRawItem !== 'function' || typeof isProtected !== 'function') throw new Error('Clearance inventory/protection readers must be functions')
  if (verifyOwnedBed !== null && typeof verifyOwnedBed !== 'function') throw new Error('Owned-bed verification must be an explicit callback')
  if (verifyOwnedShulker !== null && typeof verifyOwnedShulker !== 'function') throw new Error('Owned-shulker verification must be an explicit callback')
  if (verifyOwnedStation !== null && typeof verifyOwnedStation !== 'function') throw new Error('Owned-station verification must be an explicit callback')
  if (verifyOwnedWaterguardTemporary !== null && typeof verifyOwnedWaterguardTemporary !== 'function') throw new Error('Waterguard temporary verification must be an explicit callback')
  let timer = null, ladderSneak = false
  let activeInput = null
  let expected = null
  let origin = null
  let dimension = null
  let ownedScope = null
  let shulkerScope = null
  let stationPin = null, stationRunId = 0
  let temporaryPin = null
  let fluidRoofScope = null
  let accessPin = null
  const bedScope = state => JSON.stringify([state.profile ?? null, state.realm?.id ?? null, state.connectionId ?? null, state.startedAt ?? null, String(state.runtimeEntityId ?? ''), state.lifecycle?.deathId ?? null])
  let startedBlockAt = 0
  let status = { phase: 'idle', activeTarget: null, completed: [], remaining: [], reason: null }

  function currentShulkerScope (state) {
    const life = state.lifecycle?.deathId
    if (state.phase !== 'spawned' || state.dead || state.isDead || state.lifecycle?.dead || state.spawnPending || !Number.isFinite(state.health) || state.health <= resourceMinHealth(state) || state.inventory?.known !== true || state.inventory.uncertain || typeof state.profile !== 'string' || !state.profile || state.realm?.id == null || !String(state.realm.id) || typeof state.connectionId !== 'string' || !state.connectionId || typeof state.startedAt !== 'string' || !Number.isFinite(Date.parse(state.startedAt)) || !/^[1-9]\d*$/.test(String(state.runtimeEntityId ?? '')) || state.dimension == null || !Number.isSafeInteger(life) || life < 0) throw new Error('Owned-shulker mining requires the current observed inventory, connection and living scope')
    return JSON.stringify([state.profile, String(state.realm.id), state.connectionId, state.startedAt, String(state.runtimeEntityId), state.dimension, life])
  }

  function requireOwnedShulker (target, state, block) {
    const scope = currentShulkerScope(state)
    if (shulkerScope !== null && status.phase === 'mining' && scope !== shulkerScope) throw new Error('Owned-shulker mining changed connection or life')
    // The owner verifies the same placement receipt even when the current
    // received block is AIR. AIR proves destruction, never item recovery.
    if (typeof verifyOwnedShulker !== 'function' || verifyOwnedShulker(state, target, block) !== true) throw new Error('This shulker lacks the current placement ownership proof')
  }

  function requireOwnedStation (target, state, block) {
    return assertOwnedStation({ state, target, block, verifyOwnedStation, isProtected, scope: status.phase === 'mining' ? stationPin : null })
  }

  function requireOwnedTemporary (target, state, block) {
    return temporaryRemoval.assertOwnedTemporary({ state, target, block, verifyOwnedWaterguardTemporary, isProtected, scope: status.phase === 'mining' ? temporaryPin : null })
  }

  function clearanceScope (state) {
    const life = state.lifecycle?.deathId
    if (typeof state.profile !== 'string' || !state.profile || state.realm?.id == null || !state.connectionId || !state.startedAt || !Number.isFinite(Date.parse(state.startedAt)) || ! /^[1-9]\d*$/.test(String(state.runtimeEntityId ?? '')) || state.dimension == null || !Number.isSafeInteger(life) || life < 0 || state.lifecycle?.dead || state.spawnPending) throw new Error('Stone clearance requires actual current connection and life')
    return JSON.stringify([state.profile,String(state.realm.id),state.connectionId,state.startedAt,String(state.runtimeEntityId),state.dimension,life])
  }
  function clearanceEquipment (state) {
    const scope = clearanceScope(state), slot = state.rawServerSelectedSlot ?? state.rawSelectedSlot
    const raw = typeof getRawItem === 'function' && Number.isInteger(slot) ? getRawItem(slot) : null
    if (state.phase !== 'spawned' || state.dead || state.isDead || !Number.isFinite(state.health) || state.health <= resourceMinHealth(state) || state.inventory?.known !== true || !Number.isInteger(slot) || slot < 0 || slot > 8 || state.selectedSlot !== slot || state.inventory?.uncertain || state.heldItem != null || state.inventory?.items?.some(item => item.slot === slot && item.count > 0) || !raw || raw.network_id !== 0 || raw.count !== 0 || raw.has_stack_id === true && raw.stack_id !== 0) throw new Error('Stone clearance requires an actual server-selected empty hand')
    if (accessPin && status.operation === 'access_clearance' && status.phase === 'mining' && (scope !== accessPin.scope || slot !== accessPin.slot || state.health < accessPin.health)) throw new Error('Stone clearance life, empty hand or health changed')
    return { scope, slot, health: state.health }
  }
  function clearanceTarget (options) {
    if (!options || Array.isArray(options) || options.targets != null || !options.position || Object.keys(options.position).some(k => !['x','y','z'].includes(k)) || !Number.isSafeInteger(options.expectedRuntimeId) || options.expectedRuntimeId < 0 || options.expectedRuntimeId > 4294967295) throw new Error('Stone clearance needs one exact position and received runtime ID')
    return { ...targetList([options.position])[0], accessPreparation:'stone_clearance', expectedName:'minecraft:stone', expectedRuntimeId:options.expectedRuntimeId }
  }
  function validateFluidRoofContext (target, state, block, allowReceivedAir = false) {
    const scope = clearanceScope(state)
    if (fluidRoofScope !== null && status.phase === 'mining' && scope !== fluidRoofScope) throw new Error('Fluid-roof mining changed connection or life')
    const maxHealth = Number.isFinite(state.maxHealth) && state.maxHealth > 0 ? state.maxHealth : 20
    if (!Number.isFinite(state.health) || state.health / maxHealth < 0.70 || state.inventory?.known !== true || state.inventory.uncertain || state.dead || state.isDead || state.lifecycle?.dead || state.phase !== 'spawned') throw new Error('Fluid-roof mining requires at least 70% observed health and known inventory')
    const feetY = state.position.y - 1.62
    const feet = { x: Math.floor(state.position.x), y: Math.floor(feetY + 0.001), z: Math.floor(state.position.z) }
    if (feetY < target.y + 1 - 1e-4 || feet.x === target.x && feet.z === target.z) throw new Error('Fluid-roof mining needs a separate dry column above the roof')
    const floor = world.getBlock(feet.x, feet.y - 1, feet.z)
    if (!fluidRoofNeighbourSafe(floor) || floor.boundingBox !== 'block') throw new Error('Fluid-roof mining requires a received dry full support block')
    for (const y of [feet.y, feet.y + 1]) {
      const body = world.getBlock(feet.x, y, feet.z)
      if (body?.known !== true || !AIR.has(blockName(body)) || body.extra?.length) throw new Error('Fluid-roof mining requires a known dry clear body')
    }
    if (block.protected === true || block.protectionSource || isProtected(target, state, block)) throw new Error('Protected fluid roofs cannot be mined')
    if (!(allowReceivedAir && AIR.has(blockName(block))) && (block.boundingBox !== 'block' || block.diggable !== true || quarryRule(block.name).kind !== 'dig' || quarryRule(block.name).gravity || block.extra?.length)) throw new Error('Fluid roof must remain a diggable full non-gravity block')
    const source = target.fluidSource, p = source.position
    const lava = world.getBlock(p.x, p.y, p.z)
    if (p.x !== target.x || p.y !== target.y - 1 || p.z !== target.z || lava?.known !== true || lava.name !== source.expectedName || lava.runtimeId !== source.expectedRuntimeId || lava.properties?.liquid_depth !== 0 || lava.extra?.length) throw new Error('Fluid-roof immediately-below source changed or is unobserved')
    for (const d of adjacent) {
      if (d.y === -1) continue
      const b = world.getBlock(target.x + d.x, target.y + d.y, target.z + d.z)
      if (!fluidRoofNeighbourSafe(b)) throw new Error('Fluid-roof other neighbours must remain received and dry')
    }
  }
  function validate (target, state, removed = new Set(), previousAim = null) {
    if (state.phase !== 'spawned' || !state.position) throw new Error('ワールドへの参加と位置取得が必要です。')
    if (state.gameMode !== 'survival' && state.gameMode !== 0) throw new Error('サバイバルモード専用です。')
    const clearance = target.accessPreparation === 'stone_clearance'
    if (clearance) clearanceEquipment(state)
    const ownedBedAttempt = target.accessPreparation === 'owned_bed' && target.expectedName === 'minecraft:bed'
    if (state.dead || state.isDead || !Number.isFinite(state.health) || state.health <= (ownedBedAttempt ? 0 : resourceMinHealth(state))) throw new Error('体力を確認できないか、体力が少ないため停止します。')
    if (!state.inventory.known) throw new Error('持ち物の一覧をまだ取得できていません。')
    // A quarry with every storage box full (passive, dig-through policy) mines
    // with a full bag and leaves the drops; only plain quarry targets may.
    // Bare-hand digging of plain rock (the player's storage room digs a wall
    // with a stone stack in hand to free a slot) drops nothing to pick up.
    // A long-travel step or way down is dug with a full bag too: the drop is left where it falls. With 36 slots taken the
    // trip home to bank them was refused at every carved step 「持ち物が満杯です。」 (live 2026-12-09 20:58 JST, grass_block).
    const fullAllowed = target.allowFullInventory === true && target.accessPreparation === 'quarry' || target.accessPreparation === 'pillar_descent' || target.accessPreparation === 'hand_dig' || target.accessPreparation === 'travel_down' || target.travelStep === true
    const stationStackRoom = target.accessPreparation === 'owned_station' && state.inventory.items.some(item => Number.isInteger(item.slot) && item.slot >= 0 && item.slot < 36 && item.name === target.expectedName && Number.isSafeInteger(item.count) && item.count > 0 && item.count < 64)
    // A full bag still takes what stacks onto a stack it carries: a log onto its logs, the cobblestone of a stone onto its
    // cobblestone. With 36 slots taken (the expansion's materials) and three stacks of logs at 5, 3 and 1, every log was
    // refused 「持ち物が満杯です。」 and 「log を準備しています（9/16）」 stood for thirty-three minutes (live 2026-12-01
    // 01:46-02:19 JST).
    const dropOf = name => name === 'minecraft:stone' ? 'minecraft:cobblestone' : /_log$|^minecraft:(?:cobblestone|dirt|andesite|diorite|granite|obsidian)$/.test(name ?? '') ? name : null
    const dropName = dropOf(world.getBlock(target.x, target.y, target.z)?.name)
    const dropStackRoom = !!dropName && state.inventory.items.some(item => Number.isInteger(item.slot) && item.slot >= 0 && item.slot < 36 && item.name === dropName && Number.isSafeInteger(item.count) && item.count > 0 && item.count < 64)
    if (!fullAllowed && !stationStackRoom && !dropStackRoom && state.inventory.items.filter(item => item.slot < 36).length >= 36) throw new Error('持ち物が満杯です。')
    const feet = { x: Math.floor(state.position.x), y: Math.floor(state.position.y - 1.62 + 0.001), z: Math.floor(state.position.z) }
    const feetY = state.position.y - 1.62
    const support = world.getBlock(feet.x, feet.y - 1, feet.z)
    const shaft = target.accessPreparation === 'shaft_descent'
    const gravelFoot = p => shaft && require('../common/supported-gravel').supportedGravel(q => world.getBlock(q.x, q.y, q.z), p)
    const gravelStep = support?.name === 'minecraft:gravel' && gravelFoot(target)
    const slabFooting = !['pillar_descent', 'shaft_descent', 'travel_down'].includes(target.accessPreparation) && require('../common/cobblestone-slab').bottomSlabFooting(world, state)
    // Hanging on a received ladder:
    // - site_levelling clears a block in the same column right over the head (Waterguard roof hatch, live 2026-12-04 00:13 JST).
    // - mid-shaft landing construction (mine-shaft.js / mine-lighting.js) clears the doorway and floor beside a rung
    //   when the shaft already continues below that layer (live 2026-12-04 21:32-21:49 JST, upper Y=16 over Y=-55 shaft).
    const onLadderBlock = /(?:^|_)ladder$/.test(blockName(world.getBlock(feet.x, feet.y, feet.z)))
    const ladderStance = target.onLadder === true && onLadderBlock && (
      target.accessPreparation === 'site_levelling'
        ? (target.x === feet.x && target.z === feet.z && target.y > feet.y && target.y <= feet.y + 3)
        : !(target.x === feet.x && target.z === feet.z && target.y <= feet.y)
    )
    // Gravel or sand underfoot falls only when what holds it up goes: standing on it over a solid block, a dig off
    // that column is safe. Every dig was refused from gravel in a 1x1 hole by a pool and the Bot stood eleven minutes
    // (live 2026-12-05 19:24-19:35 JST, feet (15322,14,11445) on gravel over gravel and stone).
    const fallingFooting = FALLING_FOOTING.test(blockName(support)) && !(target.x === feet.x && target.z === feet.z && target.y < feet.y) && (() => {
      for (let y = feet.y - 2; y >= feet.y - 6; y--) {
        const under = world.getBlock(feet.x, y, feet.z)
        if (under?.known !== true || under.boundingBox !== 'block') return false
        if (!FALLING_FOOTING.test(blockName(under))) return !HAZARDS.test(blockName(under))
      }
      return false
    })()
    const snowFooting = require('../movement/snow-stance').snowStance((x, y, z) => world.getBlock(x, y, z), feetY, state.position.x, state.position.z) != null
    if (!slabFooting && !ladderStance && (Math.abs(feetY - Math.round(feetY)) > 0.05 && !snowFooting || !support.known || AIR.has(blockName(support)) || HAZARDS.test(blockName(support)) && !fallingFooting && !gravelStep)) {
      throw new Error('通常の地面に静止していることを確認できません。')
    }
    // A plant or leaf litter in the feet cell itself holds nothing up: the night pit takes it first by a trip's step, as
    // it hides the top face of the first cell to dig (travel/pit-tool.js `clearStand`).
    const ownPlant = target.travelStep === true && target.x === feet.x && target.z === feet.z && target.y === feet.y && GROUND_PLANTS.includes(blockName(world.getBlock(target.x, target.y, target.z)))
    const descent = target.accessPreparation === 'pillar_descent' || target.accessPreparation === 'shaft_descent'
    if (descent) {
      const below = world.getBlock(target.x, target.y - 1, target.z), here = world.getBlock(target.x, target.y, target.z)
      const dryBeside = (p, offset) => {
        const b = world.getBlock(p.x, p.y, p.z)
        return b?.known === true && !/water|lava/.test(blockName(b)) && (!b.extra?.length || temporaryRemoval.wateredStairBackBeside(offset, b))
      }
      if (target.x !== feet.x || target.z !== feet.z || target.y !== feet.y - 1) throw new Error('Pillar descent mines only the block directly under the feet')
      if (here?.known !== true || here.name !== target.expectedName || target.expectedRuntimeId != null && here.runtimeId !== target.expectedRuntimeId) throw new Error('Pillar descent needs received dirt under the feet')
      if (below?.known !== true || below.boundingBox !== 'block' || AIR.has(blockName(below)) ||
        HAZARDS.test(blockName(below)) && !gravelFoot({ ...target, y: target.y - 1 })) throw new Error('Pillar descent needs a received solid block right below the dirt')
      if (![{ x: 1, z: 0 }, { x: -1, z: 0 }, { x: 0, z: 1 }, { x: 0, z: -1 }].every(d => dryBeside({ x: target.x + d.x, y: target.y, z: target.z + d.z }, { x: d.x, y: 0, z: d.z }) && dryBeside({ x: target.x + d.x, y: feet.y, z: target.z + d.z }, { x: d.x, y: 0, z: d.z }))) throw new Error('Pillar descent needs received dry surroundings')
    } else if (target.accessPreparation === 'travel_down') {
      // Long travel only (2026-11-14, coordinator): the block right under the
      // feet, to get down from a canopy or to dig the night pit. The runtime
      // checks the fall onto received ground before asking.
      if (target.x !== feet.x || target.z !== feet.z || target.y !== feet.y - 1) throw new Error('Travel descent mines only the block directly under the feet')
      if (!(() => { try { return travelDownAllowance() === true } catch { return false } })()) throw new Error('Travel descent is allowed only during long travel')
    } else if (target.x === feet.x && target.z === feet.z && target.y <= feet.y && !(snowFooting && target.y === feet.y) && !ownPlant) throw new Error('自分の足元は掘れません。')
    const block = world.getBlock(target.x, target.y, target.z)
    if (!block.known) throw new Error('対象ブロックをまだ読み取れていません。')
    const harvestRule = quarryRule(block.name)
    // 2026-11-14 user decision (relay): logs may be cut only to prepare a long trip, about 10, starting empty-handed. Leaves stay off, the quarry rule stays.
    const logAllowed = harvestRule.reason === 'WOOD_HARVEST_DISABLED' && /_log$|_stem$/.test(block.name ?? '') && (() => { try { return logAllowance() === true } catch { return false } })()
    // Leaves only under the feet during long travel (coordinator 2026-11-14:
    // getting down is not harvesting; the quarry never handles leaves), or blocking
    // sight to a log during tree cutting (`tree_access`, user spec 2026-11-27).
    const leafDown = target.accessPreparation === 'travel_down' && harvestRule.reason === 'LEAF_HARVEST_DISABLED' && /leaves$/.test(block.name ?? '')
    const leafTree = target.accessPreparation === 'tree_access' && harvestRule.reason === 'LEAF_HARVEST_DISABLED' && /^minecraft:(?:[a-z0-9_]+_leaves|leaf_litter|azalea|flowering_azalea)$/.test(block.name ?? '') && block.protected !== true && !block.protectionSource && !block.extra?.length
    // Levelling a plot clears its trees too (`plotTree` below): the rule against harvesting wood and leaves is about
    // what a quarry takes, not about what stands where a house is built (leaf litter on the plot stood
    // 「LEAF_HARVEST_DISABLED」, live 2026-11-30 00:54-00:59 JST at (15338, 77, 11504)).
    if (['WOOD_HARVEST_DISABLED', 'LEAF_HARVEST_DISABLED'].includes(harvestRule.reason) && !logAllowed && !leafDown && !leafTree && !ownPlant && target.accessPreparation !== 'site_levelling') throw Object.assign(new Error(harvestRule.reason), { code: harvestRule.reason })
    const name = blockName(block)
    if (target.accessPreparation === 'tree_access' && (!(isDryAccessPlant(block) || leafTree) || block.name !== target.expectedName)) throw new Error('準備採掘の植物が変更されたか、乾いた未保護の植物ではありません。')
    const ownedBed = target.accessPreparation === 'owned_bed' && name === 'bed' && block.name === target.expectedName && typeof verifyOwnedBed === 'function' && verifyOwnedBed(state, target, block) === true
    if (target.accessPreparation === 'owned_bed' && !ownedBed) throw new Error('This bed lacks the current portable-bed ownership proof')
    const ownedStation = target.accessPreparation === 'owned_station'
    if (ownedStation) {
      if (requireOwnedStation(target, state, block)) throw new Error('Owned-station mining needs the placed block, not AIR')
      if (target.expectedName === 'minecraft:furnace') {
        const held = quarryTool(state.heldItem?.name)
        if (held?.kind !== 'pickaxe' || held.tier < 1 || !Number.isInteger(state.selectedSlot) || state.selectedSlot < 0 || state.selectedSlot > 8 || !state.inventory.items.some(item => item.slot === state.selectedSlot && item.name === state.heldItem.name && item.count > 0)) throw new Error('Owned-furnace recovery requires a received selected pickaxe')
        if (state.heldItem?.durabilityKnown !== true || !Number.isFinite(state.heldItem.durabilityRemaining) || state.heldItem.durabilityRemaining <= 1) throw new Error('Owned-furnace pickaxe has no confirmed available durability')
      }
    }
    const ownedTemporary = target.accessPreparation === 'waterguard_temporary'
    if (ownedTemporary && requireOwnedTemporary(target, state, block)) throw new Error('Waterguard temporary removal needs its placed block before mining starts')
    const ownedShulker = target.accessPreparation === 'owned_shulker'
    if (ownedShulker) {
      if (!isShulkerBlock(block.name) || block.name !== target.expectedName || target.expectedRuntimeId != null && block.runtimeId !== target.expectedRuntimeId) throw new Error('Owned shulker block changed from its placement receipt')
      requireOwnedShulker(target, state, block)
      if (target.requiredTool) {
        const held = quarryTool(state.heldItem?.name)
        if (held?.kind !== 'pickaxe' || held.tier < target.requiredTool.tier) throw new Error('Owned-shulker retrieval requires a pickaxe')
        if (state.heldItem?.durabilityKnown !== true || !Number.isFinite(state.heldItem?.durabilityRemaining) || state.heldItem.durabilityRemaining <= target.requiredTool.reserve) throw new Error('Owned-shulker pickaxe has no confirmed available durability')
      }
    }
    const fluidRoof = target.accessPreparation === 'quarry_fluid_roof'
    const obsidianMine = target.accessPreparation === 'obsidian_mine'
    const quarry = target.accessPreparation === 'quarry' || fluidRoof
    if (quarry) {
      if (block.name !== target.expectedName || target.expectedRuntimeId != null && block.runtimeId !== target.expectedRuntimeId) throw new Error('露天掘りの対象ブロックが計画時から変わりました。')
      if (target.expectedName === 'minecraft:leaf_litter' && (!isDeepStrictEqual(block.properties, target.expectedProperties) || quarryTool(state.heldItem?.name))) throw new Error('Leaf-litter received properties or non-tool hand changed before quarry mining')
      if (block.protected === true || block.protectionSource || isProtected(target, state, block)) throw new Error('保護されたブロックは露天掘りでも壊しません。')
      if (target.requiredTool) {
        const held = quarryTool(state.heldItem?.name)
        if (!held || held.kind !== target.requiredTool.kind || held.tier < target.requiredTool.tier) throw new Error(`回収に必要な道具を手に持っていません: ${name}`)
        if (target.requiredTool.reserve != null) {
          if (state.heldItem?.durabilityKnown !== true || !Number.isFinite(state.heldItem?.durabilityRemaining)) throw new Error('TOOL_DURABILITY_UNKNOWN')
          if (state.heldItem.durabilityRemaining <= target.requiredTool.reserve) throw new Error('TOOL_DURABILITY_RESERVE')
        }
      }
    }
    if (fluidRoof) validateFluidRoofContext(target, state, block)
    if (obsidianMine) validateObsidianMine({ target, state, world, block, isProtected, pickTier })
    // Player mode's starter house only: its own wooden door, taken down while
    // work inside is left (src/modes/house/house-build.js openDoorway).
    const houseDoor = target.accessPreparation === 'house_door' && /^minecraft:[a-z_]+_door$/.test(block.name ?? '') && !/iron/.test(block.name ?? '') && block.name === target.expectedName
    // Player mode's house glass (src/modes/house/house-supply.js): sand or red
    // sand only, never other falling blocks (live 2026-11-17: every sand plan
    // was refused 「このブロックは自動採掘の対象外です: sand」).
    const houseSand = target.accessPreparation === 'house_sand' && /^(?:red_)?sand$/.test(name)
    if (target.accessPreparation === 'house_sand' && !houseSand) throw new Error(`砂だけを掘ります: ${name}`)
    const mineGravel = (target.accessPreparation === 'mine_gravel' || gravelStep) && name === 'gravel' && !block.protected && !block.protectionSource && !isProtected(target, state, block)
    if (target.accessPreparation === 'mine_gravel' && !mineGravel) throw new Error(`採掘場の砂利だけを掘ります: ${name}`)
    const mineFloor = target.accessPreparation === 'mine_floor' && /_slab$/.test(name) && block.name === target.expectedName && (target.expectedRuntimeId == null || block.runtimeId === target.expectedRuntimeId) && !block.protected && !block.protectionSource && !isProtected(target, state, block)
    if (target.accessPreparation === 'mine_floor' && !mineFloor) throw new Error(`採掘場の床の半ブロックだけを外します: ${name}`)
    if (mineFloor && pickTier(state) < 1) throw new Error(`適切なツルハシの装備を確認できません: ${name}`)
    const stronghold = target.accessPreparation === 'stronghold_access'
    if (stronghold && caveStone(target.expectedName) && (!target.travelStep || !ordinaryStone(block))) throw Error('要塞の階段を掘るための天然の岩を再確認します。')
    if (stronghold && (state.dimension !== 'overworld' || block.name !== target.expectedName || block.runtimeId !== target.expectedRuntimeId || pickTier(state) < 1 || block.protected || block.protectionSource || isProtected(target, state, block))) throw Error('要塞の対象・ツルハシを再確認しています。')
    const endTarget = target.accessPreparation === 'end_expedition'
    if (endTarget && (state.dimension !== 'end' || block.name !== target.expectedName || pickTier(state) < (block.name === 'minecraft:obsidian' ? 4 : 1) || block.protected || block.protectionSource || isProtected(target, state, block))) throw Error('エンドの対象と手に持ったツルハシを確認します。')
    const ingredient = target.accessPreparation === 'nether_ingredient'
    if (ingredient && (state.dimension !== 'nether' || block.name !== target.expectedName || block.protected || block.protectionSource || isProtected(target, state, block))) throw new Error('取得したネザーの素材だけを掘れます。')
    const farmHarvest = target.accessPreparation === 'farm_harvest'
    if (farmHarvest && (state.dimension !== 'overworld' || block.name !== target.expectedName || block.runtimeId !== target.expectedRuntimeId || name === 'wheat' && block.properties?.growth !== 7 || block.protected || block.protectionSource || isProtected(target, state, block))) throw new Error('収穫対象が変わったか、作物がまだ育っていません。')
    // Levelling a building site digs whatever natural block stands on it: the short list above is for work that
    // chooses its blocks, and a plot is whatever the world put there. Until 2026-11-29 the site accepted a block as
    // ground by one list (house/waterguard-site.js) and this file dug by another, and the build stood on each block
    // only one of them knew (short_grass, 22:58-23:04 JST). The quarry's table of what may be dug decides here too.
    const levelRule = target.accessPreparation === 'site_levelling' ? levellingRule(block.name) : null
    const plotTree = ['WOOD_HARVEST_DISABLED', 'LEAF_HARVEST_DISABLED'].includes(harvestRule.reason)
    // A torch on the plot is the Bot's own lighting; the build that asks for it by name puts its own block there next.
    // So is a crafting table (it holds nothing), but only for the build's own request to clear a cell of its blueprint
    // (`clearOwn`, house/waterguard-place.js): an ordinary levelling request leaves every table where it stands.
    const ownTable = name === 'crafting_table' && target.clearOwn === true
    const levelling = (levelRule?.kind === 'dig' || levelRule && (plotTree || name === 'torch' || ownTable)) && block.name === target.expectedName && block.protected !== true && !block.protectionSource && !isProtected(target, state, block)
    if (target.accessPreparation === 'site_levelling' && !levelling) throw new Error(`整地では掘らないブロックです: ${name}（${levelRule?.kind === 'dig' || plotTree || name === 'torch' || ownTable ? '保護されているか、受信した種類が変わりました' : levelRule?.reason ?? '不明'}）`)
    if (levelling && levelRule.needs === 'pickaxe' && pickTier(state) < levelRule.tier) throw new Error(`適切なツルハシの装備を確認できません: ${name}`)
    // A path can clear snow without collecting snowballs. The quarry
    // harvest rule still requires the shovel and its ordinary drop proof.
    const snowCut = target.accessPreparation === 'travel_snow' ||
      (target.accessPreparation === 'travel_down' && target.expectedName === 'minecraft:snow')
    if (snowCut && (state.dimension !== 'overworld' || block.name !== target.expectedName || block.runtimeId !== target.expectedRuntimeId ||
        block.boundingBox !== 'block' || block.extra?.length || block.natural === false || block.protected || block.protectionSource ||
        isProtected(target, state, block))) throw Error('通路の雪ブロックが変わったか、保護されています。')
    if (!snowCut && !farmHarvest && !endTarget && !quarry && !obsidianMine && !levelling && !ingredient && !stronghold && !HAND.has(name) && !PICK.has(name) && !ownedBed && !ownedShulker && !ownedStation && !ownedTemporary && !logAllowed && !leafDown && !leafTree && !houseDoor && !houseSand && !mineGravel && !mineFloor) throw new Error(`このブロックは自動採掘の対象外です: ${name}`)
    if (clearance && (block.name !== 'minecraft:stone' || block.runtimeId !== target.expectedRuntimeId || block.protected === true || block.protectionSource || block.natural === false || isProtected(target, state, block))) throw new Error('Stone clearance target changed or is protected')
    const handDig = target.accessPreparation === 'hand_dig'
    if (handDig && !HAND_ROCK.has(name)) throw new Error(`素手で掘るのは普通の石だけです: ${name}`)
    if (!clearance && !quarry && !handDig && target.accessPreparation !== 'pillar_descent' && PICK.has(name) && pickTier(state) < PICK.get(name)) throw new Error(`適切なツルハシの装備を確認できません: ${name}`)
    if (block.extra?.some(layer => !AIR.has(blockName(layer)))) throw new Error('対象に水などの追加レイヤーがあります。')
    if (!obsidianMine) for (const offset of adjacent) {
      const neighbour = world.getBlock(target.x + offset.x, target.y + offset.y, target.z + offset.z)
      if (!neighbour.known) throw new Error('対象の周辺に未取得のブロックがあります。')
      // Only this already-verified, exact source directly below the one roof
      // is exceptional. All other quarry hazards and unknown cells still deny.
      if (fluidRoof && offset.y === -1) continue
      if (ownedTemporary && temporaryRemoval.sealedNeighbour(target, offset, neighbour)) continue
      if (levelling && temporaryRemoval.wateredFloorBelow(offset, neighbour)) continue
      if (levelling && temporaryRemoval.wateredCeilingAbove(offset, neighbour)) continue
      if (temporaryRemoval.wateredStairBackBeside(offset, neighbour)) continue
      // Temporarily opening a dry Waterguard block to waterlog an enclosed cell behind it may border a waterlogged
      // solid blueprint block (stairs/slab/wall): open water and lava still deny (live 2026-12-04 07:00-07:12 JST).
      if (levelling && target.waterguardOpener === true && waterloggedSupport(neighbour)) continue
      // Mining a temporary drain plug directly above a draining water column (offset.y === -1, e.g. clearWaterColumn
      // for torch-13 at (15339, 80, 11518)) cannot pull water upward; lateral/overhead water and lava still deny.
      if (levelling && target.waterguardOpener === true && offset.y === -1 && /^minecraft:(?:flowing_)?water$/.test(neighbour.name ?? '') && !neighbour.extra?.length) continue
      // Quarry: falling neighbours are ordered by the planner (top-down); fluids
      // and unknown cells still stop the dig.
      // Levelling goes from the top down in the open, as the quarry does: sand or gravel beside the cut only settles.
      if (stronghold && unsafeSulfur(neighbour.name)) throw Error('要塞の通路に硫黄の突起または活性のある硫黄が隣接しています。')
      const hazards = quarry || levelling ? QUARRY_HAZARDS : HAZARDS
      // A tree's log beside water (a trunk on a bank, mangrove roots, waterlogged leaves): the water only flows into the
      // cut cell, as it does beside any bank. Three trees by the house were refused 「対象の隣に液体・落下ブロック」 over and
      // over while the Bot had no log for two hours (live 2026-12-09 08:39-10:45 JST: acacia (15309, 71-72, 11498), oak
      // (15325, 74, 11537), oak (15417, 62, 11541)). Lava, sand and gravel beside it still deny.
      if (WOOD.test(name) && waterOnly(neighbour)) continue
      // A falling block directly below the target stays where it is when the
      // target goes: nothing falls into the hole (real Realm 2026-11-16: two
      // diamond ores with visible top faces were refused for the gravel under
      // them, 13 stops in three hours). Beside or above it still denies.
      if (!quarry && offset.y === -1 && offset.x === 0 && offset.z === 0 && FALLING_BELOW.test(blockName(neighbour)) && !neighbour.extra?.some(layer => !AIR.has(blockName(layer)))) continue
      // A falling block beside the target that rests on a received solid,
      // non-falling block also stays: the target is not what holds it (real
      // Realm 2026-11-16 08:39 JST: the climb to the surface stopped under a
      // stone with gravel on one side, five times in twenty minutes).
      // Sand beside sand being dug: it rests on its own column, not on the target.
      if (target.accessPreparation === 'house_sand' && offset.y === 0 && FALLING_BELOW.test(blockName(neighbour)) && !neighbour.extra?.some(layer => !AIR.has(blockName(layer)))) continue
      if (!quarry && offset.y === 0 && FALLING_BELOW.test(blockName(neighbour)) && !neighbour.extra?.some(layer => !AIR.has(blockName(layer)))) {
        let supported = false
        for (let dy = 1; dy <= 8; dy++) {
          const rest = world.getBlock(target.x + offset.x, target.y - dy, target.z + offset.z)
          if (rest?.known !== true || rest.boundingBox !== 'block' || AIR.has(blockName(rest)) || rest.extra?.some(layer => !AIR.has(blockName(layer)))) break
          if (!HAZARDS.test(blockName(rest))) { supported = true; break }
          if (!FALLING_BELOW.test(blockName(rest))) break
        }
        if (supported) continue
      }
      if (hazards.test(blockName(neighbour)) || neighbour.extra?.some(layer => hazards.test(blockName(layer)))) {
        throw new Error('対象の隣に液体・落下ブロックなどがあります。')
      }
    }
    // The centre can be hidden by the cell above a stair target while its near
    // side remains visible. Aim at a proven visible face, including its actual
    // ray-entry side and reach, and retain that exact point for later checks.
    const options = { eye: state.position, target, world, maxReach: 4.5, removed, torchTarget: !!levelling && name === 'torch' }
    // Hanging on the ladder with the eye inside the very block to cut (the hatch dirt, 1.62 over feet 83.51 is y 85.13 in
    // (15339, 85, 11514)): no ray from the eye enters a face of it, and every cut was 「射程内の採掘面への視線が遮られている
    // か、未取得です。」 (live 2026-12-04 00:28-00:35 JST). The face under the eye is taken, the one the head came in by.
    const eyeAt = state.position, eyeInside = ladderStance && Math.floor(eyeAt.x) === target.x && Math.floor(eyeAt.y) === target.y && Math.floor(eyeAt.z) === target.z
    const insideAim = eyeInside ? (() => { const point = { x: eyeAt.x, y: target.y + 0.001, z: eyeAt.z }; return { point, hit: { ...point, y: target.y }, face: 0, distance: Math.max(0.01, eyeAt.y - point.y) } })() : null
    const aim = insideAim ? insideAim : ownedTemporary ? temporaryRemoval.temporaryAim({ ...options, previousAim }) : ownedBed ? bedVisibleFace({ ...options, previousAim }) : previousAim ? traceBlockFace({ ...options, point: previousAim.point }) : selectVisibleBlockFace(options)
    if (!aim || previousAim && aim.face !== previousAim.face) throw new Error('射程内の採掘面への視線が遮られているか、未取得です。')
    return { position: target, name: block.name, runtimeId: block.runtimeId, distance: Number(aim.distance.toFixed(2)), aim }
  }

  function preview (targets) { return previewChecked(targetList(targets)) }
  function previewAccessClearance (options) { return { ...previewChecked([clearanceTarget(options)]), operation:"access_clearance", willDrop:false, collected:false } }
  function previewChecked (targets) {
    const state = getState()
    const checked = []
    const errors = []
    const removed = new Set()
    if (!getInput()) errors.push('現在の接続では採掘入力を利用できません。')
    for (const target of targets) {
      try {
        checked.push(validate(target, state, removed))
        removed.add(key(target))
      } catch (error) {
        errors.push(`${key(target)}: ${error.message}`)
      }
    }
    return { ready: errors.length === 0, targets: checked, errors, movement: false }
  }

  function stop (reason = '停止しました。', phase = 'stopped') {
    if (timer) clearInterval(timer)
    timer = null
    if (ladderSneak) { ladderSneak = false; activeInput?.setStationarySneak?.(false) }
    activeInput?.stop()
    activeInput = null
    status.phase = phase
    status.reason = reason
    status.activeTarget = null
    return snapshot()
  }

  function beginNext () {
    if (!status.remaining.length) {
      stop('指定されたブロックの破壊をサーバーから確認しました。', 'completed')
      return
    }
    const target = status.remaining[0]
    expected = validate(target, getState())
    status.activeTarget = { ...target }
    startedBlockAt = now()
    // Only a dig while hanging on a ladder holds sneak; ordinary digs leave the input stream untouched.
    if (target.onLadder === true) { activeInput.setStationarySneak?.(true); ladderSneak = true }
    activeInput.lookAt(expected.aim.point)
    activeInput.start()
    // A bed's top face is 9/16 high (live 2026-11-17 12:08 JST: its top-face hit
    // was refused as 交点が指定されたブロック面にありません).
    activeInput.sendAction('start_break', target, expected.aim.face, { hitPoint: expected.aim.hit, ...(expected.name === 'minecraft:bed' ? { topHeight: BED_HEIGHT } : {}), ...(expected.aim.selectionBlock ? { selectionBlock: expected.aim.selectionBlock } : {}) })
  }

  function check () {
    if (status.phase !== 'mining' || !status.activeTarget || !activeInput) return
    try {
      const state = getState()
      if (state.phase !== 'spawned' || state.dimension !== dimension || !state.position || Math.hypot(state.position.x - origin.x, state.position.y - origin.y, state.position.z - origin.z) > 0.3) {
        throw new Error('接続・次元・プレイヤー位置が変わったため停止しました。')
      }
      const target = status.activeTarget
      if (ownedScope && (ownedScope !== bedScope(state) || state.dead || state.isDead || !(state.health > 0))) throw new Error('Owned-bed mining changed player life or connection')
      if (shulkerScope !== null && currentShulkerScope(state) !== shulkerScope) throw new Error('Owned-shulker mining changed connection or life')
      if (target.accessPreparation === 'stone_clearance') clearanceEquipment(state)
      const block = world.getBlock(target.x, target.y, target.z)
      if (target.accessPreparation === 'quarry_fluid_roof') validateFluidRoofContext(target, state, block, true)
      if (target.accessPreparation === 'owned_shulker') requireOwnedShulker(target, state, block)
      if (target.accessPreparation === 'owned_station') requireOwnedStation(target, state, block)
      if (target.accessPreparation === 'waterguard_temporary') requireOwnedTemporary(target, state, block)
      if (target.accessPreparation === 'stone_clearance' && (block.protected === true || block.protectionSource || isProtected(target, state, block))) throw new Error('Stone clearance target became protected')
      const cleared = block.known && (AIR.has(blockName(block)) || target.waterguardOpener === true && /^minecraft:(?:flowing_)?water$/.test(block.name ?? '') && !block.extra?.length || target.accessPreparation === 'obsidian_mine' && /^(?:flowing_)?(?:water|lava)$/.test(blockName(block)))
      if (cleared) {
        activeInput.stop()
        status.completed.push(status.remaining.shift())
        if (status.operation === 'access_clearance') { status.blockCleared = true; status.confirmedBy = 'received_block_air'; status.serverConfirmed = true }
        if (target.accessPreparation === 'owned_shulker') { status.blockCleared = true; status.confirmedBy = 'received_block_air'; status.serverConfirmed = true }
        if (target.accessPreparation === 'owned_station') { status.blockCleared = true; status.confirmedBy = 'received_block_air'; status.serverConfirmed = true }
        if (target.accessPreparation === 'waterguard_temporary') { status.blockCleared = true; status.confirmedBy = 'received_block_air'; status.serverConfirmed = true }
        if (target.accessPreparation === 'quarry_fluid_roof') { status.blockCleared = true; status.confirmedBy = 'received_block_air'; status.serverConfirmed = true }
        if (target.accessPreparation === 'obsidian_mine') { status.blockCleared = true; status.confirmedBy = AIR.has(blockName(block)) ? 'received_block_air' : 'received_block_cleared'; status.serverConfirmed = true }
        beginNext()
        return
      }
      const current = validate(target, state, new Set(), expected.aim)
      // Redstone ore lights up when it is struck and goes dark again: the same ore, not a changed target (live 2026-12-05
      // 08:01-08:09 JST: the ceiling redstone at (15322,-53,11481/11482) stopped every break on its first hit, 4 times).
      if (current.runtimeId !== expected.runtimeId && sameRedstone(current.name, expected.name)) { expected.runtimeId = current.runtimeId; expected.name = current.name }
      if (current.runtimeId !== expected.runtimeId) throw new Error('対象ブロックが変更されたため停止しました。')
      if (now() - startedBlockAt >= blockTimeoutMs) throw new Error('制限時間内にブロック破壊を確認できませんでした。')
      if (!activeInput.stats().running) throw new Error('入力送信が停止しました。')
    } catch (error) { stop(error.message, 'failed') }
  }

  // Called after the host has applied received terrain to the world reader.
  // Coalesce a packet burst without waiting for the 100ms watchdog. The
  // packet is only a wake-up: received world state remains the completion proof.
  let pendingObservation = null
  function applyPacket (name, packet) {
    if (status.phase !== 'mining' || !status.activeTarget) return
    const target = status.activeTarget
    const touches = entry => entry?.position && (['x', 'y', 'z'].every(axis => entry.position[axis] === target[axis]) || (target.accessPreparation === 'quarry_fluid_roof' || target.accessPreparation === 'obsidian_mine') && ['x', 'y', 'z'].reduce((sum, axis) => sum + Math.abs(entry.position[axis] - target[axis]), 0) === 1)
    if (name === 'update_block') { if (!touches(packet)) return }
    else if (name === 'update_subchunk_blocks') { if (![...(packet.blocks ?? []), ...(packet.extra ?? [])].some(touches)) return }
    else if (name !== 'subchunk' && name !== 'level_chunk') return
    const run = status
    if (pendingObservation === run) return
    pendingObservation = run
    queueMicrotask(() => {
      if (pendingObservation === run) pendingObservation = null
      if (status === run && status.phase === 'mining') check()
    })
  }

  function start (targets) { return startChecked(targetList(targets), false) }
  function startAccessClearance (options) { return startChecked([clearanceTarget(options)], true) }
  function startChecked (targets, clearance) {
    if (status.phase === 'mining') throw new Error('すでに採掘中です。先に停止してください。')
    const plan = previewChecked(targets)
    if (!plan.ready) throw new Error(plan.errors.join('\n'))
    accessPin = clearance ? clearanceEquipment(getState()) : null
    activeInput = getInput()
    origin = { ...getState().position }
    dimension = getState().dimension
    ownedScope = targets.some(target => target.accessPreparation === 'owned_bed') ? bedScope(getState()) : null
    const ownsShulker = targets.some(target => target.accessPreparation === 'owned_shulker')
    shulkerScope = ownsShulker ? currentShulkerScope(getState()) : null
    const ownsStation = targets.some(target => target.accessPreparation === 'owned_station')
    stationPin = ownsStation ? stationScope(getState()) : null
    const ownsTemporary = targets.some(target => target.accessPreparation === 'waterguard_temporary')
    temporaryPin = ownsTemporary ? temporaryRemoval.temporaryScope(getState()) : null
    const fluidRoof = targets.some(target => target.accessPreparation === 'quarry_fluid_roof')
    fluidRoofScope = fluidRoof ? clearanceScope(getState()) : null
    status = { phase: 'mining', activeTarget: null, completed: [], remaining: structuredClone(targets), reason: null, ...(clearance ? {operation:'access_clearance',willDrop:false,collected:false,blockCleared:false,serverConfirmed:false} : ownsShulker ? { operation: 'owned_shulker', collected: false, blockCleared: false, serverConfirmed: false } : ownsStation ? { operation: 'owned_station', stationRunId: ++stationRunId, collected: false, blockCleared: false, serverConfirmed: false } : fluidRoof ? { operation: 'quarry_fluid_roof', blockCleared: false, serverConfirmed: false } : {}) }
    if (ownsTemporary) Object.assign(status, { operation: 'waterguard_temporary', collected: false, blockCleared: false, serverConfirmed: false })
    try {
      beginNext()
      timer = setInterval(check, 100)
    } catch (error) {
      stop(error.message, 'failed')
      throw error
    }
    return snapshot()
  }
  function snapshot () { return structuredClone(status) }
  return { preview, start, previewAccessClearance, startAccessClearance, stop, snapshot, applyPacket }
}

module.exports = { createMining }
