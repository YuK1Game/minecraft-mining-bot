'use strict'

// Semantic blueprint states to received Bedrock states. Names and properties
// are the pinned Bedrock 1.26.60 registry's names, never invented runtime IDs.
// The stair/trapdoor direction tables agree with the registry collision shapes.
const FACE = Object.freeze({ down: 0, up: 1, north: 2, south: 3, west: 4, east: 5 })
const STAIR = Object.freeze({ east: 0, west: 1, south: 2, north: 3 })
const TRAPDOOR = Object.freeze({ west: 0, east: 1, north: 2, south: 3 })
const BED = Object.freeze({ south: 0, west: 1, north: 2, east: 3 })
const OPPOSITE = Object.freeze({ north: 'south', south: 'north', east: 'west', west: 'east' })
const LEFT = Object.freeze({ north: 'west', west: 'south', south: 'east', east: 'north' })
const DOOR_DIRECTION = Object.freeze({ north: 'east', east: 'south', south: 'west', west: 'north' })
const NATIVE = Object.freeze({ cobblestone_stairs: 'stone_stairs', wooden_trapdoor: 'trapdoor' })
const WOOD_TRAPDOOR = /^(?:trapdoor|(?:oak|spruce|birch|jungle|acacia|dark_oak|mangrove|cherry|pale_oak|bamboo|crimson|warped)_trapdoor)$/
const WOOD_DOOR = /^(?:wooden_door|(?:oak|spruce|birch|jungle|acacia|dark_oak|mangrove|cherry|pale_oak|bamboo|crimson|warped)_door)$/
const short = name => String(name ?? '').replace(/^minecraft:/, '')
const nativeName = item => `minecraft:${NATIVE[short(item)] ?? short(item)}`
const value = value => value?.value ?? value
const bit = value => value === true || value === 1 ? 1 : value === false || value === 0 ? 0 : null

function propertiesFor (cell, { open, ignoreOpen = false, ignoreOccupancy = false } = {}) {
  const s = cell.state ?? cell.semantic_state ?? {}, props = {}
  if (cell.shape === 'slab') props['minecraft:vertical_half'] = s.half === 'upper' ? 'top' : 'bottom'
  if (cell.shape === 'stairs') Object.assign(props, { upside_down_bit: Number(s.half === 'upper'), weirdo_direction: STAIR[s.high_side ?? s.full_height_side], 'minecraft:corner': 'none' })
  if (s.front && cell.shape !== 'ladder') props['minecraft:cardinal_direction'] = s.front
  // Bedrock horizontal torch strings point toward their support, opposite to
  // the clicked face (MCPE-152036; PocketMine ValueMappings::torchFacing).
  if (cell.shape === 'wall_torch') props.torch_facing_direction = OPPOSITE[s.attachment_face]
  if (cell.shape === 'wall_button') Object.assign(props, { facing_direction: FACE[s.attachment_face], ...(!ignoreOpen ? { button_pressed_bit: 0 } : {}) })
  if (cell.shape === 'ladder') props.facing_direction = FACE[s.front ?? OPPOSITE[s.support_direction]]
  if (cell.shape === 'bed') Object.assign(props, { direction: BED[s.head_direction], head_piece_bit: Number(s.part === 'head'), ...(!ignoreOccupancy ? { occupied_bit: 0 } : {}) })
  if (cell.shape === 'trapdoor') Object.assign(props, { direction: TRAPDOOR[s.hinge_side], upside_down_bit: Number(s.half === 'upper'), ...(!ignoreOpen ? { open_bit: Number(open ?? s.open) } : {}) })
  if (cell.shape === 'door') {
    // Bedrock's door cardinal string is clockwise from its geometric facing.
    // PocketMine's CommonProperties::doorProperties/encodeDoor documents the
    // north -> "east" encoding; it is NOT the chest/furnace direction map.
    // https://github.com/pmmp/PocketMine-MP/blob/stable/src/data/bedrock/block/convert/BlockStateSerializerHelper.php
    // Hinge is relative to the geometric look, not that encoded string.
    const facing = OPPOSITE[s.closed_plane_side]
    // The starter's door is temporary and only ever closed, and a closed door stands in the same plane on either hinge.
    // The server chose the hinge from the neighbours (hinge 0 where 1 was planned), and the door stood uncounted:
    // 「starter-door-lower」 WATERGUARD_TARGET_OCCUPIED ×3 (live 2026-11-30 05:22-05:52 JST, (15337, 79, 11514)).
    // The same for the iron doors of the finished base: the outer door was placed at (15341, 79..80, 11519) facing as
    // planned, the server gave it hinge 0 where 1 was planned, the placement was 「未確定」, the door stood uncounted and
    // the plan asked for one more iron door with none left (live 2026-12-02 06:34 JST). A button opens it on either
    // hinge and the passage reads the door that stands (movement/iron-door-shape.js), so the hinge is not required.
    Object.assign(props, { 'minecraft:cardinal_direction': DOOR_DIRECTION[facing], upper_block_bit: Number(s.part === 'upper'), ...(!ignoreOpen ? { open_bit: Number(open ?? s.open) } : {}) })
  }
  return props
}

function itemMatches (item, name) {
  const expected = short(item), actual = short(name)
  if (expected === 'wooden_trapdoor') return WOOD_TRAPDOOR.test(actual)
  if (expected === 'wooden_door') return WOOD_DOOR.test(actual)
  if (expected === 'furnace') return /^(?:lit_)?furnace$/.test(actual)
  // A wooden button put back where the stone one was knocked off (door-button-fix.js) opens the iron door as well; the
  // base counts it as standing instead of asking for stone and materials again (live 2026-12-08 00:49 JST).
  if (expected === 'stone_button') return /^(?:stone|wooden|[a-z_]+)_button$/.test(actual)
  return short(nativeName(expected)) === actual
}

function waterState (block) {
  // World.getBlock resolves BOTH layers before it returns known:true. Requiring
  // the extra array also prevents an incomplete fixture/adapter from treating
  // an omitted fluid receipt as dry or as a source-water receipt.
  if (block?.known !== true || !Array.isArray(block.extra)) return 'unknown'
  if (!block.extra.length) return 'dry'
  if (block.extra.length !== 1) return 'other'
  const fluid = block.extra[0]
  if (fluid?.known === false) return 'unknown'
  if (!/^minecraft:(?:flowing_)?water$/.test(fluid?.name ?? '')) return 'other'
  return value(fluid.properties?.liquid_depth) === 0 ? 'source' : 'flowing'
}

function matchesCell (cell, block, { ignoreWater = false, ignoreOpen = false, ignoreOccupancy = false } = {}) {
  if (block?.known !== true || !itemMatches(cell.item, block.name)) return false
  const actual = block.properties ?? {}, expected = propertiesFor(cell, { ignoreOpen, ignoreOccupancy })
  for (const [key, wanted] of Object.entries(expected)) {
    if (wanted == null) return false
    const got = value(actual[key])
    if (/_bit$/.test(key) ? bit(got) !== wanted : got !== wanted) return false
  }
  const fluid = waterState(block), wet = (cell.state ?? cell.semantic_state)?.waterlogged === true
  if (fluid === 'unknown' || fluid === 'other') return false
  if (!wet) return fluid === 'dry'
  return ignoreWater || fluid === 'source'
}

module.exports = { nativeName, itemMatches, propertiesFor, matchesCell, waterState, FACE, STAIR, TRAPDOOR, BED, OPPOSITE }
