'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createInteractions } = require('../src/actions/interactions')
const { createHousePorts } = require('../src/modes/house/house-ports')
const { executeWaterguardStep, waterSources } = require('../src/modes/house/waterguard-place')
const { placementClicks, canPlaceFrom, standable, placementPlan } = require('../src/modes/house/waterguard-placement-plan')
const { createWaterguardApproach } = require('../src/modes/house/waterguard-approach')
const { createPhysics } = require('../src/movement/physics')
const { ladderPlan } = require('../src/movement/ladder-geometry')
const model = require('../src/modes/house/waterguard-blueprint')
const { received, key } = require('./helpers/waterguard-world')
const block = (name, properties = {}, extra = []) => ({ ...received(name, properties, extra), runtimeId: 190000 })
const origin = { x: 0, y: 64, z: 0, rotation: 0, blueprint: model.ID }

// Keep the real executor -> house ports -> interaction transaction/receipt
// path. Only the network peer and movement boundary are simulated here.
function fixture () {
  const cells = new Map(), air = block('air'), ground = block('stone')
  const getBlock = (x, y, z) => cells.get(`${x},${y},${z}`) ?? (y < 64 ? ground : air)
  const set = (at, b) => cells.set(key(at), b)
  const names = new Map(), ids = new Map(), extra = { has_nbt: 'false', can_place_on: [], can_destroy: [] }
  const raw = Array.from({ length: 36 }, () => ({ network_id: 0, count: 0, metadata: 0, has_stack_id: false, block_runtime_id: 0, extra }))
  const give = (slot, name, count = 1) => {
    if (!count || !name) { raw[slot] = { network_id: 0, count: 0, metadata: 0, has_stack_id: false, block_runtime_id: 0, extra }; return }
    if (!ids.has(name)) { const id = ids.size + 800; ids.set(name, id); names.set(id, name) }
    raw[slot] = { network_id: ids.get(name), count, metadata: 0, has_stack_id: true, stack_id: 400 + slot, block_runtime_id: 190001, extra }
  }
  const inventory = () => ({ known: true, uncertain: false, items: raw.flatMap((r, slot) => r.count ? [{ slot, name: names.get(r.network_id), count: r.count, stackId: r.stack_id }] : []) })
  const state = { phase: 'spawned', gameMode: 'survival', health: 20, runtimeEntityId: '42', dimension: 'overworld', inventory: { known: true }, selectedSlot: 0,
    connectionId: 'one', startedAt: 'one', lifecycle: { deathId: 0 }, position: { x: 8.5, y: 65.62, z: 8.5 } }
  const feet = () => ({ ...state.position, y: state.position.y - 1.62 })
  const walk = [], wires = [], intents = [], uncertainties = []
  let current = null, running = false, sent = 0, rotation = { yaw: 0, pitch: 0 }, response = 'normal', cancelled = false
  const crafting = { rawItem: slot => structuredClone(raw[slot]), applyPacket () {}, snapshot: () => ({ authority: true, inventoryKnown: true, inventory: inventory().items }) }
  let actions
  const receive = (at, b, layer = 0) => { set(at, b); actions.applyPacket('update_block', { position: at, layer }) }
  const receiveInventory = slot => actions.applyPacket('inventory_slot', { window_id: 'inventory', slot, item: structuredClone(raw[slot]) })
  function peer (request) {
    const { action, options } = request, { position, slot } = options
    if (response === 'cancel') { actions.cancel('fixture interrupted after send'); return }
    if (response === 'uncertain') { actions.cancel('fixture no receipt'); return }
    if (action === 'place') {
      const name = names.get(raw[slot].network_id), before = raw[slot].count
      if (response !== 'no-consumption') { give(slot, name, before - 1); receiveInventory(slot) }
      receive(position, block(name.replace(/:[a-z_]+_bed$/, ':bed'), options.expectedProperties))
      for (const cell of options.extraCells ?? []) receive(cell.position, block(cell.expectedBlock, cell.properties))
      if (response === 'no-consumption') actions.cancel('fixture omitted source consumption')
    } else if (action === 'refill') {
      give(slot, 'minecraft:water_bucket'); receiveInventory(slot)
    } else if (action === 'waterlog') {
      give(slot, 'minecraft:bucket'); receiveInventory(slot)
      receive(position, { ...getBlock(position.x, position.y, position.z), extra: [block('water', { liquid_depth: 0 })] }, 1)
    } else {
      const b = getBlock(position.x, position.y, position.z), name = b.name === 'minecraft:stone_button' ? 'button_pressed_bit' : 'open_bit'
      receive(position, { ...b, properties: { ...b.properties, [name]: Number(options.open ?? true) } })
    }
  }
  const input = { stats: () => ({ running, target: null, owner: 'fixture', sent, rotation }),
    lookAt: () => (rotation = { yaw: rotation.yaw + 1, pitch: 0 }), start: () => { running = true; sent += 2 }, stop: () => { running = false }, setStationarySneak () {},
    sendTransaction: (transaction, callbacks) => { const request = structuredClone(current); wires.push({ transaction, request }); callbacks.onSent(); queueMicrotask(() => peer(request)) } }
  actions = createInteractions({ client: { queue () {} }, getState: () => state, world: { getBlock }, crafting, getInput: () => input, timeoutMs: 500, onUncertain: value => uncertainties.push(value) })
  const interactions = { ...actions,
    placeHouseBlock: options => { current = { action: 'place', options }; return actions.placeHouseBlock(options) },
    useWaterguardBlock: options => { current = { action: options.action, options }; return actions.useWaterguardBlock(options) } }
  const operations = { interactions, crafting, inventory: { equip: async () => assert.fail('fixture materials already in hotbar') } }
  const house = createHousePorts({ operations, getBlock, getInventory: inventory, disposed: () => cancelled })
  const ctx = { getBlock, getFeet: feet, getInventory: inventory, house, shared: {}, runtime: {}, cancelled: () => cancelled,
    hands: { walk: async at => { walk.push(at); state.position = { ...at, y: at.y + 1.62 }; return true }, why: () => null } }
  return { ctx, state, cells, getBlock, set, give, inventory, walk, wires, intents, uncertainties, actions,
    respond: value => { response = value }, cancel: () => { cancelled = true }, receive,
    options: { origin, beforeAction: async info => { intents.push(info); return true } } }
}

test('a dry ground repair uses one received dirt through the house interaction, leaving stone for the structure', async () => {
  const f = fixture(), position = { x: 2, y: 63, z: 3 }
  const step = require('../src/modes/house/waterguard-runtime').prepStep({ id: 'ground:' + key(position), position, component: 'site.ground' }, origin, true)
  f.set(position, block('air'))
  f.give(0, 'minecraft:dirt', 33)
  const out = await executeWaterguardStep(f.ctx, step, f.options)
  assert.equal(out.status, 'completed', JSON.stringify(out))
  assert.equal(f.getBlock(2, 63, 3).name, 'minecraft:dirt')
  assert.equal(f.inventory().items[0].count, 32)
  assert.equal(f.wires.length, 1)
})

const slabStep = (kind = 'place') => ({ id: 'fixture-slab', kind, item: kind === 'place' ? 'cobblestone_slab' : 'water_bucket', nativeItem: kind === 'place' ? 'minecraft:cobblestone_slab' : 'minecraft:water_bucket', origin,
  position: { x: 0, y: 64, z: 0 }, dependencies: [], expectedCells: [{ id: 'fixture-slab', position: { x: 0, y: 64, z: 0 }, item: 'cobblestone_slab', nativeItem: 'minecraft:cobblestone_slab', shape: 'slab', state: { half: 'upper', waterlogged: true } }] })

test('foundation fills a narrow shaft from its rim, clearing upper vegetation before a lower target', async () => {
  for (const [depth, plant] of [[2, 'tall_grass'], [2, 'birch_log'], [2, 'birch_leaves'], [3, 'leaf_litter'], [3, 'air']]) {
    const f = fixture(), position = { x: 2, y: 64 - depth, z: 3 }
    const step = { id: 'ground:' + key(position), kind: 'place', component: 'site.ground', item: 'cobblestone', nativeItem: 'minecraft:cobblestone',
      origin, position, intoFlow: true, dependencies: [], expectedCells: [{ position, shape: 'full_block', state: {}, nativeItem: 'minecraft:cobblestone', item: 'cobblestone' }] }
    f.give(0, step.nativeItem, 4)
    for (let y = position.y; y < 64; y++) f.set({ ...position, y }, block(depth === 2 || y === position.y ? plant : 'air'))
    const mined = []
    f.ctx.house.mine = async p => {
      if (plant !== 'birch_log') assert.equal(p.expectedName, 'minecraft:' + plant)
      mined.push(p.y)
      f.set(p, block('air'))
      return true
    }
    const result = await executeWaterguardStep(f.ctx, step, f.options)
    assert.equal(result.status, 'completed', JSON.stringify(result))
    assert.deepEqual(mined, depth === 2 ? [63, 62] : plant === 'air' ? [] : [61])
    assert.equal(f.wires.length, 1)
    assert.equal(f.inventory().items[0].count, 3)
    assert.equal(f.getBlock(2, position.y, 3).name, step.nativeItem)
  }
})

