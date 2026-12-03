'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const registry = require('prismarine-registry')('bedrock_1.26.60')
const model = require('../src/modes/house/waterguard-blueprint')
const { propertiesFor, matchesCell, waterState } = require('../src/modes/house/waterguard-state')

const ORIGIN = { x: 100, y: 64, z: -200, blueprint: model.ID, rotation: 0 }
const key = p => `${p.x},${p.y},${p.z}`
const props = state => Object.fromEntries(Object.entries(state.states).map(([k, v]) => [k, v.value]))
const states = new Map()
for (const state of registry.blockStates) {
  if (!states.has(state.name)) states.set(state.name, [])
  states.get(state.name).push(state)
}
function received (name, wanted = {}, extra = []) {
  const short = name.replace(/^minecraft:/, '')
  const state = states.get(short)?.find(s => Object.entries(wanted).every(([k, v]) => props(s)[k] === v))
  assert.ok(state, `Real Bedrock state exists: ${short} ${JSON.stringify(wanted)}`)
  return { known: true, name: `minecraft:${short}`, properties: props(state), boundingBox: registry.blocksByName[short].boundingBox, extra }
}
function world (origin = ORIGIN) {
  const p = model.plan(origin), placed = new Map(), floor = new Set(p.floor.map(s => key(s.position)))
  const air = received('air'), ground = received('stone')
  const getBlock = (x, y, z) => placed.get(key({ x, y, z })) ?? (y < origin.y || y === origin.y && !floor.has(key({ x, y, z })) ? ground : air)
  const put = step => {
    if (step.kind === 'place') for (const cell of step.expectedCells) placed.set(key(cell.position), received(cell.nativeItem, propertiesFor(cell, { open: false })))
    else if (step.kind === 'waterlog') placed.get(key(step.position)).extra = [received('water', { liquid_depth: 0 })]
    else placed.get(key(step.position)).properties.open_bit = Number(step.open)
  }
  return { p, placed, getBlock, put }
}

test('the exported 1379 cells form 1376 item placements, 613 water operations and 11 trapdoor configurations', () => {
  const p = model.plan(ORIGIN)
  assert.equal(p.cells.length, 1379)
  assert.equal(p.placements.length, 1376)
  assert.equal(p.waterlogging.length, 613)
  assert.equal(p.toggles.length, 11)
  assert.equal(p.steps.length, 2000)
  const created = p.placements.flatMap(s => s.expectedCells.map(c => c.id))
  assert.equal(new Set(created).size, 1379)
  assert.deepEqual([...created].sort(), model.BLUEPRINT.placements.map(p => p.id).sort())
  assert.equal(p.byId.get('bed-foot').cells.length, 2)
  assert.equal(p.byId.has('bed-head'), false)
  for (const door of ['inner-door', 'outer-door']) {
    assert.equal(p.byId.get(`${door}-lower`).cells.length, 2)
    assert.equal(p.byId.has(`${door}-upper`), false)
  }
  const quantities = p.placements.reduce((out, s) => (out[s.item] = (out[s.item] ?? 0) + 1, out), {})
  assert.deepEqual(quantities, { cobblestone_slab: 730, cobblestone_wall: 18, cobblestone_stairs: 177, cobblestone: 337, chest: 60, ladder: 5, furnace: 3, crafting_table: 1, bed: 1, iron_door: 2, torch: 27, stone_button: 4, wooden_trapdoor: 11 })
})

test('native item names and every property combination are present in the pinned Bedrock registry', () => {
  for (const rotation of [0, 90, 180, 270]) {
    const p = model.plan({ ...ORIGIN, rotation })
    const seen = new Set()
    for (const cell of p.cells) {
      assert.ok(registry.itemsByName[cell.nativeItem.replace('minecraft:', '')])
      const fingerprint = `${cell.nativeItem}:${JSON.stringify(propertiesFor(cell))}`
      if (seen.has(fingerprint)) continue
      seen.add(fingerprint)
      received(cell.nativeItem, propertiesFor(cell))
    }
    assert.equal(p.placements.find(s => s.item === 'cobblestone_stairs').nativeItem, 'minecraft:stone_stairs')
    assert.equal(p.placements.find(s => s.item === 'wooden_trapdoor').nativeItem, 'minecraft:trapdoor')
  }
})

test('Bedrock native direction exceptions are not mistaken for Java/facing-direction states', () => {
  const p = model.plan(ORIGIN), cell = id => p.byId.get(id).expectedCells[0]
  // A door is asked for by its facing and part; the hinge is the server's choice (test/waterguard-door-hinge.test.js).
  assert.deepEqual(propertiesFor(cell('inner-door-lower')), { 'minecraft:cardinal_direction': 'east', upper_block_bit: 0, open_bit: 0 })
  assert.deepEqual(propertiesFor(cell('outer-door-lower')), { 'minecraft:cardinal_direction': 'north', upper_block_bit: 0, open_bit: 0 })
  assert.deepEqual(propertiesFor(cell('torch-6')), { torch_facing_direction: 'west' })
  assert.deepEqual(propertiesFor(cell('ladder-1')), { facing_direction: 4 })
  assert.deepEqual(propertiesFor(cell('bed-foot')), { direction: 1, head_piece_bit: 0, occupied_bit: 0 })
  assert.equal(matchesCell(cell('inner-door-lower'), received('iron_door', { 'minecraft:cardinal_direction': 'north', upper_block_bit: 0, door_hinge_bit: 0, open_bit: 0 })), false)
  assert.equal(matchesCell(cell('torch-6'), received('torch', { torch_facing_direction: 'east' })), false)
})

