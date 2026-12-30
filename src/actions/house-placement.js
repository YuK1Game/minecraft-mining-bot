'use strict'

// Ordinary placement for the player's starter house (modes/house/): any face of
// a received block may be clicked, so the roof's slabs are placed against the
// side of the slab beside them (low on the face, a bottom slab) and the torches
// on the walls. The building blocks of the blueprint only.
// - The cell must be received air; a door also needs the air above it and a
//   bed the head cell it is given. The clicked block is received and not a
//   liquid; a slab or a glass block may be clicked.
// - The click point is on the face (on a side face at `clickY`, 0..1 up the
//   block, and at `clickAcross`, 0..1 along it: x on a north/south face, z on
//   an east/west one; the middle when not given); it is within 4.5 of the eye
//   with a received clear line of sight.
// - With `alignFacing` the Bot first turns to the point (chests, furnaces, the
//   door and the bed face from the turn); the plan can be checked again.
const WOODS = '(?:oak|spruce|birch|jungle|acacia|dark_oak|mangrove|cherry|pale_oak|bamboo|crimson|warped)'
const HOUSE = new RegExp(`^minecraft:(?:cobblestone|cobbled_deepslate|cobblestone_slab|cobbled_deepslate_slab|stone_stairs|cobblestone_wall|stone_button|wooden_button|iron_door|trapdoor|ladder|glass|torch|chest|furnace|crafting_table|bed|wooden_door|${WOODS}_(?:log|stem|planks|slab|door|trapdoor|button))$`)
const { ladderSupportOk } = require('../quarry/storage/storage-site-terrain')
const { propertiesMatch, possibleProperties, receivedFaceContains } = require('./waterguard-geometry')
const WOOD_DOOR = new RegExp(`^minecraft:(?:wooden|${WOODS})_door$`)
const AIR = new Set(['minecraft:air', 'minecraft:cave_air', 'minecraft:void_air'])
const LIQUID = /water|lava/
const FACE = [{ x: 0, y: -1, z: 0 }, { x: 0, y: 1, z: 0 }, { x: 0, y: 0, z: -1 }, { x: 0, y: 0, z: 1 }, { x: -1, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }]
const int = point => ({ x: Math.trunc(point?.x), y: Math.trunc(point?.y), z: Math.trunc(point?.z) })
const valid = point => point && ['x', 'y', 'z'].every(axis => Number.isSafeInteger(point[axis]))
const sourceWater = layer => layer?.known !== false && /^minecraft:(?:flowing_)?water$/.test(layer?.name ?? '') && layer.properties?.liquid_depth === 0
const waterloggedSupport = block => block?.known === true && /^minecraft:(?:cobblestone_slab|stone_stairs|cobblestone_wall)$/.test(block.name ?? '') && block.extra?.length === 1 && sourceWater(block.extra[0])

function houseStateMatches (plan, world) {
  if (!plan.strictHouse) return true
  const cells = [{ position: plan.target, expectedBlock: plan.expectedBlock, properties: plan.expectedProperties }, ...plan.extraCells]
  return cells.every(cell => {
    const block = world.getBlock(cell.position.x, cell.position.y, cell.position.z)
    return block?.known === true && Array.isArray(block.extra) && !block.extra.length && (block.name === cell.expectedBlock || cell.expectedBlock === 'minecraft:furnace' && block.name === 'minecraft:lit_furnace') && propertiesMatch(cell.properties, block.properties ?? {})
  })
}

function houseClickGeometry (click, face, clickY, clickAcross = null, clickX = null, clickZ = null, clickHeight = null) {
  const normal = Number.isInteger(face) && FACE[face]
  if (!normal) return null
  const side = normal.y === 0
  const height = side && Number.isFinite(clickY) ? Math.min(0.95, Math.max(0.05, clickY)) : !side && Number.isFinite(clickHeight) ? Math.min(1, Math.max(0, clickHeight)) : 0.5 + normal.y * 0.5
  const along = side && Number.isFinite(clickAcross) ? Math.min(0.95, Math.max(0.05, clickAcross)) : 0.5
  const clickPos = { x: normal.x ? 0.5 + normal.x * 0.5 : along, y: height, z: normal.z ? 0.5 + normal.z * 0.5 : along }
  if (!side) {
    if (Number.isFinite(clickX)) clickPos.x = Math.min(0.95, Math.max(0.05, clickX))
    if (Number.isFinite(clickZ)) clickPos.z = Math.min(0.95, Math.max(0.05, clickZ))
  }
  const point = { x: click.x + clickPos.x, y: click.y + clickPos.y, z: click.z + clickPos.z }
  return { side, clickPos, point }
}

