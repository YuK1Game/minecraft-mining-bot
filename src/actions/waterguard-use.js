'use strict'

// Bucket and mechanism uses stay pending until both the requested received
// state and (for buckets) a fresh source-slot + whole-bag conversion agree.
// A queued click is never a completed watering/door operation.
const { isDeepStrictEqual } = require('node:util')
const { visibleWaterguardFace, propertiesMatch } = require('./waterguard-geometry')
const AIR = /^minecraft:(?:air|cave_air|void_air)$/
const WATERLOGGABLE = /^minecraft:(?:cobblestone_slab|stone_stairs|cobblestone_wall)$/
const TRAPDOOR = /^minecraft:(?:trapdoor|(?:oak|spruce|birch|jungle|acacia|dark_oak|mangrove|cherry|pale_oak|bamboo|crimson|warped)_trapdoor)$/
const TOOLS = /^minecraft:(?:[a-z_]+_(?:pickaxe|axe|shovel|hoe|sword)|shears|shield|compass|clock)$/
// Items that do nothing when used on a block and place nothing: a button is pressed with one of them in hand when the
// hotbar is full and no tool is held (live 2026-12-08 14:49-14:55 JST, the last stone pickaxe used up, the hotbar full of
// blocks and food: 「外扉を入る向きに通れません（ボタンを押せません）」 at the outer door, 24 times).
const INERT = /^minecraft:(?:stick|coal|charcoal|raw_(?:iron|gold|copper)|(?:iron|gold|copper)_ingot|iron_nugget|gold_nugget|diamond|emerald|flint|feather|string|leather|gunpowder|bone|rotten_flesh|blaze_rod|ender_pearl|lapis_lazuli|redstone|quartz|amethyst_shard|paper|book)$/
const validPoint = point => point && ['x', 'y', 'z'].every(axis => Number.isSafeInteger(point[axis]))
const bit = value => [0, false].includes(value) ? false : [1, true].includes(value) ? true : null
const sourceWater = block => block?.known !== false && /^minecraft:(?:flowing_)?water$/.test(block?.name ?? '') && block.properties?.liquid_depth === 0
const watered = block => block?.known === true && block.extra?.length === 1 && sourceWater(block.extra[0])
const counts = inventory => Object.fromEntries(['minecraft:bucket', 'minecraft:water_bucket'].map(name => [name, (inventory.inventory ?? []).filter(row => row.name === name).reduce((total, row) => total + row.count, 0)]))

