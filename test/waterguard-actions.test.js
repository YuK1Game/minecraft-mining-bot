'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createInteractions } = require('../src/actions/interactions')
const { visibleWaterguardFace } = require('../src/actions/waterguard-geometry')
const registry = require('prismarine-registry')('bedrock_1.26.60')

function block (name, override = {}, extra = []) {
  const short = name.replace(/^minecraft:/, ''), def = registry.blocksByName[short]
  const properties = Object.fromEntries(Object.entries(registry.blockStates[def.defaultState].states).map(([key, value]) => [key, value.value]))
  return { known: true, name: `minecraft:${short}`, runtimeId: def.defaultState, boundingBox: def.boundingBox, properties: { ...properties, ...override }, extra }
}

function fixture (item = 'minecraft:cobblestone_slab', count = 8) {
  const extra = { has_nbt: 'false', can_place_on: [], can_destroy: [] }
  const empty = () => ({ network_id: 0, count: 0, metadata: 0, has_stack_id: false, block_runtime_id: 0, extra })
  const raw = Array.from({ length: 36 }, empty), names = new Map(), ids = new Map()
  function putItem (slot, name, quantity = 1, stackId = 91) {
    if (!name) { raw[slot] = empty(); return }
    if (!ids.has(name)) { const id = 900 + ids.size; ids.set(name, id); names.set(id, name) }
    raw[slot] = { network_id: ids.get(name), count: quantity, metadata: 0, has_stack_id: true, stack_id: stackId, block_runtime_id: 20, extra }
  }
  putItem(0, item, count)
  const state = { phase: 'spawned', gameMode: 'survival', runtimeEntityId: '41', dimension: 'overworld', health: 20, position: { x: 2.5, y: 66.62, z: 0.5 }, selectedSlot: 0, inventory: { known: true }, connectionId: 'one', startedAt: '2026-11-29', lifecycle: { deathId: 0 } }
  const target = { x: 0, y: 65, z: 0 }, clicked = { x: 0, y: 65, z: 1 }
  const key = at => `${at.x},${at.y},${at.z}`, blocks = new Map([[key(clicked), block('stone')]])
  const world = { getBlock: (x, y, z) => blocks.get(`${x},${y},${z}`) ?? block('air') }
  const crafting = { applyPacket () {}, rawItem: slot => structuredClone(raw[slot]), snapshot: () => ({ authority: true, inventoryKnown: true, inventory: raw.flatMap((row, slot) => row.count ? [{ slot, name: names.get(row.network_id), count: row.count, stackId: row.stack_id }] : []) }) }
  const transactions = [], uncertainties = []
  let running = false
  const input = { stats: () => ({ running, target: null }), lookAt: () => ({ yaw: 0, pitch: 0 }), start: () => { running = true }, stop: () => { running = false }, sendTransaction: (value, callbacks) => { transactions.push({ value, callbacks }) }, setStationarySneak () {} }
  const make = () => createInteractions({ client: { queue () {} }, getState: () => state, world, crafting, getInput: () => input, onUncertain: event => uncertainties.push(event), timeoutMs: 1000 })
  let interactions = make()
  const receive = (at, value, layer = 0) => { blocks.set(key(at), value); interactions.applyPacket('update_block', { position: at, layer }) }
  const inventory = (slot = 0) => interactions.applyPacket('inventory_slot', { window_id: 'inventory', slot, item: structuredClone(raw[slot]) })
  const sent = () => transactions.at(-1).callbacks.onSent()
  return { get interactions () { return interactions }, reload: () => { interactions = make(); return interactions }, target, clicked, world, blocks, raw, state, transactions, uncertainties, putItem, receive, inventory, sent,
    options: { position: target, clicked, slot: 0, face: 2, clickY: 0.75 } }
}

test('upper floor slabs preserve legacy lower-half plans and require the received upper half plus consumption', async () => {
  const f = fixture(), options = { ...f.options, expectedProperties: { 'minecraft:vertical_half': 'top' } }
  assert.equal(f.interactions.previewHouseBlock(f.options).ready, false, 'unspecified mine slabs remain lower-half only')
  assert.equal(f.interactions.previewHouseBlock({ ...options, clickY: 0.25 }).ready, false)
  assert.equal(f.interactions.previewHouseBlock(options).ready, true)
  const pending = f.interactions.placeHouseBlock(options); f.sent()
  f.raw[0].count--; f.inventory()
  f.receive(f.target, block('cobblestone_slab', { 'minecraft:vertical_half': 'bottom' }))
  assert.equal(f.interactions.snapshot().pendingOperation, 'place')
  f.receive(f.target, block('cobblestone_slab', { 'minecraft:vertical_half': 'top' }))
  assert.equal((await pending).confirmedBy, 'server_block_and_inventory')
})