test('executor walks, writes the actual intent, then places an upper slab through real interaction receipts', async () => {
  const f = fixture(), step = slabStep()
  f.give(0, 'minecraft:cobblestone_slab', 8); f.set({ x: -1, y: 64, z: 0 }, block('cobblestone'))
  const result = await executeWaterguardStep(f.ctx, step, f.options)
  assert.equal(result.status, 'completed', JSON.stringify(result))
  assert.equal(result.serverConfirmed, true); assert.ok(f.walk.length)
  assert.equal(f.intents.length, 1); assert.equal(f.wires.length, 1)
  assert.deepEqual(f.intents[0], { action: 'place', stepId: step.id, position: step.position, item: 'minecraft:cobblestone_slab' })
  assert.equal(f.wires[0].request.options.clickY, 0.75)
  assert.equal(f.wires[0].request.options.face, 5)
  assert.equal(f.inventory().items[0].count, 7)
  const again = await executeWaterguardStep(f.ctx, step, f.options)
  assert.equal(again.alreadyDone, true); assert.equal(f.wires.length, 1)
})

test('a queued placement with a correct block but no consumption stays ambiguous and is never resent', async () => {
  const f = fixture(), step = slabStep()
  f.give(0, 'minecraft:cobblestone_slab', 8); f.set({ x: -1, y: 64, z: 0 }, block('cobblestone')); f.respond('no-consumption')
  const result = await executeWaterguardStep(f.ctx, step, f.options)
  assert.equal(result.status, 'blocked'); assert.equal(result.ambiguous, true); assert.equal(result.retrySafe, false)
  assert.equal(f.wires.length, 1); assert.equal(f.intents.length, 1)
  assert.equal(f.inventory().items[0].count, 8)
})

test('durable-intent failure, unknown cells and a false walk never produce a transaction', async () => {
  const f = fixture(), step = slabStep()
  f.give(0, 'minecraft:cobblestone_slab', 8); f.set({ x: -1, y: 64, z: 0 }, block('cobblestone'))
  const first = await executeWaterguardStep(f.ctx, step, { ...f.options, beforeAction: async () => false })
  assert.equal(first.code, 'WATERGUARD_INTENT_UNCONFIRMED'); assert.equal(f.wires.length, 0)
  f.set(step.position, { known: false })
  assert.equal((await executeWaterguardStep(f.ctx, step, f.options)).status, 'blocked'); assert.equal(f.wires.length, 0)
  f.set(step.position, block('air')); f.state.position = { x: 8.5, y: 65.62, z: 8.5 }
  f.ctx.hands.walk = async () => true // A claimed walk with no actual position change is not arrival.
  assert.equal((await executeWaterguardStep(f.ctx, step, f.options)).code, 'WATERGUARD_PLACEMENT_UNREACHED'); assert.equal(f.wires.length, 0)
})

test('an empty bucket is filled from a primary source and reused for waterlogging with two distinct intents', async () => {
  const f = fixture(), step = slabStep('waterlog'), water = { x: 3, y: 63, z: 0 }
  f.give(0, 'minecraft:bucket'); f.set(step.position, block('cobblestone_slab', { 'minecraft:vertical_half': 'top' })); f.set(water, block('water', { liquid_depth: 0 }))
  const result = await executeWaterguardStep(f.ctx, step, { ...f.options, waterSources: [water] })
  assert.equal(result.status, 'completed', JSON.stringify(result))
  assert.deepEqual(f.intents.map(i => i.action), ['refill', 'waterlog'])
  assert.deepEqual(f.wires.map(w => w.request.action), ['refill', 'waterlog'])
  assert.equal(f.inventory().items[0].name, 'minecraft:bucket')
  assert.equal(f.getBlock(water.x, water.y, water.z).name, 'minecraft:water', 'an infinite source is allowed to remain unchanged')
  assert.equal(model.standing(step, f.getBlock), true)
})

test('standalone upgrade refill requires the real interaction conversion and cannot reuse an already-filled bucket as its receipt', async () => {
  const f = fixture(), water = { x: 3, y: 63, z: 0 }
  f.ctx.runtime.raw = () => f.state
  f.give(0, 'minecraft:bucket'); f.set(water, block('water', { liquid_depth: 0 }))
  const step = { id: 'upgrade:refill', kind: 'refill', item: 'bucket', nativeItem: 'minecraft:bucket', position: water, cells: [water], expectedCells: [], dependencies: [], origin }
  const out = await executeWaterguardStep(f.ctx, step, f.options)
  assert.equal(out.status, 'completed', JSON.stringify(out))
  assert.equal(out.action, 'refill')
  assert.equal(out.serverConfirmed, true)
  assert.equal(typeof out.scope, 'string')
  assert.deepEqual(f.intents.map(row => row.action), ['refill'])
  assert.equal(f.wires.length, 1)
  assert.equal(f.inventory().items[0].name, 'minecraft:water_bucket')
  assert.equal((await executeWaterguardStep(f.ctx, step, f.options)).code, 'WATERGUARD_BUCKET_MISSING')
  assert.equal(f.wires.length, 1)
})

test('waterlogged structure cells are never offered as bucket refill sources', () => {
  const f = fixture(), step = slabStep('waterlog')
  f.set(step.position, block('cobblestone_slab', { 'minecraft:vertical_half': 'top' }, [block('water', { liquid_depth: 0 })]))
  assert.deepEqual(waterSources(f.getBlock, f.ctx.getFeet(), origin), [])
})

test('a sent refill failure returns its ambiguity before a second source or a waterlogging click is tried', async () => {
  const f = fixture(), step = slabStep('waterlog')
  f.give(0, 'minecraft:bucket'); f.set(step.position, block('cobblestone_slab', { 'minecraft:vertical_half': 'top' }))
  for (const x of [3, 6]) f.set({ x, y: 63, z: 0 }, block('water', { liquid_depth: 0 }))
  f.respond('uncertain')
  const result = await executeWaterguardStep(f.ctx, step, f.options)
  assert.equal(result.ambiguous, true); assert.equal(result.action, 'refill'); assert.equal(f.wires.length, 1)
  assert.equal(f.intents.length, 1); assert.equal(f.uncertainties.length, 1)
})

test('construction uses actual dry collar landings before the roof hatch or deck exists', async () => {
  const f = fixture(), prepared = model.plan(origin)
  for (const cell of prepared.cells) if (cell.local.y <= 4 || cell.shape === 'ladder' || cell.local.x === 15 && cell.local.y === 5 && cell.local.z === 9) {
    const water = cell.state.waterlogged ? [block('water', { liquid_depth: 0 })] : []
    f.set(cell.position, block(cell.nativeItem, model.propertiesFor(cell, { open: false }), water))
  }
  const physics = createPhysics({ world: { getBlock: f.getBlock } }), bottom = { x: 13.5, y: 65, z: 9.5 }
  const collars = [{ x: 14.5, y: 69, z: 8.5 }, { x: 13.5, y: 69, z: 9.5 }, { x: 14.5, y: 69, z: 10.5 }]
  const order = [[15, 6, 9], [14, 6, 9], [15, 5, 8], [14, 5, 8], [13, 5, 8], [13, 5, 9]]
  for (const local of order) {
    const step = prepared.placements.find(s => [s.local.x, s.local.y, s.local.z].join(',') === local.join(','))
    const choices = placementClicks(step, f.getBlock).flatMap(click => collars.filter(feet => standable(f.getBlock, feet) && canPlaceFrom(step, click, feet, f.getBlock)).map(feet => ({ click, feet })))
    assert.ok(choices.length, `no received construction stand for ${step.id}`)
    const hatch = prepared.placements.find(s => s.id === 'roof-hatch'), at = hatch.position
    if (model.standing(hatch, f.getBlock)) f.set(at, block('trapdoor', { ...model.propertiesFor(hatch.expectedCells[0]), open_bit: 1 }))
    const selected = choices[0], plan = ladderPlan({ column: { x: 14, z: 9 }, from: bottom, to: selected.feet }, f.getBlock, physics)
    assert.equal(plan.maxY, 69); assert.equal(plan.midLadderStop, false)
    for (const cell of step.expectedCells) f.set(cell.position, block(cell.nativeItem, model.propertiesFor(cell, { open: false })))
    if (model.standing(hatch, f.getBlock)) f.set(at, block('trapdoor', { ...model.propertiesFor(hatch.expectedCells[0]), open_bit: 1 }))
    assert.doesNotThrow(() => ladderPlan({ column: { x: 14, z: 9 }, from: selected.feet, to: bottom }, f.getBlock, physics))
  }
})

