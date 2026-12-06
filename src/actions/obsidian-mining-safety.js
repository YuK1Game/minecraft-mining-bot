'use strict'

const { selectVisibleBlockFace } = require('../combat/aim')
const { low } = require('../modes/low-block')

const AIR = new Set(['air', 'cave_air', 'void_air'])
const LAVA = /^(?:flowing_)?lava$/
const WATER = /^(?:flowing_)?water$/
const FLUID = /^(?:flowing_)?(?:water|lava)$/
const PORTAL = /^(?:nether_)?portal$/
const FALLING_OR_BUBBLE = /(?:sand$|gravel$|concrete_powder$|anvil$|dragon_egg|scaffolding|pointed_dripstone|bubble_column)/
const FLOOR_HAZARD = /(?:water|lava|bubble_column|sand$|gravel$|concrete_powder$|anvil$|dragon_egg|scaffolding|pointed_dripstone|fire|magma|cactus|campfire|powder_snow|cobweb)/
const CARDINALS = [[1, 0], [-1, 0], [0, 1], [0, -1]]
const DIAGONALS = [[1, 1], [1, -1], [-1, 1], [-1, -1]]
const ADJACENT = [
  { x: 1, y: 0, z: 0 }, { x: -1, y: 0, z: 0 },
  { x: 0, y: 1, z: 0 }, { x: 0, y: -1, z: 0 },
  { x: 0, y: 0, z: 1 }, { x: 0, y: 0, z: -1 }
]

const bareName = block => String(block?.name ?? '').replace(/^minecraft:/, '')
const hasExtra = (block, re = null) => Array.isArray(block?.extra) && block.extra.some(layer => {
  const n = bareName(layer)
  return re ? re.test(n) : !AIR.has(n)
})
const isAir = block => block?.known === true && AIR.has(bareName(block)) && !hasExtra(block)
const isLava = block => block?.known === true && (LAVA.test(bareName(block)) || hasExtra(block, LAVA))
const isWater = block => block?.known === true && (WATER.test(bareName(block)) || hasExtra(block, WATER))
const isFluid = block => block?.known === true && (FLUID.test(bareName(block)) || hasExtra(block, FLUID))
const isPortal = block => block?.known === true && PORTAL.test(bareName(block))

function isDryFullFloor (block) {
  if (block?.known !== true || block.boundingBox !== 'block') return false
  if (low(block) || hasExtra(block)) return false
  const name = bareName(block)
  return !AIR.has(name) && !FLOOR_HAZARD.test(name)
}

// Keep the standing position strictly isolated from lava and unreceived cells:
// - floor, feet, head and directly under the floor must not be lava
// - 4 cardinal neighbours around floor (dy=-1), feet (dy=0) and head (dy=+1) must be received and non-lava
// - 4 diagonal neighbours around feet (dy=0) and head (dy=+1) must also be received and non-lava
function standClearOfLava (getBlock, stand) {
  if (isLava(getBlock(stand.x, stand.y - 2, stand.z))) return false
  for (const dy of [-1, 0, 1]) {
    const self = getBlock(stand.x, stand.y + dy, stand.z)
    if (self?.known !== true || isLava(self)) return false
    for (const [dx, dz] of CARDINALS) {
      const b = getBlock(stand.x + dx, stand.y + dy, stand.z + dz)
      if (b?.known !== true || isLava(b)) return false
    }
  }
  for (const dy of [0, 1]) {
    for (const [dx, dz] of DIAGONALS) {
      const b = getBlock(stand.x + dx, stand.y + dy, stand.z + dz)
      if (b?.known !== true || isLava(b)) return false
    }
  }
  return true
}

// Classify a received obsidian block by its 6-neighbour surroundings.
// Tier 0: completely dry (no adjacent fluid)
// Tier 1: solid below, only water beside/below (no lava)
// Tier 2: solid below, lava beside
// Tier 3: lava directly below (exposes lava and risks item burn on break)
function classifyObsidian (getBlock, target) {
  const block = getBlock(target.x, target.y, target.z)
  if (block?.known !== true || block.name !== 'minecraft:obsidian' || hasExtra(block)) {
    return { eligible: false, reason: 'NOT_OBSIDIAN' }
  }
  let hasSideLava = false, hasSideWater = false, hasBelowLava = false, hasBelowWater = false
  for (const d of ADJACENT) {
    const n = getBlock(target.x + d.x, target.y + d.y, target.z + d.z)
    if (n?.known !== true) return { eligible: false, reason: 'UNKNOWN_NEIGHBOUR' }
    if (isPortal(n)) return { eligible: false, reason: 'PORTAL_FRAME' }
    const name = bareName(n)
    if (d.y === 1) {
      if (isFluid(n) || FALLING_OR_BUBBLE.test(name) || hasExtra(n, FALLING_OR_BUBBLE)) {
        return { eligible: false, reason: 'HAZARD_ABOVE' }
      }
      continue
    }
    if (d.y === 0) {
      if (FALLING_OR_BUBBLE.test(name) || hasExtra(n, FALLING_OR_BUBBLE)) {
        return { eligible: false, reason: 'HAZARD_BESIDE' }
      }
      if (isLava(n)) hasSideLava = true
      else if (isWater(n)) hasSideWater = true
      continue
    }
    // d.y === -1
    if (isLava(n)) hasBelowLava = true
    else if (isWater(n)) hasBelowWater = true
  }
  const hasFluid = hasSideLava || hasSideWater || hasBelowLava || hasBelowWater
  const tier = !hasFluid ? 0 : (!hasBelowLava && !hasSideLava) ? 1 : !hasBelowLava ? 2 : 3
  return { eligible: true, tier, hasFluid, hasSideLava, hasSideWater, hasBelowLava, hasBelowWater }
}