test('a strict placement may use a received waterlogged floor but never a lava or unknown support', async () => {
  const f = fixture('minecraft:cobblestone'), options = { ...f.options, expectedProperties: {}, allowWaterloggedSupport: true }
  const support = block('cobblestone_slab', { 'minecraft:vertical_half': 'top' }, [{ name: 'minecraft:water', properties: { liquid_depth: 0 } }])
  f.receive(f.clicked, support)
  assert.equal(f.interactions.previewHouseBlock(options).ready, true)
  assert.equal(f.interactions.previewHouseBlock({ ...options, allowWaterloggedSupport: false }).ready, false)
  const pending = f.interactions.placeHouseBlock(options); f.sent(); f.raw[0].count--; f.inventory(); f.receive(f.target, block('cobblestone'))
  assert.equal((await pending).phase, 'completed')
  f.receive(f.target, block('air')); f.receive(f.clicked, { ...support, extra: [{ name: 'minecraft:lava', properties: { liquid_depth: 0 } }] })
  assert.equal(f.interactions.previewHouseBlock(options).ready, false)
  f.receive(f.clicked, { known: false }); assert.equal(f.interactions.previewHouseBlock(options).ready, false)
})

test('strict house placement requires a fresh inventory receipt after its own wire send', async () => {
  const f = fixture('minecraft:cobblestone'), options = { ...f.options, expectedProperties: {} }
  const pending = f.interactions.placeHouseBlock(options); f.sent()
  f.raw[0].count--
  f.receive(f.target, block('cobblestone'))
  assert.equal(f.interactions.snapshot().pendingOperation, 'place', 'a cached decrement is not a source receipt')
  f.inventory()
  assert.equal((await pending).confirmedBy, 'server_block_and_inventory')
})

test('native Bedrock cobblestone stairs require the requested direction and correct click half', async () => {
  const f = fixture('minecraft:stone_stairs')
  const properties = { 'minecraft:corner': 'none', upside_down_bit: false, weirdo_direction: 2 }
  const options = { ...f.options, clickY: 0.25, expectedProperties: properties }
  assert.equal(f.interactions.previewHouseBlock(options).ready, true)
  assert.equal(f.interactions.previewHouseBlock({ ...options, clickY: 0.75 }).ready, false)
  const pending = f.interactions.placeHouseBlock(options); f.sent(); f.raw[0].count--; f.inventory()
  f.receive(f.target, block('stone_stairs', { ...properties, weirdo_direction: 3 }))
  assert.equal(f.interactions.snapshot().pendingOperation, 'place')
  f.receive(f.target, block('stone_stairs', properties))
  assert.equal((await pending).phase, 'completed')
})

test('an iron door is one consumed item and two received matching cells', async () => {
  const f = fixture('minecraft:iron_door'), upper = { ...f.target, y: 66 }
  const properties = { 'minecraft:cardinal_direction': 'north', upper_block_bit: false, door_hinge_bit: false, open_bit: false }
  const options = { ...f.options, expectedProperties: properties, extraCells: [{ position: upper, expectedBlock: 'minecraft:iron_door', properties: { ...properties, upper_block_bit: true } }] }
  const pending = f.interactions.placeHouseBlock(options); f.sent(); f.raw[0].count--; f.inventory()
  f.receive(f.target, block('iron_door', properties))
  assert.equal(f.interactions.snapshot().pendingOperation, 'place', 'the top half cannot be inferred from the lower one')
  f.receive(upper, block('iron_door', { ...properties, upper_block_bit: true, door_hinge_bit: true }))
  assert.equal(f.interactions.snapshot().pendingOperation, 'place', 'the wrong hinge cannot satisfy the plan')
  f.receive(upper, block('iron_door', { ...properties, upper_block_bit: true }))
  assert.equal((await pending).phase, 'completed')
})