test('construction ladder admission requires a confirmed move and returns from its temporary floor', async () => {
  const f = fixture(), prepared = model.plan(origin)
  for (const c of prepared.cells) if (c.local.y <= 4 || c.shape === 'ladder' || c.local.x === 15 && c.local.y === 5 && c.local.z === 9) f.set(c.position, block(c.nativeItem, model.propertiesFor(c, { open: false })))
  f.state.position = { x: 13.5, y: 66.62, z: 9.5 }
  const target = { x: 14.5, y: 69, z: 8.5 }, seen = []
  f.ctx.runtime.mineLadderMove = async request => { seen.push(request); f.state.position = { ...request.to, y: request.to.y + 1.62 }; return { status: 'completed', serverConfirmed: false } }
  const approach = createWaterguardApproach(f.ctx, origin)
  assert.equal(await approach.go(target), false, 'prediction alone is refused')
  f.ctx.runtime.mineLadderMove = async request => { seen.push(request); f.state.position = { ...request.to, y: request.to.y + 1.62 }; return { status: 'completed', serverConfirmed: true } }
  assert.equal(await approach.leaveCollar(), true)
  assert.equal(f.ctx.getFeet().y, 65)
  assert.ok(seen.every(request => request.midLadderStop !== true))
})

test('the first roof support, hatch and four deck cells execute through real placements and return safely after each step', async () => {
  const f = fixture(), prepared = model.plan(origin)
  for (const c of prepared.cells) if (c.local.y <= 4 || c.shape === 'ladder' || c.local.x === 15 && c.local.y === 5 && c.local.z === 9) {
    const water = c.state.waterlogged ? [block('water', { liquid_depth: 0 })] : []
    f.set(c.position, block(c.nativeItem, model.propertiesFor(c, { open: false }), water))
  }
  f.give(0, 'minecraft:cobblestone', 8); f.give(1, 'minecraft:trapdoor', 8); f.give(2, 'minecraft:cobblestone_slab', 8)
  f.state.position = { x: 13.5, y: 66.62, z: 9.5 }
  const physics = createPhysics({ world: { getBlock: f.getBlock } }), ladders = []
  f.ctx.runtime.mineLadderMove = async request => {
    const plan = ladderPlan(request, f.getBlock, physics)
    ladders.push(plan)
    f.state.position = { ...request.to, y: request.to.y + 1.62 }
    return { status: 'completed', serverConfirmed: true }
  }
  const steps = prepared.steps.filter(s => s.priority >= 48 && s.priority < 49 && s.kind === 'place')
  assert.equal(steps.length, 6)
  for (const step of steps) {
    const result = await executeWaterguardStep(f.ctx, step, { ...f.options, prepared })
    assert.equal(result.status, 'completed', `${step.id}: ${JSON.stringify(result)}`)
    assert.equal(result.serverConfirmed, true)
    assert.deepEqual(f.ctx.getFeet(), { x: 13.5, y: 65, z: 9.5 }, 'a construction budget may end after this step')
  }
  assert.equal(f.intents.filter(intent => intent.action === 'place').length, 6)
  // Every step ends with the way down the ladder; once the rooftop exit stands (bebee54) the way up in this fixture's
  // permissive walk no longer needs its own ladder trip.
  assert.ok(ladders.length >= 6)
  assert.ok(f.wires.some(wire => wire.request.action === 'toggle' && wire.request.options.open === true))
  assert.equal(f.getBlock(14, 70, 9).properties.open_bit, 0)
})

test('door plans carry the hinge click and both native state receipts, without requiring the hinge', () => {
  const step = model.plan(origin).placements.find(step => step.assemblyId === 'outer-door')
  const click = { clicked: { ...step.position, y: step.position.y - 1 }, face: 1, clickZ: 0.15 }
  const plan = placementPlan(step, click)
  // The click still asks for the planned hinge; the receipt accepts the one the server hangs it on (live 2026-12-02
  // 06:34 JST: hinge 0 where 1 was planned, the placement 「未確定」 and the door uncounted).
  assert.equal(plan.clickZ, 0.15); assert.equal(plan.expectedProperties.door_hinge_bit, undefined)
  assert.equal(plan.expectedProperties['minecraft:cardinal_direction'], 'north'); assert.equal(plan.expectedProperties.upper_block_bit, 0)
  assert.equal(plan.extraCells.length, 1); assert.equal(plan.extraCells[0].properties.upper_block_bit, 1)
})

test('a placement whose stands no walk reaches goes there by the dig-and-build way, then places by its receipts', async () => {
  // Live 2026-11-30 03:32 JST: ground fills at the bottom of a 2ﾃ・ pit, four cells ﾃ・three tries 縲君o safe route found縲・
  const walkPath = require.resolve('../src/modes/player-build-walk'), saved = require.cache[walkPath]
  const f = fixture(), step = slabStep(), built = []
  f.give(0, 'minecraft:cobblestone_slab', 8); f.set({ x: -1, y: 64, z: 0 }, block('cobblestone'))
  f.ctx.hands.walk = async () => false
  f.ctx.hands.block = () => true
  require.cache[walkPath] = { id: walkPath, filename: walkPath, loaded: true, exports: { createBuildWalk: () => async (target, { done }) => { built.push(target); f.state.position = { ...target, y: target.y + 1.62 }; return { ok: done() } } } }
  try {
    const result = await executeWaterguardStep(f.ctx, step, f.options)
    assert.equal(result.status, 'completed', JSON.stringify({ result, built }))
    assert.equal(built.length, 1); assert.equal(f.wires.length, 1)
  } finally { if (saved) require.cache[walkPath] = saved; else delete require.cache[walkPath] }
})

test('the Bot\'s own scaffold dirt over the only open face of a block to waterlog is dug away, then the block is waterlogged', async () => {
  // Live 2026-12-02 18:40-19:00 JST: the porch's stairs at z 11517 had dirt in front of their one open face, and the
  // waterlogging was 「置ける立ち位置がありません」 for twenty minutes.
  const f = fixture(), at = { x: 0, y: 65, z: 0 }, dirt = { x: 0, y: 65, z: 1 }
  const step = { ...slabStep('waterlog'), position: at, expectedCells: [{ ...slabStep().expectedCells[0], position: at }] }
  f.give(0, 'minecraft:water_bucket')
  for (let x = -3; x <= 3; x++) for (let z = -3; z <= 3; z++) f.set({ x, y: 64, z }, block('cobblestone'))
  f.set(at, block('cobblestone_slab', { 'minecraft:vertical_half': 'top' }))
  for (const p of [{ x: -1, y: 65, z: 0 }, { x: 1, y: 65, z: 0 }, { x: 0, y: 65, z: -1 }, { x: 0, y: 66, z: 0 }]) f.set(p, block('cobblestone'))
  f.set(dirt, block('dirt'))
  const mined = []
  f.ctx.house.mine = async target => { mined.push(target); f.set(target, block('air')); return true }
  const result = await executeWaterguardStep(f.ctx, step, f.options)
  assert.equal(result.status, 'completed', JSON.stringify(result))
  assert.deepEqual(mined.map(p => key(p)), [key(dirt)], 'only the scaffold dirt is dug, never the blueprint\'s cobblestone')
  assert.deepEqual(f.wires.map(w => w.request.action), ['waterlog'])
})