function waterguardUsePlan (options, { state, raw, inventory, world, lineOfSight }) {
  const { action, position, slot, open } = options ?? {}
  if (!['waterlog', 'refill', 'toggle', 'pour'].includes(action) || !validPoint(position)) throw new Error('拠点の給水・操作対象を指定してください。')
  if (state.dimension !== 'overworld' || state.inventory?.known !== true || state.inventory.uncertain || inventory.inventoryKnown !== true) throw new Error('拠点操作には現在の次元と確定した持ち物が必要です。')
  const stack = inventory.inventory?.find(row => row.slot === slot)
  if (raw?.network_id !== 0 && (!stack || stack.count !== raw.count || stack.stackId !== raw.stack_id)) throw new Error('拠点操作の手持ち道具を確認できません。')
  const block = world.getBlock(position.x, position.y, position.z)
  if (block?.known !== true || !Number.isInteger(block.runtimeId) || !Array.isArray(block.extra)) throw new Error('拠点操作の対象ブロックと追加レイヤーを受信していません。')
  let alreadyDone = false, property = null, desired = null, face
  const beforeProperties = { ...block.properties }
  if (action === 'waterlog') {
    if (!WATERLOGGABLE.test(block.name)) throw new Error('設計の給水対象ブロックではありません。')
    alreadyDone = watered(block)
    if (!alreadyDone && block.extra?.length) throw new Error('給水対象に未対応の追加レイヤーがあります。')
    if (!alreadyDone && (stack?.name !== 'minecraft:water_bucket' || raw.count !== 1)) throw new Error('受信した水入りバケツ1個が必要です。')
    face = visibleWaterguardFace({ eye: state.position, target: position, block, getBlock: (x, y, z) => world.getBlock(x, y, z), throughWater: true })
  } else if (action === 'pour') {
    // A water bucket emptied into an empty cell from the top of the solid block under it (the base's own pool,
    // house/waterguard-water-pool.js). Done when that cell is received as source water and the bucket is empty.
    // Air, or water that is no source: the first corner's water has flowed over the pit's floor before the second
    // bucket comes (two cells, half a second), and the second corner was never "empty" again.
    const flowing = /^minecraft:(?:flowing_)?water$/.test(block.name ?? '') && !sourceWater(block)
    if (!AIR.test(block.name ?? '') && !flowing || block.extra?.length) throw new Error('水を入れる空いたマスを受信していません。')
    if (stack?.name !== 'minecraft:water_bucket' || raw.count !== 1) throw new Error('受信した水入りバケツ1個が必要です。')
    const below = world.getBlock(position.x, position.y - 1, position.z)
    if (below?.known !== true || !Number.isInteger(below.runtimeId) || below.boundingBox !== 'block' || below.extra?.length || /water|lava/.test(below.name ?? '')) throw new Error('水を入れるマスの下に固いブロックがありません。')
    const point = { x: position.x + 0.5, y: position.y, z: position.z + 0.5 }
    if (!state.position || state.position.y <= point.y) throw new Error('水を入れる面が見えていません。')
    lineOfSight(point, { ...position, y: position.y - 1 })
    // The click names the block clicked, the floor, as a placement does (interactions.js placementPlan). Sent with the
    // empty cell's own id the server answered nothing: the first pours on the Realm left the cell air and the bucket
    // full (live 2026-12-02 02:19 and 02:21 JST, 「t=minecraft:air exp=air held=1->1」).
    return { target: { ...position }, clicked: { ...position, y: position.y - 1 }, face: 1, clickPos: { x: 0.5, y: 1, z: 0.5 }, point, expectedBlock: block.name, blockRuntimeId: below.runtimeId, raw, slot,
      waterguardUse: action, alreadyDone: false, property: null, desired: null, beforeProperties: { ...block.properties }, inventoryBefore: counts(inventory), sourceName: stack.name }
  } else if (action === 'refill') {
    if (!sourceWater(block) || block.extra?.length) throw new Error('汲める水源を受信していません。')
    if (stack?.name !== 'minecraft:bucket' || raw.count < 1) throw new Error('受信した空のバケツが必要です。')
    const above = world.getBlock(position.x, position.y + 1, position.z)
    if (above?.known !== true || !AIR.test(above.name ?? '') || !Array.isArray(above.extra) || above.extra.length) throw new Error('水源の上面が空いていません。')
    const point = { x: position.x + 0.5, y: position.y + 0.875, z: position.z + 0.5 }
    if (!state.position || state.position.y <= point.y) throw new Error('水源の上面が見えていません。')
    lineOfSight(point, position)
    face = { face: 1, clickPos: { x: 0.5, y: 0.875, z: 0.5 }, point }
  } else {
    // Any button: a wooden one put back where the stone one was knocked off opens the iron door the same way
    // (door-button-fix.js; live 2026-12-07 23:53 JST 「ボタンを押せません」 five times on the new wooden_button).
    if (/^minecraft:[a-z_]*button$/.test(block.name ?? '')) { property = 'button_pressed_bit'; desired = true; if (open === false) throw new Error('ボタンの解除はサーバーの自然復帰を待ってください。') }
    else if (TRAPDOOR.test(block.name)) { property = 'open_bit'; desired = open; if (typeof desired !== 'boolean') throw new Error('ハッチの開閉状態を指定してください。') }
    else throw new Error('受信したボタンまたは木製ハッチが必要です。鉄扉はボタンで操作します。')
    if (block.extra?.length || bit(block.properties?.[property]) === null) throw new Error('対象の乾いた開閉状態を受信していません。')
    alreadyDone = bit(block.properties[property]) === desired
    if (!alreadyDone && raw.network_id !== 0 && !TOOLS.test(stack?.name ?? '') && !INERT.test(stack?.name ?? '')) throw new Error('ボタン・ハッチは空の手か通常の道具で操作してください。')
    face = visibleWaterguardFace({ eye: state.position, target: position, block, getBlock: (x, y, z) => world.getBlock(x, y, z) })
  }
  if (!face) throw new Error('給水・操作対象の実際の面へ視線が届きません。')
  lineOfSight(face.point, position, false, action === 'waterlog' ? { throughWater: true } : undefined)
  return { target: { ...position }, clicked: { ...position }, ...face, expectedBlock: block.name, blockRuntimeId: block.runtimeId, raw, slot,
    waterguardUse: action, alreadyDone, property, desired, beforeProperties, inventoryBefore: counts(inventory), sourceName: stack?.name ?? null }
}