test('a held spruce door fills a blueprint door of any wood: its upper half takes the held wood', async () => {
  const f = fixture('minecraft:spruce_door'), upper = { ...f.target, y: 66 }
  const properties = { 'minecraft:cardinal_direction': 'north', upper_block_bit: false, door_hinge_bit: false, open_bit: false }
  const options = { ...f.options, expectedProperties: properties, extraCells: [{ position: upper, expectedBlock: 'minecraft:wooden_door', properties: { ...properties, upper_block_bit: true } }] }
  assert.equal(f.interactions.previewHouseBlock(options).ready, true)
  assert.equal(f.interactions.previewHouseBlock({ ...options, extraCells: [{ ...options.extraCells[0], expectedBlock: 'minecraft:iron_door' }] }).ready, false, 'an iron door half is no wood door')
  const pending = f.interactions.placeHouseBlock(options); f.sent(); f.raw[0].count--; f.inventory()
  f.receive(f.target, block('spruce_door', properties))
  f.receive(upper, block('spruce_door', { ...properties, upper_block_bit: true }))
  assert.equal((await pending).phase, 'completed')
})

test('floor-face click coordinates retain the requested door hinge side', () => {
  const { houseClickGeometry } = require('../src/actions/house-placement')
  const low = houseClickGeometry({ x: 15, y: 0, z: 13 }, 1, null, null, 0.5, 0.15)
  const high = houseClickGeometry({ x: 15, y: 0, z: 13 }, 1, null, null, 0.5, 0.85)
  assert.deepEqual(low.point, { x: 15.5, y: 1, z: 13.15 })
  assert.deepEqual(high.point, { x: 15.5, y: 1, z: 13.85 })
})

test('an upper chest clicks the real lower chest top instead of an imaginary full-cube surface', async () => {
  const f = fixture('minecraft:chest'), clicked = { ...f.target, y: f.target.y - 1 }, expectedProperties = { 'minecraft:cardinal_direction': 'north' }
  f.receive(clicked, block('chest', expectedProperties))
  const options = { ...f.options, clicked, face: 1, expectedProperties, holdSneak: true }
  assert.equal(f.interactions.previewHouseBlock(options).ready, false)
  options.clickHeight = 0.95
  assert.equal(f.interactions.previewHouseBlock(options).ready, true)
  const placed = f.interactions.placeHouseBlock(options); f.sent(); f.raw[0].count--; f.inventory(); f.receive(f.target, block('chest', expectedProperties))
  assert.equal((await placed).phase, 'completed')
  assert.equal(f.transactions.length, 1)
})

test('waterlogging requires a fresh water layer and bucket conversion; sending alone cannot complete', async () => {
  const f = fixture('minecraft:water_bucket', 1), dry = block('cobblestone_slab', { 'minecraft:vertical_half': 'top' })
  f.receive(f.target, dry)
  const options = { action: 'waterlog', position: f.target, slot: 0 }
  assert.equal(f.interactions.previewWaterguardUse(options).ready, true)
  const pending = f.interactions.useWaterguardBlock(options); f.sent()
  assert.equal(f.interactions.snapshot().pendingOperation, 'waterguard_use')
  assert.equal(f.transactions[0].value.actions.length, 0, 'bucket use is a normal item use, not a fabricated block placement')
  f.receive(f.target, { ...dry, extra: [{ name: 'minecraft:water', properties: { liquid_depth: 0 } }] }, 1)
  assert.equal(f.interactions.snapshot().pendingOperation, 'waterguard_use', 'water alone is not source consumption')
  f.putItem(0, 'minecraft:bucket', 1, 105); f.inventory()
  const result = await pending
  assert.equal(result.confirmedBy, 'server_block_and_bucket_conversion')
  assert.equal(result.serverConfirmed, true)
  assert.equal(f.transactions.length, 1)
})

test('a changed block shape or flowing water cannot confirm watering even with a bucket receipt', async () => {
  const f = fixture('minecraft:water_bucket', 1), dry = block('cobblestone_slab', { 'minecraft:vertical_half': 'top' })
  f.receive(f.target, dry)
  const pending = f.interactions.useWaterguardBlock({ action: 'waterlog', position: f.target, slot: 0 }); f.sent()
  f.putItem(0, 'minecraft:bucket', 1, 105); f.inventory()
  f.receive(f.target, block('cobblestone_slab', { 'minecraft:vertical_half': 'bottom' }, [{ name: 'minecraft:water', properties: { liquid_depth: 0 } }]), 1)
  assert.equal(f.interactions.snapshot().pendingOperation, 'waterguard_use')
  f.receive(f.target, { ...dry, extra: [{ name: 'minecraft:water', properties: { liquid_depth: 2 } }] }, 1)
  assert.equal(f.interactions.snapshot().pendingOperation, 'waterguard_use')
  f.interactions.cancel('wrong water state')
  await assert.rejects(pending, error => error.details.interactionFailure.wireSent && !error.details.interactionFailure.notSent)
  assert.equal(f.uncertainties.length, 1)
})