// Live 2026-12-03 07:13 JST: waterlogging the lower_slab directly under the Bot's own feet turned its floor waterlogged
// and stranded it with 「The starting footprint has no known safe support」 (506 failed exits).
test('waterlogging a lower slab steps off it instead of flooding the slab directly under the Bot\'s feet', async () => {
  const f = fixture(), at = { x: 2, y: 68, z: 2 }
  const step = {
    id: 'water:lower_slab-2-4-2', kind: 'waterlog', position: at, dependencies: [],
    expectedCells: [{ id: 'lower_slab-2-4-2', position: at, item: 'cobblestone_slab', nativeItem: 'minecraft:cobblestone_slab', shape: 'slab', state: { half: 'lower', waterlogged: true } }]
  }
  f.give(0, 'minecraft:water_bucket')
  for (let x = 1; x <= 3; x++) for (let z = 1; z <= 3; z++) {
    f.set({ x, y: 68, z }, block('cobblestone_slab', { 'minecraft:vertical_half': 'bottom' }))
    f.set({ x, y: 69, z }, block('air'))
    f.set({ x, y: 70, z }, block('air'))
  }
  f.state.position = { x: 2.5, y: 68.5 + 1.62, z: 2.5 }
  const result = await executeWaterguardStep(f.ctx, step, { ...f.options, stayOnRoof: true })
  assert.equal(result.status, 'completed', JSON.stringify(result))
  const finalFeet = f.ctx.getFeet()
  assert.ok(Math.floor(finalFeet.x) !== at.x || Math.floor(finalFeet.z) !== at.z, `Bot stepped off (${at.x},${at.z}) before waterlogging it, ended at ${JSON.stringify(finalFeet)}`)
  assert.equal(finalFeet.y, 68.5, 'stayOnRoof keeps the Bot on the roof for the next bucket')
})

// Live 2026-12-03 19:12 JST: 4 rapid scoops emptied all 4 cells of the base's 2x2 infinite water pool.
// Each additional bucket must wait until the scooped cell is confirmed back as a water source by the server.
test('refilling multiple buckets from a 2x2 infinite pool waits for the scooped cell to regenerate before scooping again', async () => {
  const f = fixture(), step = slabStep('waterlog')
  const poolCells = [{ x: 3, y: 63, z: 0 }, { x: 4, y: 63, z: 0 }, { x: 3, y: 63, z: 1 }, { x: 4, y: 63, z: 1 }]
  for (const cell of poolCells) f.set(cell, block('water', { liquid_depth: 0 }))
  f.set(step.position, block('cobblestone_slab', { 'minecraft:vertical_half': 'top' }))
  f.give(0, 'minecraft:bucket', 1); f.give(1, 'minecraft:bucket', 1)
  let pauses = 0, scoopedCell = null, regenerated = false
  const origUse = f.ctx.house.useBlock
  f.ctx.house.useBlock = async request => {
    const res = await origUse(request)
    if (request.action === 'refill' && res === true) {
      scoopedCell = request.position
      f.set(request.position, block('air'))
    }
    return res
  }
  f.ctx.sleep = async () => {
    pauses++
    if (pauses === 2 && scoopedCell && !regenerated) {
      regenerated = true
      f.set(scoopedCell, block('water', { liquid_depth: 0 }))
    }
  }
  const result = await executeWaterguardStep(f.ctx, step, { ...f.options, poolCells, waterSources: [poolCells[0]] })
  assert.equal(result.status, 'completed', JSON.stringify(result))
  const refills = f.wires.filter(w => w.request.action === 'refill')
  assert.equal(refills.length, 2, 'second bucket is scooped only after the first cell regenerates')
  assert.deepEqual(refills[1].request.options.position, refills[0].request.options.position, 're-scoops the regenerated cell instead of draining another corner')
  assert.ok(pauses >= 2, 'waited for server-confirmed regeneration before the second scoop')
})

test('refilling from a 2x2 infinite pool stops instead of scooping another cell when the scooped cell does not regenerate', async () => {
  const f = fixture(), step = slabStep('waterlog')
  const poolCells = [{ x: 3, y: 63, z: 0 }, { x: 4, y: 63, z: 0 }, { x: 3, y: 63, z: 1 }, { x: 4, y: 63, z: 1 }]
  for (const cell of poolCells) f.set(cell, block('water', { liquid_depth: 0 }))
  f.set(step.position, block('cobblestone_slab', { 'minecraft:vertical_half': 'top' }))
  f.give(0, 'minecraft:bucket', 1); f.give(1, 'minecraft:bucket', 1)
  const origUse = f.ctx.house.useBlock
  f.ctx.house.useBlock = async request => {
    const res = await origUse(request)
    if (request.action === 'refill' && res === true) f.set(request.position, block('air'))
    return res
  }
  f.ctx.sleep = async () => {}
  const result = await executeWaterguardStep(f.ctx, step, { ...f.options, poolCells, waterSources: [poolCells[0]] })
  assert.equal(result.status, 'completed', JSON.stringify(result))
  const refills = f.wires.filter(w => w.request.action === 'refill')
  assert.equal(refills.length, 1, 'stops after 1 bucket when the scooped cell stays empty, leaving the other 3 cells intact')
})

// Live 2026-12-04 06:12-06:31 JST: standing near the edge of the only reachable stand (within approach's near <= 0.45)
// left the eye just past 4.5 m, so approach.go returned true without moving and canPlaceFrom failed every tick.
test('executor recenters onto the stand centre when standing at the block edge just outside reach', async () => {
  const f = fixture()
  const target = { x: 0, y: 65, z: 0 }
  const step = {
    id: 'edge-reach-place', kind: 'place', item: 'cobblestone', nativeItem: 'minecraft:cobblestone', origin,
    position: target, dependencies: [],
    expectedCells: [{ id: 'edge-reach-place', position: target, item: 'cobblestone', nativeItem: 'minecraft:cobblestone', shape: 'full_block', state: {} }]
  }
  f.give(0, 'minecraft:cobblestone', 8)
  f.set({ x: 0, y: 64, z: 0 }, block('cobblestone'))
  // Only reachable stand is (3.5, 64, 3.5): centre eye (3.5, 65.62, 3.5) to top of (0,64,0) at (0.5, 65, 0.5) is
  // 4.29 m (<= 4.5), while standing at (3.7, 64, 3.7) (within approach near <= 0.45) puts distance at 4.57 m (> 4.5).
  for (let x = -4; x <= 4; x++) for (let z = -4; z <= 4; z++) {
    if (x === 3 && z === 3) continue
    f.set({ x, y: 63, z }, block('air'))
  }
  f.set({ x: 3, y: 63, z: 3 }, block('cobblestone'))
  f.state.position = { x: 3.7, y: 64 + 1.62, z: 3.7 }
  const result = await executeWaterguardStep(f.ctx, step, f.options)
  assert.equal(result.status, 'completed', JSON.stringify(result))
  assert.deepEqual(f.walk, [{ x: 3.5, y: 64, z: 3.5 }], 'recentered directly to exact stand centre')
})

// Live 2026-12-04 06:12-06:31 JST: when a dry waterlog target is sealed on all sides by blueprint cells (e.g. entry.shell
// y=3 placed before water:stairs-11-3-12), temporarily mine one dry blueprint cobblestone to open a waterlog face.
test('waterlogging a fully enclosed blueprint cell temporarily mines one dry blueprint cobblestone face', async () => {
  const f = fixture(), p = model.plan(origin)
  const baseStep = p.byId.get('water:stairs-11-3-12'), at = baseStep.position
  const step = { ...baseStep, dependencies: [], group: null }
  const opener = model.transform([11, 3, 13], origin)
  f.give(0, 'minecraft:water_bucket')
  for (let x = 9; x <= 14; x++) for (let z = 11; z <= 16; z++) f.set({ x, y: 64, z }, block('cobblestone'))
  // Populate the real blueprint 3x3x3 neighbourhood around stairs-11-3-12 (leaving only stairs-11-3-12 dry),
  // sealing all six faces including stairs-11-2-12 below so no stand can waterlog it without opening opener (11,3,13).
  for (const c of p.cells) if (Math.abs(c.position.x - at.x) <= 1 && Math.abs(c.position.y - at.y) <= 1 && Math.abs(c.position.z - at.z) <= 1) {
    const water = c.id !== 'stairs-11-3-12' && c.state.waterlogged ? [block('water', { liquid_depth: 0 })] : []
    f.set(c.position, block(c.nativeItem, model.propertiesFor(c, { open: false }), water))
  }
  f.state.position = { x: opener.x + 0.5, y: 65 + 1.62, z: opener.z + 2.5 }
  const mined = []
  f.ctx.house.mine = async target => { mined.push(target); f.set(target, block('air')); return true }
  const result = await executeWaterguardStep(f.ctx, step, { ...f.options, prepared: p })
  assert.equal(result.status, 'completed', JSON.stringify(result))
  assert.deepEqual(mined.map(pos => key(pos)), [key(opener)], 'opened the single dry blueprint cobblestone face')
  assert.deepEqual(f.wires.map(w => w.request.action), ['waterlog'])
})