test('stair high sides and opened trapdoor planes agree with independent registry collision boxes', () => {
  const p = model.plan(ORIGIN)
  for (const side of ['north', 'south', 'east', 'west']) {
    for (const [shape, nativeName] of [['stairs', 'stone_stairs'], ['trapdoor', 'trapdoor']]) {
      const cell = p.cells.find(c => c.shape === shape && (shape === 'stairs' ? c.state.high_side === side : c.state.hinge_side === side && c.state.open))
      const wanted = propertiesFor(cell), definition = registry.blocksByName[nativeName]
      const id = registry.blockStates.findIndex(s => s.name === nativeName && Object.entries(wanted).every(([k, v]) => props(s)[k] === v))
      const boxes = registry.blockCollisionShapes.shapes[registry.blockCollisionShapes.blocks[nativeName][id - definition.minStateId]]
      const box = shape === 'stairs' ? boxes.find(b => b[1] === 0.5) : boxes[0]
      assert.ok(box)
      if (side === 'north') assert.ok(box[2] === 0 && box[5] <= 0.5)
      if (side === 'south') assert.ok(box[2] >= 0.5 && box[5] === 1)
      if (side === 'west') assert.ok(box[0] === 0 && box[3] <= 0.5)
      if (side === 'east') assert.ok(box[0] >= 0.5 && box[3] === 1)
    }
  }
})

test('orientation, halves, both assembly cells, and source-water receipt are independently required', () => {
  const p = model.plan(ORIGIN), slab = p.byId.get('upper_slab-2-0-2').expectedCells[0]
  const source = [received('water', { liquid_depth: 0 })]
  assert.equal(matchesCell(slab, received('cobblestone_slab', { 'minecraft:vertical_half': 'top' }, source)), true)
  assert.equal(matchesCell(slab, received('cobblestone_slab', { 'minecraft:vertical_half': 'bottom' }, source)), false)
  assert.equal(matchesCell(slab, received('cobblestone_slab', { 'minecraft:vertical_half': 'top' })), false)
  assert.equal(matchesCell(slab, received('cobblestone_slab', { 'minecraft:vertical_half': 'top' }), { ignoreWater: true }), true)
  assert.equal(matchesCell(slab, received('cobblestone_slab', { 'minecraft:vertical_half': 'top' }, [received('water', { liquid_depth: 8 })])), false)
  assert.equal(matchesCell(slab, { ...received('cobblestone_slab', { 'minecraft:vertical_half': 'top' }, source), known: false }), false)
  assert.equal(matchesCell(slab, { ...received('cobblestone_slab', { 'minecraft:vertical_half': 'top' }), properties: { 'minecraft:vertical_half': 'top', waterlogged: true }, extra: undefined }), false)
  assert.equal(waterState({ known: true, extra: [{ known: false, name: 'minecraft:water', properties: { liquid_depth: 0 } }] }), 'unknown')
  const w = world()
  const bed = p.byId.get('bed-foot'); w.put(bed)
  assert.equal(model.standing(bed, w.getBlock), true)
  w.placed.delete(key(bed.head))
  assert.equal(model.standing(bed, w.getBlock), false)
})

test('topological ordering fills covered floors and roofs first and starts upper deck from an actual side support', () => {
  const p = model.plan(ORIGIN), order = new Map(p.steps.map((s, i) => [s.id, i]))
  for (const step of p.steps) for (const dependency of step.dependencies) assert.ok(order.get(dependency) < order.get(step.id), `${dependency} before ${step.id}`)
  const lastFloor = Math.max(...p.floor.map(s => order.get(s.id)))
  for (const step of p.waterlogging.filter(s => s.group === 'floor_and_bridge')) assert.ok(order.get(step.id) > lastFloor)
  assert.equal(order.has('water:upper_slab-9-0-10'), false, 'the bed stays on its dry starter plinth')
  assert.ok(order.get('upper_slab-9-0-10') < order.get('bed-foot'))
  const firstDeck = p.steps.find(s => s.component === 'rooftop.deck')
  assert.deepEqual(firstDeck.preferredSupport.position, model.transform([15, 5, 9], ORIGIN))
  assert.ok(order.get('cobblestone-15-5-9') < order.get(firstDeck.id))
  assert.ok(order.get('roof-hatch') < order.get(firstDeck.id))
  assert.equal(p.byId.get('roof-hatch').look, 'east')
  for (const step of p.placements.filter(s => s.expectedCells[0].shape === 'trapdoor')) assert.equal(step.look, step.expectedCells[0].state.hinge_side)
  for (const step of p.placements.filter(s => s.component === 'rooftop.deck')) {
    const wetRoof = `water:lower_slab-${step.local.x}-4-${step.local.z}`
    if (order.has(wetRoof)) assert.ok(order.get(wetRoof) < order.get(step.id))
  }
  for (const [x, closureId] of [[10, 'stairs-10-3-13'], [11, 'cobblestone-11-3-13'], [15, 'cobblestone-15-3-13']]) {
    assert.ok(order.get(`water:stairs-${x}-3-12`) < order.get(closureId), `water:stairs-${x}-3-12 must precede ${closureId}`)
  }
})