test('filling from an infinite received source uses the real inventory conversion even when the source stays water', async () => {
  const f = fixture('minecraft:bucket', 1)
  f.receive(f.target, block('water', { liquid_depth: 0 }))
  const pending = f.interactions.useWaterguardBlock({ action: 'refill', position: f.target, slot: 0 }); f.sent()
  f.putItem(0, 'minecraft:water_bucket', 1, 114); f.inventory()
  assert.equal((await pending).operation, 'refill')
  assert.equal(f.transactions.length, 1)
  f.putItem(0, 'minecraft:bucket', 1, 115); f.receive(f.target, block('water', { liquid_depth: 3 }))
  assert.equal(f.interactions.previewWaterguardUse({ action: 'refill', position: f.target, slot: 0 }).ready, false)
})

test('button and hatch uses await the received state and an already-pressed button sends no second click', async () => {
  const f = fixture(null, 0), button = block('stone_button', { facing_direction: 2, button_pressed_bit: false })
  f.receive(f.target, button)
  const options = { action: 'toggle', position: f.target, open: true }
  const pending = f.interactions.useWaterguardBlock(options); f.sent()
  assert.equal(f.interactions.snapshot().pendingOperation, 'waterguard_use')
  f.receive(f.target, block('stone_button', { facing_direction: 2, button_pressed_bit: true }))
  assert.equal((await pending).confirmedBy, 'server_block_state')
  assert.equal((await f.interactions.useWaterguardBlock(options)).confirmedBy, 'received_existing_state')
  assert.equal(f.transactions.length, 1)
  f.receive(f.target, block('trapdoor', { direction: 3, open_bit: true, upside_down_bit: true }))
  const closing = f.interactions.useWaterguardBlock({ action: 'toggle', position: f.target, open: false }); f.sent()
  f.receive(f.target, block('trapdoor', { direction: 3, open_bit: false, upside_down_bit: true }))
  assert.equal((await closing).phase, 'completed')
})

test('mechanisms refuse direct iron-door clicks and block/bucket items that could trigger unintended use', () => {
  const f = fixture('minecraft:cobblestone')
  f.receive(f.target, block('stone_button', { facing_direction: 2, button_pressed_bit: false }))
  assert.equal(f.interactions.previewWaterguardUse({ action: 'toggle', position: f.target }).ready, false)
  f.putItem(0, null); f.receive(f.target, block('iron_door'))
  assert.equal(f.interactions.previewWaterguardUse({ action: 'toggle', position: f.target, open: true }).ready, false)
})

test('received slab geometry targets the real lower-slab top and refuses incomplete states', () => {
  const f = fixture('minecraft:water_bucket', 1)
  f.state.position = { x: 0.5, y: 67.62, z: 0.5 }
  const lower = block('cobblestone_slab', { 'minecraft:vertical_half': 'bottom' })
  f.receive(f.target, lower)
  const face = visibleWaterguardFace({ eye: f.state.position, target: f.target, block: lower, getBlock: f.world.getBlock })
  assert.equal(face.clickPos.y, 0.5)
  assert.equal(visibleWaterguardFace({ eye: f.state.position, target: f.target, block: { ...lower, properties: {} }, getBlock: f.world.getBlock }), null)
})

test('a new life cancels a sent bucket use and later receipts cannot resurrect it', async () => {
  const f = fixture('minecraft:water_bucket', 1), dry = block('cobblestone_slab', { 'minecraft:vertical_half': 'top' })
  f.receive(f.target, dry)
  const pending = f.interactions.useWaterguardBlock({ action: 'waterlog', position: f.target, slot: 0 }); f.sent()
  f.state.lifecycle.deathId++
  f.receive(f.target, { ...dry, extra: [{ name: 'minecraft:water', properties: { liquid_depth: 0 } }] }, 1)
  await assert.rejects(pending, error => error.code === 'INTERACTION_SCOPE_CHANGED')
  f.putItem(0, 'minecraft:bucket', 1, 105); f.inventory()
  assert.equal(f.interactions.snapshot().lastResult.phase, 'failed')
  assert.equal(f.transactions.length, 1)
})