// Live 2026-12-04 06:11 JST: rooftop steps tried parapet cap stands (y = origin.y + 7.5) before the walkable roof deck
// (y = origin.y + 6), causing repeated No safe route found from the deck.
test('rooftop placement prefers walkable roof deck stands (origin.y + 6) over higher parapet stands', async () => {
  const f = fixture()
  const target = { x: 2, y: origin.y + 7, z: 2 }
  const step = {
    id: 'roof-deck-priority', kind: 'place', item: 'cobblestone', nativeItem: 'minecraft:cobblestone', origin,
    position: target, dependencies: [],
    expectedCells: [{ id: 'roof-deck-priority', position: target, item: 'cobblestone', nativeItem: 'minecraft:cobblestone', shape: 'full_block', state: {} }]
  }
  f.give(0, 'minecraft:cobblestone', 8)
  f.set({ x: 2, y: origin.y + 6, z: 2 }, block('cobblestone'))
  // Walkable roof deck at y = origin.y + 6 (x=4, z=2) and a closer parapet cap at y = origin.y + 7.5 (x=2, z=3).
  f.set({ x: 4, y: origin.y + 5, z: 2 }, block('cobblestone_slab', { 'minecraft:vertical_half': 'top' }))
  f.set({ x: 2, y: origin.y + 7, z: 3 }, block('cobblestone_slab', { 'minecraft:vertical_half': 'bottom' }))
  f.state.position = { x: 5.5, y: origin.y + 6 + 1.62, z: 2.5 }
  const tried = []
  f.ctx.hands.walk = async at => {
    tried.push({ ...at })
    if (at.y > origin.y + 6) return false
    f.state.position = { ...at, y: at.y + 1.62 }
    return true
  }
  const result = await executeWaterguardStep(f.ctx, step, { ...f.options, stayOnRoof: true })
  assert.equal(result.status, 'completed', JSON.stringify(result))
  assert.equal(tried[0].y, origin.y + 6, 'tried walkable roof deck stand before higher parapet cap')
})

// Live 2026-12-04 06:12 JST: pillar ascent beside the Waterguard's waterlogged outer stairs failed three times with
// 「設置先の周囲に未取得領域・液体・落下ブロックがあります。」.
test('ordinary placement allows a sealed waterlogged solid neighbour while still rejecting open water', () => {
  const f = fixture()
  f.give(0, 'minecraft:dirt', 8)
  f.set({ x: 0, y: 64, z: 0 }, block('cobblestone'))
  f.set({ x: 1, y: 65, z: 0 }, block('stone_stairs', { weirdo_direction: 1, upside_down_bit: 0 }, [block('water', { liquid_depth: 0 })]))
  f.state.position = { x: -1.5, y: 65 + 1.62, z: 0.5 }
  const ok = f.actions.previewPlace({ position: { x: 0, y: 65, z: 0 }, slot: 0 })
  assert.equal(ok.ready, true, JSON.stringify(ok))
  f.set({ x: 1, y: 65, z: 0 }, block('water', { liquid_depth: 0 }))
  const openWater = f.actions.previewPlace({ position: { x: 0, y: 65, z: 0 }, slot: 0 })
  assert.equal(openWater.ready, false)
  assert.match(openWater.errors?.[0] ?? '', /未取得領域・液体・落下ブロック/)
})

// Live 2026-12-04 06:30 JST: transient Movement input timer stalled aborted a short walk and blacklisted the stand.
test('waterguard approach retries transient movement timer stalls without blacklisting the stand', async () => {
  const f = fixture()
  f.set({ x: 3, y: 64, z: 3 }, block('cobblestone'))
  f.state.position = { x: 1.5, y: 65 + 1.62, z: 3.5 }
  let calls = 0, lastErr = null
  f.ctx.hands.why = () => lastErr
  f.ctx.hands.walk = async at => {
    calls++
    if (calls <= 3) { lastErr = 'WALK_SHORT:Movement input timer stalled'; return false }
    lastErr = null
    f.state.position = { ...at, y: at.y + 1.62 }
    return true
  }
  const approach = createWaterguardApproach(f.ctx, origin)
  const first = await approach.go({ x: 3.5, y: 65, z: 3.5 })
  assert.equal(first, false)
  assert.equal(calls, 3, 'retried twice within groundWalk after the first timer stall')
  const second = await approach.go({ x: 3.5, y: 65, z: 3.5 })
  assert.equal(second, true, 'stand was not blacklisted by the transient timer stall')
  assert.equal(calls, 4)
})

// Live 2026-12-04 07:00-07:12 JST: opening a blueprint cobblestone beside waterlogged stairs passes waterguardOpener,
// tolerates flowing water entering the opened cell during waterlogging, and lets cobblestone reseal into that flow.
test('waterlogging through an opener flooded by adjacent waterlogged stairs succeeds and cobblestone reseals into the flow', async () => {
  const f = fixture(), p = model.plan(origin)
  const baseStep = p.byId.get('water:stairs-11-3-12'), at = baseStep.position
  const step = { ...baseStep, dependencies: [], group: null }
  const opener = model.transform([11, 3, 13], origin)
  f.give(0, 'minecraft:water_bucket')
  f.give(1, 'minecraft:cobblestone', 8)
  for (let x = 9; x <= 14; x++) for (let z = 11; z <= 16; z++) f.set({ x, y: 64, z }, block('cobblestone'))
  for (const c of p.cells) if (Math.abs(c.position.x - at.x) <= 1 && Math.abs(c.position.y - at.y) <= 1 && Math.abs(c.position.z - at.z) <= 1) {
    const water = c.id !== 'stairs-11-3-12' && c.state.waterlogged ? [block('water', { liquid_depth: 0 })] : []
    f.set(c.position, block(c.nativeItem, model.propertiesFor(c, { open: false }), water))
  }
  f.state.position = { x: opener.x + 0.5, y: 65 + 1.62, z: opener.z + 2.5 }
  const mined = []
  f.ctx.house.mine = async target => {
    mined.push(target)
    f.set(target, block('flowing_water', { liquid_depth: 2 }))
    return true
  }
  const watered = await executeWaterguardStep(f.ctx, step, { ...f.options, prepared: p })
  assert.equal(watered.status, 'completed', JSON.stringify(watered))
  assert.equal(mined.length, 1)
  assert.equal(mined[0].waterguardOpener, true, 'opener cut marks waterguardOpener for mining.js')
  assert.deepEqual(f.wires.map(w => w.request.action), ['waterlog', 'place'], 'blueprint opener is resealed immediately after waterlogging')
  assert.equal(f.getBlock(opener.x, opener.y, opener.z).name, 'minecraft:cobblestone')
  const reseal = { ...p.byId.get('cobblestone-11-3-13'), dependencies: [], group: null }
  const placed = await executeWaterguardStep(f.ctx, reseal, { ...f.options, prepared: p })
  assert.equal(placed.status, 'completed', JSON.stringify(placed))
  assert.equal(placed.alreadyDone, true)
  assert.equal(f.getBlock(opener.x, opener.y, opener.z).name, 'minecraft:cobblestone')
})