function createHousePlan ({ session, slotItem, crafting, world, overlapsPlayer, players, sightError }) {
  const air = block => block?.known === true && AIR.has(block.name) && !block.extra?.length
  function housePlan (options) {
    const { position, slot, clicked, face, clickY = null, clickAcross = null, clickX = null, clickZ = null, clickHeight = null, head = null, alignFacing = false, holdSneak = false, expectedProperties = null, allowWaterloggedSupport = false, intoFlow = false, intoWater = false } = options ?? {}
    let extraCells = options?.extraCells ?? []
    if (!valid(position) || !valid(clicked) || !Number.isInteger(face) || face < 0 || face > 5) throw new Error('設置先・クリックするブロック・面を整数で指定してください。')
    const target = int(position), click = int(clicked), normal = FACE[face]
    if (click.x + normal.x !== target.x || click.y + normal.y !== target.y || click.z + normal.z !== target.z) throw new Error('クリック面が設置先に向いていません。')
    const state = session()
    const raw = slotItem(slot)
    const observed = crafting.snapshot()
    if (observed.inventoryKnown === false || state.inventory?.known === false) throw new Error('設置前にサーバーの持ち物全体を確認してください。')
    const description = observed.inventory.find(item => item.slot === slot)
    const receivedItem = description?.name
    const expectedBlock = /^minecraft:[a-z_]+_bed$/.test(receivedItem ?? '') ? 'minecraft:bed' : receivedItem
    const dryFill = expectedBlock === 'minecraft:dirt' && expectedProperties !== null && !intoWater && !intoFlow && !extraCells.length
    if ((!dryFill && !HOUSE.test(expectedBlock ?? '')) || raw.count < 1 || description.count !== raw.count || description.stackId != null && description.stackId !== raw.stack_id) throw new Error('指定スロットに拠点の家の建材がありません。')
    // A blueprint door of "any" wood names its upper half minecraft:wooden_door (oak); the held door's wood is the one
    // both halves take (spruce_door held: 「複数マスの組立状態が不正です。」 at the starter's door, live 2026-12-30 19:47 JST).
    if (WOOD_DOOR.test(expectedBlock ?? '') && Array.isArray(extraCells)) extraCells = extraCells.map(cell => WOOD_DOOR.test(cell?.expectedBlock ?? '') ? { ...cell, expectedBlock } : cell)
    const strictHouse = expectedProperties !== null || allowWaterloggedSupport === true || extraCells?.length > 0
    if (expectedProperties !== null && !possibleProperties(expectedBlock, expectedProperties)) throw new Error('建材のBedrock状態が設計と対応していません。')
    if (!Array.isArray(extraCells) || extraCells.length > 1 || extraCells.some(cell => !valid(cell.position) || cell.expectedBlock !== expectedBlock || !possibleProperties(cell.expectedBlock, cell.properties ?? {}))) throw new Error('複数マスの組立状態が不正です。')
    if (extraCells.length && !(/_door$/.test(expectedBlock) && extraCells[0].position.x === target.x && extraCells[0].position.y === target.y + 1 && extraCells[0].position.z === target.z || expectedBlock === 'minecraft:bed' && extraCells[0].position.y === target.y && Math.abs(extraCells[0].position.x - target.x) + Math.abs(extraCells[0].position.z - target.z) === 1)) throw new Error('扉・ベッドの相方が設置先と隣接していません。')
    if (strictHouse && (observed.inventoryKnown !== true || state.inventory?.known !== true || state.inventory.uncertain || description.stackId !== raw.stack_id)) throw new Error('拠点建材には受信済みの持ち物・個数・スタックIDが必要です。')
    // `intoFlow` (the plot's fill, waterguard-site.js): running water, no source, is replaced by the block as air is.
    // `intoWater` (resealing a flooded dry full blueprint block): plain water (source or flowing) is replaced as air is.
    const into = world.getBlock(target.x, target.y, target.z)
    const plainWater = into?.known === true && /^minecraft:(?:flowing_)?water$/.test(into.name ?? '') && !into.extra?.length
    const running = intoFlow === true && plainWater && Number(into.properties?.liquid_depth) !== 0
    const flooded = intoWater === true && plainWater
    if (!air(into) && !running && !flooded) throw new Error('設置先は取得済みの空気ブロックである必要があります。')
    if (/_door$/.test(expectedBlock) && !air(world.getBlock(target.x, target.y + 1, target.z))) throw new Error('ドアの上のマスが空いていません。')
    if (expectedBlock === 'minecraft:bed' && (!valid(head) || !air(world.getBlock(head.x, head.y, head.z)))) throw new Error('ベッドの枕側のマスが空いていません。')
    if (expectedBlock === 'minecraft:bed' && extraCells.length && ['x', 'y', 'z'].some(axis => extraCells[0].position[axis] !== head[axis])) throw new Error('ベッドの枕側と受信照合の相方が一致していません。')
    if (expectedBlock !== 'minecraft:ladder' && overlapsPlayer(target, state.position) || /_door$/.test(expectedBlock) && overlapsPlayer({ ...target, y: target.y + 1 }, state.position)) throw new Error('自分に重なる場所には設置できません。')
    for (const player of players.values()) if (overlapsPlayer(target, player.position, true)) throw new Error('他のプレイヤーに重なる可能性があります。')
    const support = world.getBlock(click.x, click.y, click.z)
    if (strictHouse && (!Array.isArray(support?.extra) || [target, ...extraCells.map(cell => cell.position)].some(at => !Array.isArray(world.getBlock(at.x, at.y, at.z)?.extra)))) throw new Error('拠点セルと支持物の追加レイヤーを受信していません。')
    if (support?.known !== true || AIR.has(support.name) || LIQUID.test(support.name) || support.boundingBox === 'empty' || support.extra?.length && !(allowWaterloggedSupport && waterloggedSupport(support))) throw new Error('クリックするブロックは取得済みの通常ブロックである必要があります。')
    const { side, clickPos, point } = houseClickGeometry(click, face, clickY, clickAcross, clickX, clickZ, clickHeight)
    if (strictHouse && !receivedFaceContains(support, face, clickPos)) throw new Error('クリック位置が受信した支持ブロックの実際の面にありません。')
    const ladder = expectedBlock === 'minecraft:ladder', slab = expectedBlock === 'minecraft:cobblestone_slab' || expectedBlock === 'minecraft:cobbled_deepslate_slab'
    const slabHalf = slab ? expectedProperties?.['minecraft:vertical_half'] ?? 'bottom' : null
    const bottomSlab = slab && slabHalf === 'bottom'
    if (ladder || slab) {
      if (observed.inventoryKnown !== true || state.inventory?.known !== true || state.inventory.uncertain || description.stackId !== raw.stack_id) throw new Error('坑道の建材は受信済みの持ち物・個数・スタックIDが必要です。')
      if (ladder && (!side || !ladderSupportOk(support, click, p => world.getBlock(p.x, p.y, p.z)))) throw new Error('はしごには受信済みの固い横の支持壁が必要です。')
      if (bottomSlab && (face === 0 || side && clickPos.y >= 0.5)) throw new Error('丸石ハーフブロックは下付きになる面を指定してください。')
      if (slabHalf === 'top' && (face === 1 || side && clickPos.y <= 0.5)) throw new Error('上付き丸石ハーフブロックは上半分または下面をクリックしてください。')
    }
    if (expectedBlock === 'minecraft:stone_stairs') {
      const upside = expectedProperties?.upside_down_bit
      if (upside != null && Boolean(upside) !== (face === 0 || side && clickPos.y > 0.5)) throw new Error('階段の上下とクリック面が一致していません。')
    }
    if (/_button$/.test(expectedBlock ?? '') && expectedProperties?.facing_direction != null && expectedProperties.facing_direction !== face) throw new Error('ボタンの支持面と向きが一致していません。')
    const eye = state.position
    if (Math.hypot(point.x - eye.x, point.y - eye.y, point.z - eye.z) > 4.5) throw new Error('操作対象が手の届く範囲外です。')
    const error = sightError(eye, point, click, intoWater === true ? { throughWater: true } : intoFlow === true ? { throughRunningWater: true } : undefined)
    if (error) throw new Error(error)
    return { target, clicked: click, face, clickPos, point, blockRuntimeId: support.runtimeId, expectedBlock, slot, raw, alignFacing: alignFacing === true, holdSneak: holdSneak === true, wall: expectedBlock === 'minecraft:torch' && side, strictHouse, expectedProperties: expectedProperties ?? {}, extraCells: extraCells.map(cell => ({ position: { ...cell.position }, expectedBlock: cell.expectedBlock, properties: { ...cell.properties } })), ...(ladder ? { ladderFacing: face } : {}), ...(bottomSlab ? { bottomSlab: true } : {}), replan: () => housePlan(options) }
  }
  return housePlan
}

module.exports = { createHousePlan, houseClickGeometry, houseStateMatches, waterloggedSupport, HOUSE }
