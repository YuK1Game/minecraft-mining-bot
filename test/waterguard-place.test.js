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

const slabStep = (kind = 'place') => ({ id: 'fixture-slab', kind, item: kind === 'place' ? 'cobblestone_slab' : 'water_bucket', nativeItem: kind === 'place' ? 'minecraft:cobblestone_slab' : 'minecraft:water_bucket', origin,
  position: { x: 0, y: 64, z: 0 }, dependencies: [], expectedCells: [{ id: 'fixture-slab', position: { x: 0, y: 64, z: 0 }, item: 'cobblestone_slab', nativeItem: 'minecraft:cobblestone_slab', shape: 'slab', state: { half: 'upper', waterlogged: true } }] })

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