// Live 2026-12-04 07:00-07:12 JST: buried openers with no visible mining stand (e.g. cobblestone-15-3-11 walled on all
// six sides) must be skipped in favour of a mineable opener (cobblestone-15-3-13).
test('collectOpeners skips a completely buried opener and mines the visible opener instead', async () => {
  const f = fixture(), p = model.plan(origin)
  const baseStep = p.byId.get('water:stairs-15-3-12'), at = baseStep.position
  const step = { ...baseStep, dependencies: [], group: null }
  const buried = model.transform([15, 3, 11], origin)
  const visible = model.transform([15, 3, 13], origin)
  f.give(0, 'minecraft:water_bucket')
  for (let x = 12; x <= 17; x++) for (let z = 9; z <= 16; z++) f.set({ x, y: 64, z }, block('cobblestone'))
  for (const c of p.cells) if (Math.abs(c.position.x - at.x) <= 2 && Math.abs(c.position.y - at.y) <= 1 && Math.abs(c.position.z - at.z) <= 2) {
    const water = c.id !== 'stairs-15-3-12' && c.state.waterlogged ? [block('water', { liquid_depth: 0 })] : []
    f.set(c.position, block(c.nativeItem, model.propertiesFor(c, { open: false }), water))
  }
  // Ensure buried opener (15,3,11) has all six neighbours occupied while visible opener (15,3,13) is open to the west.
  f.set({ x: buried.x, y: buried.y, z: buried.z - 1 }, block('cobblestone'))
  f.set({ x: buried.x - 1, y: buried.y, z: buried.z }, block('cobblestone'))
  f.set({ x: visible.x - 1, y: visible.y, z: visible.z }, block('air'))
  f.state.position = { x: visible.x - 2.5, y: 65 + 1.62, z: visible.z + 0.5 }
  const mined = []
  f.ctx.house.mine = async target => { mined.push(target); f.set(target, block('air')); return true }
  const result = await executeWaterguardStep(f.ctx, step, { ...f.options, prepared: p })
  assert.equal(result.status, 'completed', JSON.stringify(result))
  assert.deepEqual(mined.map(pos => key(pos)), [key(visible)], 'skipped the buried opener and mined only the visible one')
})

// Live 2026-12-04 07:30-07:41 JST (.local/incidents/leak-0730-0745.log): opening cobblestone-15-3-13 to waterlog
// stairs-15-3-12 left cobblestone-15-3-13 as a water source (liquid_depth 0) leaking into the porch. Reseal the opened
// blueprint cobblestone immediately after waterlogging, and allow dry full cobblestone steps to seal an existing source.
test('blueprint opener turning into a water source (liquid_depth 0) reseals immediately and standalone reseal plugs an existing source', async () => {
  const f = fixture(), p = model.plan(origin)
  const baseStep = p.byId.get('water:stairs-15-3-12'), at = baseStep.position
  const step = { ...baseStep, dependencies: [], group: null }
  const buried = model.transform([15, 3, 11], origin)
  const opener = model.transform([15, 3, 13], origin)
  f.give(0, 'minecraft:water_bucket')
  f.give(1, 'minecraft:cobblestone', 8)
  for (let x = 12; x <= 17; x++) for (let z = 9; z <= 16; z++) f.set({ x, y: 64, z }, block('cobblestone'))
  for (const c of p.cells) if (Math.abs(c.position.x - at.x) <= 2 && Math.abs(c.position.y - at.y) <= 1 && Math.abs(c.position.z - at.z) <= 2) {
    const water = c.id !== 'stairs-15-3-12' && c.state.waterlogged ? [block('water', { liquid_depth: 0 })] : []
    f.set(c.position, block(c.nativeItem, model.propertiesFor(c, { open: false }), water))
  }
  f.set({ x: buried.x, y: buried.y, z: buried.z - 1 }, block('cobblestone'))
  f.set({ x: buried.x - 1, y: buried.y, z: buried.z }, block('cobblestone'))
  f.set({ x: opener.x - 1, y: opener.y, z: opener.z }, block('air'))
  f.state.position = { x: opener.x - 2.5, y: 65 + 1.62, z: opener.z + 0.5 }
  const mined = []
  f.ctx.house.mine = async target => {
    mined.push(target)
    f.set(target, block('water', { liquid_depth: 0 }))
    return true
  }
  const watered = await executeWaterguardStep(f.ctx, step, { ...f.options, prepared: p })
  assert.equal(watered.status, 'completed', JSON.stringify(watered))
  assert.deepEqual(mined.map(pos => key(pos)), [key(opener)])
  assert.deepEqual(f.wires.map(w => w.request.action), ['waterlog', 'place'])
  assert.equal(f.getBlock(opener.x, opener.y, opener.z).name, 'minecraft:cobblestone', 'immediately resealed water-source opener')

  // Simulate an already-leaking water source at cobblestone-15-3-13 with falling flowing water beside it.
  f.set(opener, block('water', { liquid_depth: 0 }))
  f.set({ x: opener.x - 1, y: opener.y, z: opener.z }, block('flowing_water', { liquid_depth: 2 }))
  const reseal = { ...p.byId.get('cobblestone-15-3-13'), dependencies: [], group: null }
  const fixed = await executeWaterguardStep(f.ctx, reseal, { ...f.options, prepared: p })
  assert.equal(fixed.status, 'completed', JSON.stringify(fixed))
  assert.equal(f.getBlock(opener.x, opener.y, opener.z).name, 'minecraft:cobblestone', 'standalone placement sealed existing water source')
})

// Live 2026-12-04 07:30-08:36 JST (.local/incidents/porch-flood-0830-0845.log): a leaking dry wall cell
// (cobblestone-15-3-13) that floods the porch must be prioritized ahead of ordinary waterlogging even with
// stale failures, and must be able to stand in shallow porch water when no dry stand sees the leak.
test('readyWork prioritizes a flooded dry wall leak and executeWaterguardStep seals it from a shallow-water porch stand', async () => {
  const { readyWork, observed } = require('../src/modes/house/waterguard-schedule')
  const f = fixture(), p = model.plan(origin)
  const leak = p.byId.get('cobblestone-15-3-13'), leakPos = leak.position
  // Populate all blueprint cells except the leak and two outer stairs waterlog steps.
  for (const c of p.cells) {
    if (c.id === 'cobblestone-15-3-13') continue
    const dryStair = c.id === 'stairs-10-3-12' || c.id === 'stairs-11-3-12'
    const water = !dryStair && c.state.waterlogged ? [block('water', { liquid_depth: 0 })] : []
    f.set(c.position, block(c.nativeItem, model.propertiesFor(c, { open: false }), water))
  }
  f.set(leakPos, block('water', { liquid_depth: 0 }))
  const sight = observed(f.getBlock, p)
  const staleNow = 200000
  const staleFailures = { 'cobblestone-15-3-13': { tries: 3, code: 'WATERGUARD_PLACEMENT_UNREACHED', at: staleNow - 120000 } }
  const prioritized = readyWork(f.getBlock, p, sight, { failures: staleFailures, now: staleNow })
  assert.equal(prioritized[0]?.id, 'cobblestone-15-3-13', 'flooded dry wall leak is scheduled ahead of waterlogging even after stale failures')
  const freshFailures = { 'cobblestone-15-3-13': { tries: 3, code: 'WATERGUARD_PLACEMENT_UNREACHED', at: staleNow - 5000 } }
  const rotated = readyWork(f.getBlock, p, sight, { failures: freshFailures, now: staleNow })
  assert.notEqual(rotated[0]?.id, 'cobblestone-15-3-13', 'recent 3x failure still rotates so other steps can progress')

  // Flood the entire porch floor (y = origin.y + 1) so only shallow-water porch stands see the leak.
  for (let x = origin.x + 12; x <= origin.x + 15; x++) {
    for (let z = origin.z + 12; z <= origin.z + 14; z++) {
      f.set({ x, y: origin.y + 1, z }, block('flowing_water', { liquid_depth: 3 }))
      f.set({ x, y: origin.y + 2, z }, block('air'))
    }
  }
  f.set({ x: leakPos.x - 1, y: leakPos.y, z: leakPos.z }, block('flowing_water', { liquid_depth: 2 }))
  f.give(0, 'minecraft:cobblestone', 8)
  f.state.position = { x: leakPos.x - 1.5, y: origin.y + 1 + 1.62, z: leakPos.z + 0.5 }
  const walkOpts = []
  const origWalk = f.ctx.hands.walk
  f.ctx.hands.walk = async (to, opts) => {
    walkOpts.push(opts?.allowWater === true)
    return origWalk(to, opts)
  }
  const fixed = await executeWaterguardStep(f.ctx, { ...leak, dependencies: [], group: null }, { ...f.options, prepared: p })
  assert.equal(fixed.status, 'completed', JSON.stringify(fixed))
  assert.equal(f.getBlock(leakPos.x, leakPos.y, leakPos.z).name, 'minecraft:cobblestone', 'sealed leak from shallow-water porch stand')
})