// Check whether standing at `feet` (with exact `feetY`) is safe for mining `target`.
function standSafeForObsidian (getBlock, feet, feetY, target, info) {
  if (!feet || !info?.eligible) return false
  if (feet.x === target.x && feet.z === target.z) return false
  if (!standClearOfLava(getBlock, feet)) return false
  if (!info.hasFluid) return true
  // Any fluid beside or below the obsidian requires standing on a separate dry full block
  // strictly at or above the obsidian's top face (never on the same Y or a bottom slab at Y+0.5).
  if (!Number.isFinite(feetY) || feetY < target.y + 1 - 1e-4) return false
  if (!isDryFullFloor(getBlock(feet.x, feet.y - 1, feet.z))) return false
  if (!isAir(getBlock(feet.x, feet.y, feet.z)) || !isAir(getBlock(feet.x, feet.y + 1, feet.z))) return false
  // When lava borders the obsidian horizontally, lava can flow into `target` after it breaks.
  // Require at least Manhattan distance 2 horizontally (e.g. diagonal or 2 cells back) or 2 blocks above,
  // so lava entering `target` never becomes cardinally adjacent to the Bot's support block.
  if (info.hasSideLava) {
    const manhattan = Math.abs(feet.x - target.x) + Math.abs(feet.z - target.z)
    if (feet.y < target.y + 2 && manhattan < 2) return false
  }
  return true
}

function validateObsidianMine ({ target, state, world, block, isProtected, pickTier }) {
  if (state.dimension !== 'overworld') throw new Error('黒曜石の安全採掘は現世専用です。')
  if (block?.known !== true || block.name !== 'minecraft:obsidian') throw new Error('対象ブロックが黒曜石ではありません。')
  if (target.expectedRuntimeId != null && block.runtimeId !== target.expectedRuntimeId) throw new Error('黒曜石の対象ブロックが計画時から変わりました。')
  if (block.protected === true || block.protectionSource || isProtected(target, state, block)) throw new Error('保護された黒曜石は掘れません。')
  if (hasExtra(block)) throw new Error('対象に水などの追加レイヤーがあります。')
  if (pickTier(state) < 4) throw new Error('黒曜石を掘るにはダイヤ以上のツルハシが必要です。')
  const reserve = target.requiredTool?.reserve ?? 1
  if (state.heldItem?.durabilityKnown !== true || !Number.isFinite(state.heldItem?.durabilityRemaining)) throw new Error('TOOL_DURABILITY_UNKNOWN')
  if (state.heldItem.durabilityRemaining <= reserve) throw new Error('TOOL_DURABILITY_RESERVE')
  const getBlock = (x, y, z) => world.getBlock(x, y, z)
  const info = classifyObsidian(getBlock, target)
  if (!info.eligible) {
    if (info.reason === 'UNKNOWN_NEIGHBOUR') throw new Error('対象の周辺に未取得のブロックがあります。')
    if (info.reason === 'PORTAL_FRAME') throw new Error('起動中のポータル枠の黒曜石は掘れません。')
    throw new Error('対象の隣に液体・落下ブロックなどがあります。')
  }
  const feetY = state.position.y - 1.62
  const feet = { x: Math.floor(state.position.x), y: Math.floor(feetY + 0.001), z: Math.floor(state.position.z) }
  if (!standSafeForObsidian(getBlock, feet, feetY, target, info)) {
    throw new Error('溶岩や液体から安全な高い足場に立っていることを確認できません。')
  }
  return info
}

// Enumerate safe standing positions around `target` with proven line-of-sight and reach (<= 4.5).
function findObsidianStands (getBlock, target, info, fromFeet = null) {
  if (!info?.eligible) return []
  const world = { getBlock }
  const out = []
  const minDy = info.hasFluid ? 1 : 0
  for (let dy = minDy; dy <= 3; dy++) {
    for (let dx = -3; dx <= 3; dx++) {
      for (let dz = -3; dz <= 3; dz++) {
        if (dx === 0 && dz === 0) continue
        if (Math.hypot(dx, dy, dz) > 4.2) continue
        const stand = { x: target.x + dx, y: target.y + dy, z: target.z + dz }
        if (!isDryFullFloor(getBlock(stand.x, stand.y - 1, stand.z))) continue
        if (!isAir(getBlock(stand.x, stand.y, stand.z)) || !isAir(getBlock(stand.x, stand.y + 1, stand.z))) continue
        if (!standSafeForObsidian(getBlock, stand, stand.y, target, info)) continue
        const eye = { x: stand.x + 0.5, y: stand.y + 1.62, z: stand.z + 0.5 }
        const aim = selectVisibleBlockFace({ eye, target, world, maxReach: 4.5 })
        if (!aim) continue
        const fromDist = fromFeet ? Math.hypot(stand.x + 0.5 - fromFeet.x, stand.y - fromFeet.y, stand.z + 0.5 - fromFeet.z) : 0
        const targetDist = Math.hypot(dx, dy, dz)
        out.push({ ...stand, aim, fromDist, targetDist })
      }
    }
  }
  // Prefer closer stands to the target (for better drop pickup when below is safe) while keeping travel short.
  return out.sort((a, b) => (a.targetDist - b.targetDist) * 0.5 + (a.fromDist - b.fromDist))
}

module.exports = {
  isLava,
  isWater,
  isFluid,
  isPortal,
  isDryFullFloor,
  standClearOfLava,
  classifyObsidian,
  standSafeForObsidian,
  validateObsidianMine,
  findObsidianStands
}