function waterguardUseReceived (request, { world, inventory, raw }) {
  const plan = request.plan, block = world.getBlock(plan.target.x, plan.target.y, plan.target.z)
  if (block?.known !== true || !Array.isArray(block.extra) || inventory.inventoryKnown !== true) return false
  if (plan.waterguardUse === 'toggle') {
    const unchanged = { ...plan.beforeProperties }; delete unchanged[plan.property]
    return request.targetReceiptObserved === true && block.name === plan.expectedBlock && !block.extra?.length && propertiesMatch(unchanged, block.properties) && bit(block.properties?.[plan.property]) === plan.desired
  }
  const source = request.useSourceReceipt
  const filled = plan.waterguardUse === 'refill'
  // Infinite sources can remain unchanged when a bucket is filled, so their
  // existing received source + fresh inventory conversion is sufficient.
  if (!source || !isDeepStrictEqual(source.raw, raw) || !filled && request.targetReceiptObserved !== true) return false
  const after = counts(inventory), before = plan.inventoryBefore
  const used = filled ? 'minecraft:bucket' : 'minecraft:water_bucket', received = filled ? 'minecraft:water_bucket' : 'minecraft:bucket'
  if (after[used] !== before[used] - 1 || after[received] !== before[received] + 1) return false
  const stack = inventory.inventory?.find(row => row.slot === plan.slot)
  if (plan.raw.count === 1) {
    if (stack?.name !== received || stack.count !== 1 || stack.stackId !== raw.stack_id) return false
  } else if (stack?.name !== used || raw.network_id !== plan.raw.network_id || raw.count !== plan.raw.count - 1 || stack.count !== raw.count || stack.stackId !== raw.stack_id) return false
  if (filled) return !block.extra?.length && (AIR.test(block.name ?? '') || /^minecraft:(?:flowing_)?water$/.test(block.name ?? ''))
  if (plan.waterguardUse === 'pour') return sourceWater(block)
  return block.name === plan.expectedBlock && propertiesMatch(plan.beforeProperties, block.properties) && watered(block)
}

function observeWaterguardUse (request, name, packet, crafting) {
  if (!request?.wireSent || request.kind !== 'waterguard_use') return
  const at = request.plan.target, same = p => p && p.x === at.x && p.y === at.y && p.z === at.z
  if (['update_block', 'update_block_synced'].includes(name) && same(packet?.position) || name === 'update_subchunk_blocks' && [...(packet?.blocks ?? []), ...(packet?.extra ?? [])].some(row => same(row.position))) request.targetReceiptObserved = true
  const inventoryWindow = id => id === 0 || id === 'inventory'
  const raw = name === 'inventory_slot' && inventoryWindow(packet?.window_id) && packet.slot === request.plan.slot ? packet.item
    : name === 'inventory_content' && inventoryWindow(packet?.window_id) && packet.input?.length === 36 ? packet.input[request.plan.slot] : null
  if (raw && isDeepStrictEqual(raw, crafting.rawItem(request.plan.slot))) request.useSourceReceipt = { raw: structuredClone(raw), at: Date.now() }
}

module.exports = { TOOLS, INERT, waterguardUsePlan, waterguardUseReceived, observeWaterguardUse, watered }