// Live 2026-12-04 09:28-09:38 JST (.local/incidents/porch-stuck-0928-0945.log): the Waterguard porch floor is made of
// waterlogged bottom cobblestone slabs (y = 78, feet.y = 78.5) with shallow flowing water in y = 79. standable with
// allowShallowWater must permit shallow water at y = Math.ceil(feet.y) while still requiring dry headroom at y + 1.
test('standable allows shallow porch water over a waterlogged bottom slab when allowShallowWater is set', () => {
  const f = fixture()
  const wetSlab = block('cobblestone_slab', { 'minecraft:vertical_half': 'bottom' }, [block('water', { liquid_depth: 0 })])
  f.set({ x: 4, y: 64, z: 4 }, wetSlab)
  f.set({ x: 4, y: 65, z: 4 }, block('flowing_water', { liquid_depth: 2 }))
  f.set({ x: 4, y: 66, z: 4 }, block('air'))

  assert.equal(standable(f.getBlock, { x: 4.5, y: 64.5, z: 4.5 }), false, 'dry stand check still rejects shallow water')
  assert.equal(standable(f.getBlock, { x: 4.5, y: 64.5, z: 4.5 }, { allowShallowWater: true }), true, 'allowShallowWater accepts shallow water at ceil(feet.y) above a waterlogged lower slab')

  // Head cell flooded (falling/deep water at y = 66) must remain refused even with allowShallowWater.
  f.set({ x: 4, y: 66, z: 4 }, block('flowing_water', { liquid_depth: 8 }))
  assert.equal(standable(f.getBlock, { x: 4.5, y: 64.5, z: 4.5 }, { allowShallowWater: true }), false)
})

// Live 2026-12-04 15:37-15:42 JST: torch-13 at (15339, 80, 11518) was blocked by a residual falling-water column
// (liquid_depth 8 at y=81->79). Plugging top-down with a temporary solid block and mining it out drains the column
// so the torch can be placed.
test('executeWaterguardStep drains a residual falling-water column before placing torch-13', async () => {
  const f = fixture(), p = model.plan(origin)
  const torchStep = { ...p.byId.get('torch-13'), dependencies: [], group: null }
  const pos = torchStep.position
  const topWater = { x: pos.x, y: pos.y + 1, z: pos.z }
  const floorWater = { x: pos.x, y: pos.y - 1, z: pos.z }
  for (let x = pos.x - 3; x <= pos.x + 2; x++) for (let z = pos.z - 2; z <= pos.z + 2; z++) f.set({ x, y: origin.y, z }, block('cobblestone'))
  // Support wall for torch-13 (attachment_face west -> east neighbor at pos.x + 1) and wall beside topWater.
  f.set({ x: pos.x + 1, y: pos.y, z: pos.z }, block('cobblestone'))
  f.set({ x: pos.x + 1, y: pos.y + 1, z: pos.z }, block('cobblestone'))
  f.set({ x: pos.x + 1, y: pos.y - 1, z: pos.z }, block('cobblestone'))
  f.set(topWater, block('flowing_water', { liquid_depth: 8 }))
  f.set(pos, block('flowing_water', { liquid_depth: 8 }))
  f.set(floorWater, block('flowing_water', { liquid_depth: 2 }))
  f.give(0, 'minecraft:torch', 4)
  f.give(1, 'minecraft:cobblestone', 8)
  f.state.position = { x: pos.x - 2 + 0.5, y: origin.y + 1 + 1.62, z: pos.z + 0.5 }
  const mined = []
  f.ctx.house.mine = async target => {
    mined.push({ ...target })
    f.set(target, block('air'))
    // Draining the top of the falling column clears the falling water beneath it.
    if (target.x === topWater.x && target.y === topWater.y && target.z === topWater.z) {
      f.set(pos, block('air'))
      f.set(floorWater, block('air'))
    }
    return true
  }
  const out = await executeWaterguardStep(f.ctx, torchStep, { ...f.options, prepared: p })
  assert.equal(out.status, 'completed', JSON.stringify(out))
  assert.deepEqual(mined.map(m => key(m)), [key(topWater)], 'plugged and cleared the top of the residual water column')
  assert.equal(f.getBlock(pos.x, pos.y, pos.z).name, 'minecraft:torch')
})

// Live 2026-12-04 15:37-15:42 JST: water:stairs-4-1-12 reported 「置ける立ち位置がありません」 without target
// coordinates, fell into buildWalk from inside the sealed room (NO_BUILD_ROUTE・調べたマス 2) when leaving failed,
// and did not fall back to shallow-water stands when dry stands were wet.
test('waterlog includes step id and coordinates when no stand exists, and falls back to shallow-water stands when dry stands are wet', async () => {
  const f = fixture(), p = model.plan(origin)
  const step = { ...p.byId.get('water:stairs-4-1-12'), dependencies: [], group: null }
  const at = step.position
  f.give(0, 'minecraft:water_bucket')
  // Surround stairs-4-1-12 on all sides with unmineable bedrock so no stand sees it.
  const stairCell = step.expectedCells[0]
  f.set(at, block(stairCell.nativeItem, model.propertiesFor(stairCell, { open: false })))
  for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) {
    f.set({ x: at.x + dx, y: at.y + dy, z: at.z + dz }, block('bedrock'))
  }
  f.state.position = { x: at.x + 0.5, y: origin.y + 1 + 1.62, z: at.z + 3.5 }
  const blocked = await executeWaterguardStep(f.ctx, step, { ...f.options, prepared: p })
  assert.equal(blocked.status, 'blocked')
  assert.match(blocked.reason ?? '', /water:stairs-4-1-12/, 'reason names the stalled step id')
  assert.match(blocked.reason ?? '', new RegExp(`${at.x}, ${at.y}, ${at.z}`), 'reason includes the target coordinates')

  // Now open the south face with shallow water across the outside ground: shallow-water fallback succeeds.
  for (let x = at.x - 4; x <= at.x + 4; x++) {
    for (let z = at.z + 1; z <= at.z + 4; z++) {
      f.set({ x, y: origin.y, z }, block('cobblestone'))
      f.set({ x, y: origin.y + 1, z }, block('flowing_water', { liquid_depth: 2 }))
      f.set({ x, y: origin.y + 2, z }, block('air'))
    }
  }
  f.state.position = { x: at.x + 0.5, y: origin.y + 1 + 1.62, z: at.z + 2.5 }
  const wetOk = await executeWaterguardStep(f.ctx, step, { ...f.options, prepared: p })
  assert.equal(wetOk.status, 'completed', JSON.stringify(wetOk))
})

// Live 2026-12-04 15:37-15:42 JST: dry_slab-12-8-10 and dry_slab-15-8-10 at y = origin.y + 8 have top-face stands on
// unreachable y = origin.y + 8.5, while side-face clicks against the adjacent shelter roof slabs have reachable stands
// on the y = origin.y + 6 rooftop deck. Clicks with roof-deck stands must be tried before unreachable top-face clicks.
test('rooftop eave slab prefers side-face clicks with reachable y+6 deck stands before unreachable top-face stands', async () => {
  const f = fixture(), p = model.plan(origin)
  const step = { ...p.byId.get('dry_slab-12-8-10'), dependencies: [], group: null }
  const pos = step.position
  // Build the rooftop deck at y = origin.y + 5 (feet at y + 6) and the shelter wall/roof around dry_slab-12-8-10.
  for (let x = origin.x + 9; x <= origin.x + 15; x++) {
    for (let z = origin.z + 8; z <= origin.z + 14; z++) {
      f.set({ x, y: origin.y + 5, z }, block('cobblestone_slab', { 'minecraft:vertical_half': 'top' }))
    }
  }
  for (const id of ['cobblestone-12-6-10', 'cobblestone-12-7-10', 'dry_slab-12-8-9', 'dry_slab-13-8-10']) {
    const c = p.byId.get(id).expectedCells[0]
    f.set(c.position, block(c.nativeItem, model.propertiesFor(c, { open: false })))
  }
  f.give(0, 'minecraft:cobblestone_slab', 4)
  f.state.position = { x: origin.x + 13.5, y: origin.y + 6 + 1.62, z: origin.z + 9.5 }
  const walkTargets = []
  const origWalk = f.ctx.hands.walk
  f.ctx.hands.walk = async (to, opts) => {
    walkTargets.push({ ...to })
    if (to.y > origin.y + 6) return false
    return origWalk(to, opts)
  }
  const out = await executeWaterguardStep(f.ctx, step, { ...f.options, prepared: p })
  assert.equal(out.status, 'completed', JSON.stringify(out))
  assert.ok(walkTargets.length > 0 && walkTargets[0].y === origin.y + 6, `first walk target should be on the y+6 roof deck, got ${JSON.stringify(walkTargets[0])}`)
  assert.equal(f.getBlock(pos.x, pos.y, pos.z).name, 'minecraft:cobblestone_slab')
})