test('all 2000 operations can progress from received foundation without cyclic water/roof prerequisites', () => {
  const w = world()
  for (const step of w.p.steps) {
    assert.equal(model.ready(step, w.getBlock), true, `ready from previous receipts: ${step.id}`)
    w.put(step)
    assert.equal(model.standing(step, w.getBlock), true, `observed operation: ${step.id}`)
  }
  const inspected = model.inspect(w.getBlock, ORIGIN)
  assert.equal(inspected.placed, 1376)
  assert.equal(inspected.waterlogged, 613)
  assert.equal(inspected.geometryComplete, true)
  assert.equal(inspected.containerVerificationRequired, true)
  assert.equal(model.remaining(w.getBlock, ORIGIN).length, 0)
  const door = w.p.byId.get('outer-door-lower')
  for (const at of door.cells) w.placed.get(key(at)).properties.open_bit = 1
  assert.equal(model.standing(door, w.getBlock), true, 'an operated door is not missing construction')
  assert.equal(model.inspect(w.getBlock, ORIGIN).geometryComplete, false, 'normal closed state is still required by final inspection')
})

test('unknown drainage, unsupported floor and a wet ladder shaft block water operations', () => {
  const w = world()
  for (const step of w.p.floor) w.put(step)
  const fill = w.p.byId.get('water:upper_slab-0-0-0')
  assert.equal(model.ready(fill, w.getBlock), true)
  const boundary = model.transform([-1, 0, 0], ORIGIN)
  w.placed.set(key(boundary), { known: false })
  assert.equal(model.ready(fill, w.getBlock), false)
  w.placed.delete(key(boundary))
  const below = { ...fill.position, y: fill.position.y - 1 }
  // A hole under the slab that goes on down is no floor; one cell closed on every side and below holds the drip
  // (sealedPocket, test/waterguard-floor-pocket.test.js).
  const deeper = Array.from({ length: 10 }, (_, depth) => ({ ...below, y: below.y - depth }))
  for (const at of deeper) w.placed.set(key(at), received('air'))
  assert.equal(model.ready(fill, w.getBlock), false)
  for (const at of deeper) w.placed.delete(key(at))
  w.placed.set(key(below), received('air'))
  assert.equal(model.ready(fill, w.getBlock), true)
  w.placed.delete(key(below))
  for (const step of w.p.steps) w.put(step)
  const roof = w.p.waterlogging.find(s => s.group === 'defensive_roof')
  assert.equal(model.ready(roof, w.getBlock), true)
  const ladder = model.transform([14, 3, 9], ORIGIN)
  w.placed.get(key(ladder)).extra = [received('water', { liquid_depth: 0 })]
  assert.equal(model.ready(roof, w.getBlock), false)
})

test('explicit pairs and rotations keep coordinates, supports, front faces and assembly identity together', () => {
  const origin = { ...ORIGIN, rotation: 90 }, p = model.plan(origin)
  assert.equal(model.isWaterguardOrigin(origin), true)
  assert.equal(model.isWaterguardOrigin({ ...origin, blueprint: undefined }), false)
  assert.deepEqual(p.byId.get('inner-door-lower').position, { x: 89, y: 65, z: -187 })
  assert.equal(p.byId.get('inner-door-lower').look, 'east')
  assert.equal(propertiesFor(p.byId.get('inner-door-lower').expectedCells[0])['minecraft:cardinal_direction'], 'south')
  assert.equal(propertiesFor(p.byId.get('ladder-1').expectedCells[0]).facing_direction, 2)
  assert.equal(p.chestPairs.length, 30)
  assert.equal(new Set(p.chestPairs.flatMap(pair => pair.map(s => s.id))).size, 60)
  for (const pair of p.chestPairs) {
    assert.equal(pair.slotCount, 54)
    assert.equal(pair[0].assemblyId, pair.id)
    assert.equal(pair[1].assemblyId, pair.id)
    assert.deepEqual(pair[0].pairedPosition, pair[1].position)
    assert.deepEqual(pair[1].pairedPosition, pair[0].position)
    assert.equal(pair[0].look, 'east')
  }
  assert.throws(() => model.plan({ ...ORIGIN, rotation: 45 }), /rotation/)
  assert.throws(() => model.transform([0, 0, 0], { x: 0.5, y: 0, z: 0 }), /integer/)
})