test('the real interactions packet entry point keeps only reciprocal received chest pairs across behavior reload', () => {
  const f = fixture(), a = f.target, b = { ...a, x: 1 }
  f.receive(a, block('chest')); f.receive(b, block('chest'))
  const entity = (at, mate) => ({ position: at, nbt: { type: 'compound', value: { id: { type: 'string', value: 'Chest' }, x: { type: 'int', value: at.x }, y: { type: 'int', value: at.y }, z: { type: 'int', value: at.z }, pairx: { type: 'int', value: mate.x }, pairz: { type: 'int', value: mate.z } } } })
  f.interactions.applyPacket('block_entity_data', entity(a, b))
  assert.equal(f.interactions.chestPair(a), null)
  f.interactions.applyPacket('block_entity_data', entity(b, a))
  assert.deepEqual(f.interactions.chestPair(a), b)
  assert.deepEqual(f.reload().chestPair(a), b)
  f.state.connectionId = 'two'
  assert.equal(f.interactions.chestPair(a), null)
})

test('initial and reconnect subchunks restore chest pairs before spawned while wrong-dimension chunks are ignored', () => {
  const f = fixture(), a = f.target, b = { ...a, x: 1 }, nbt = require('prismarine-nbt')
  f.receive(a, block('chest')); f.receive(b, block('chest'))
  const tag = (at, mate) => ({ type: 'compound', name: '', value: { id: { type: 'string', value: 'Chest' }, x: { type: 'int', value: at.x }, y: { type: 'int', value: at.y }, z: { type: 'int', value: at.z }, pairx: { type: 'int', value: mate.x }, pairz: { type: 'int', value: mate.z } } })
  const packet = { dimension: 0, cache_enabled: false, origin: { x: 0, y: 4, z: 0 }, entries: [{ dx: 0, dy: 0, dz: 0, result: 'success', payload: Buffer.concat([Buffer.from([9, 1, 4, 1, 0]), nbt.writeUncompressed(tag(a, b), 'littleVarint'), nbt.writeUncompressed(tag(b, a), 'littleVarint')]) }] }
  f.state.phase = 'joined'
  f.interactions.applyPacket('subchunk', packet)
  assert.deepEqual(f.interactions.chestPair(a), b)
  f.interactions.applyPacket('subchunk', { ...packet, dimension: 1, entries: [{ ...packet.entries[0], payload: Buffer.from([9, 1, 4, 1, 0]) }] })
  assert.deepEqual(f.interactions.chestPair(a), b)
  f.state.connectionId = 'new-session'
  assert.equal(f.interactions.chestPair(a), null)
  f.interactions.applyPacket('subchunk', packet)
  assert.deepEqual(f.interactions.chestPair(a), b)
})

test('sight crosses only the received empty part of an open hatch and still blocks its plate or unknown state', () => {
  const { interactionSightError } = require('../src/actions/interaction-sight')
  const at = { x: 0, y: 0, z: 0 }, target = { x: 0, y: 2, z: 0 }, eye = { x: 0.5, y: -0.5, z: 0.5 }, point = { x: 0.5, y: 2, z: 0.5 }
  let hatch = block('trapdoor', { direction: 1, open_bit: 1, upside_down_bit: 0 })
  const read = p => p.x === at.x && p.y === at.y && p.z === at.z ? hatch : block('air')
  assert.equal(interactionSightError(read, eye, point, target), null)
  assert.match(interactionSightError(read, { x: -0.5, y: 0.5, z: 0.5 }, { x: 2, y: 0.5, z: 0.5 }, { x: 2, y: 0, z: 0 }), /視線/)
  hatch = block('trapdoor', { direction: 1, open_bit: 0, upside_down_bit: 0 })
  assert.match(interactionSightError(read, eye, point, target), /視線/)
  hatch = { ...hatch, properties: {} }
  assert.match(interactionSightError(read, eye, point, target), /視線/)
})

test('a wooden button put back by the outer door is pressed like the stone one (live 2026-12-07 23:53 JST)', async () => {
  const f = fixture(null, 0)
  f.receive(f.target, block('wooden_button', { facing_direction: 2, button_pressed_bit: false }))
  const options = { action: 'toggle', position: f.target, open: true }
  const preview = f.interactions.previewWaterguardUse({ ...options, slot: 0 })
  assert.equal(preview.ready, true, JSON.stringify(preview.errors))
  const pending = f.interactions.useWaterguardBlock(options); f.sent()
  f.receive(f.target, block('wooden_button', { facing_direction: 2, button_pressed_bit: true }))
  assert.equal((await pending).confirmedBy, 'server_block_state')
})