// Live 2026-12-04 16:39 JST: torch-13 at (15339, 80, 11518) sat in a depth-8 falling water
// column above a flooded porch floor (liquid_depth 1..2). Plugging and mining the temporary
// drain block must succeed from shallow-water stands, and pickPlugItem must only select
// blocks accepted by house-placement HOUSE (never dirt).
test('clearWaterColumn and torch-13 placement complete from a shallow-water porch floor; pickPlugItem rejects dirt', async () => {
  const { pickPlugItem, needsWaterDrain } = require('../src/modes/house/waterguard-water-clear')
  assert.equal(pickPlugItem({ items: [{ name: 'minecraft:dirt', count: 16 }] }), null, 'dirt is not in house-placement HOUSE')
  assert.equal(pickPlugItem({ items: [{ name: 'minecraft:oak_log', count: 4 }] })?.native, 'minecraft:oak_log')

  const f = fixture(), p = model.plan(origin)
  const torchStep = { ...p.byId.get('torch-13'), dependencies: [], group: null }
  const pos = torchStep.position
  const topWater = { x: pos.x, y: pos.y + 1, z: pos.z }
  const floorWater = { x: pos.x, y: pos.y - 1, z: pos.z }
  for (let x = pos.x - 2; x <= pos.x + 1; x++) {
    for (let z = pos.z - 1; z <= pos.z + 1; z++) {
      f.set({ x, y: origin.y, z }, block('cobblestone'))
      f.set({ x, y: origin.y + 1, z }, block('flowing_water', { liquid_depth: 2 }))
      f.set({ x, y: origin.y + 2, z }, block('air'))
    }
  }
  f.set({ x: pos.x + 1, y: pos.y, z: pos.z }, block('cobblestone'))
  f.set({ x: pos.x + 1, y: pos.y + 1, z: pos.z }, block('cobblestone'))
  f.set({ x: pos.x + 1, y: pos.y - 1, z: pos.z }, block('cobblestone'))
  f.set(topWater, block('flowing_water', { liquid_depth: 8 }))
  f.set(pos, block('flowing_water', { liquid_depth: 8 }))
  f.set(floorWater, block('flowing_water', { liquid_depth: 8 }))
  assert.equal(needsWaterDrain(torchStep, f.getBlock), true)

  f.give(0, 'minecraft:torch', 4)
  f.give(1, 'minecraft:cobblestone', 4)
  f.state.position = { x: pos.x - 1 + 0.5, y: origin.y + 1 + 1.62, z: pos.z + 0.5 }
  const mined = []
  f.ctx.house.mine = async target => {
    mined.push({ ...target })
    f.set(target, block('air'))
    if (target.x === topWater.x && target.y === topWater.y && target.z === topWater.z) {
      f.set(pos, block('air'))
      f.set(floorWater, block('flowing_water', { liquid_depth: 2 }))
    }
    return true
  }
  const out = await executeWaterguardStep(f.ctx, torchStep, { ...f.options, prepared: p })
  assert.equal(out.status, 'completed', JSON.stringify(out))
  assert.deepEqual(mined.map(m => key(m)), [key(topWater)])
  assert.equal(f.getBlock(pos.x, pos.y, pos.z).name, 'minecraft:torch')
})

// Live 2026-12-04 16:39 JST: water:stairs-4-1-12 at (15329, 79, 11517) had no dry stand
// when a 2-high non-blueprint obstacle (at z+1, y and y+1) blocked both standing and sight
// outside its only exposed south face. Clearing the headroom pair top-down opens a stand
// without digging into the blueprint inner wall behind the furnace.
test('waterlog clears a 2-high non-blueprint obstacle outside stairs-4-1-12 top-down and completes waterlogging', async () => {
  const f = fixture(), p = model.plan(origin)
  const step = { ...p.byId.get('water:stairs-4-1-12'), dependencies: [], group: null }
  const at = step.position
  const stairCell = step.expectedCells[0]
  f.set(at, block(stairCell.nativeItem, model.propertiesFor(stairCell, { open: false })))
  // Seal all blueprint sides (west/east/up/north/down) so only the south face (z + 1) can be opened.
  for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, -1]]) {
    f.set({ x: at.x + dx, y: at.y + dy, z: at.z + dz }, block('bedrock'))
  }
  // Build ground south of stairs-4-1-12 and place a 2-high non-blueprint cobblestone stack directly in front (z+1)
  // plus side walls at x±1, z+1 so removing only y=79 leaves no stand and no sight line.
  for (let x = at.x - 2; x <= at.x + 2; x++) {
    for (let z = at.z + 1; z <= at.z + 3; z++) {
      f.set({ x, y: origin.y, z }, block('cobblestone'))
      f.set({ x, y: origin.y + 1, z }, block('air'))
      f.set({ x, y: origin.y + 2, z }, block('air'))
    }
  }
  f.set({ x: at.x - 1, y: at.y, z: at.z + 1 }, block('bedrock'))
  f.set({ x: at.x + 1, y: at.y, z: at.z + 1 }, block('bedrock'))
  f.set({ x: at.x - 1, y: at.y + 1, z: at.z + 1 }, block('bedrock'))
  f.set({ x: at.x + 1, y: at.y + 1, z: at.z + 1 }, block('bedrock'))
  const frontLow = { x: at.x, y: at.y, z: at.z + 1 }
  const frontHigh = { x: at.x, y: at.y + 1, z: at.z + 1 }
  f.set(frontLow, block('cobblestone'))
  f.set(frontHigh, block('cobblestone'))

  f.give(0, 'minecraft:water_bucket')
  f.state.position = { x: at.x + 0.5, y: origin.y + 1 + 1.62, z: at.z + 2.5 }
  const mined = []
  f.ctx.house.mine = async target => {
    mined.push({ ...target })
    f.set(target, block('air'))
    return true
  }
  const out = await executeWaterguardStep(f.ctx, step, { ...f.options, prepared: p })
  assert.equal(out.status, 'completed', JSON.stringify(out))
  // The face block alone already opens a stand and sight line here, so the ordinary opener may finish first;
  // the headroom block is only cut when needed, and always above the face block when both are cut.
  const order = mined.map(m => key(m))
  assert.ok(order.includes(key(frontLow)), 'clears the face block')
  if (order.includes(key(frontHigh))) assert.ok(order.indexOf(key(frontHigh)) < order.indexOf(key(frontLow)), 'clears headroom block before face block')
  assert.equal(model.standing(step, f.getBlock), true)
})

// Live 2026-12-04 18:20 JST: water:stairs-4-1-12 (15329, 79, 11517) repeated 「に置ける立ち位置がありません」 36x
// when its only open face (z+1) was blocked by a non-blueprint crafting_table at (15329, 79, 11518).
test('waterlog clears a non-blueprint crafting_table blocking the only open face of stairs-4-1-12 and completes waterlogging', async () => {
  const f = fixture(), p = model.plan(origin)
  const step = { ...p.byId.get('water:stairs-4-1-12'), dependencies: [], group: null }
  const at = step.position
  const stairCell = step.expectedCells[0]
  f.set(at, block(stairCell.nativeItem, model.propertiesFor(stairCell, { open: false })))
  for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, -1]]) {
    f.set({ x: at.x + dx, y: at.y + dy, z: at.z + dz }, block('bedrock'))
  }
  for (let x = at.x - 2; x <= at.x + 2; x++) {
    for (let z = at.z + 1; z <= at.z + 3; z++) {
      f.set({ x, y: origin.y, z }, block('cobblestone'))
      f.set({ x, y: origin.y + 1, z }, block('air'))
      f.set({ x, y: origin.y + 2, z }, block('air'))
    }
  }
  const tablePos = { x: at.x, y: at.y, z: at.z + 1 }
  f.set(tablePos, block('crafting_table'))

  f.give(0, 'minecraft:water_bucket')
  f.state.position = { x: at.x + 0.5, y: origin.y + 1 + 1.62, z: at.z + 2.5 }
  const mined = []
  f.ctx.house.mine = async target => {
    mined.push({ ...target })
    f.set(target, block('air'))
    return true
  }
  const out = await executeWaterguardStep(f.ctx, step, { ...f.options, prepared: p })
  assert.equal(out.status, 'completed', JSON.stringify(out))
  assert.equal(mined.length, 1)
  assert.equal(key(mined[0]), key(tablePos))
  assert.equal(mined[0].expectedName, 'minecraft:crafting_table')
  assert.equal(mined[0].clearOwn, true)
  assert.equal(mined[0].waterguardOpener, true)
  assert.equal(model.standing(step, f.getBlock), true)
})
