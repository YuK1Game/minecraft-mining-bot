'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const starter = require('../src/modes/house/waterguard-starter-blueprint')
const final = require('../src/modes/house/waterguard-blueprint')
const { received, key } = require('./helpers/waterguard-world')
const { placementClicks, nearbyStands, canPlaceFrom, standable, eyeAt } = require('../src/modes/house/waterguard-placement-plan')
const { useVisible } = require('../src/modes/house/waterguard-place')
const { interactionSightError } = require('../src/actions/interaction-sight')
const { stages } = require('../src/modes/house/waterguard-stages')
const { createNavigator } = require('../src/movement/navigation')

const origin = { x: 0, y: 64, z: 0, rotation: 0, blueprint: final.ID, constructionStage: 'starter' }
function world () {
  const blocks = new Map(), air = received('air'), ground = received('stone')
  const read = (x, y, z) => blocks.get(`${x},${y},${z}`) ?? (y < origin.y ? ground : air)
  const put = (at, block) => blocks.set(key(at), { ...block, runtimeId: 190000 })
  for (let x = -1; x <= 18; x++) for (let z = -1; z <= 17; z++) if (x === -1 || x === 18 || z === -1 || z === 17) put({ x, y: origin.y, z }, ground)
  const apply = step => {
    for (const cell of step.expectedCells) {
      if (step.kind === 'place') {
        const properties = final.propertiesFor(cell, { open: false })
        if (cell.shape === 'wall') properties.wall_post_bit = 1
        put(cell.position, received(cell.nativeItem, properties))
      } else {
        const block = read(cell.position.x, cell.position.y, cell.position.z)
        put(cell.position, step.kind === 'waterlog' ? { ...block, extra: [received('water', { liquid_depth: 0 })] } : { ...block, properties: { ...block.properties, open_bit: Number(step.open) } })
      }
    }
  }
  return { read, put, apply, blocks, air }
}

test('the complete starter needs no iron or water and keeps all nine equipment items at their final coordinates', () => {
  const p = starter.plan(origin), q = final.plan(origin)
  assert.equal(p.steps.length, 233)
  assert.equal(p.cells.length, 235)
  assert.ok(p.steps.every(s => s.kind === 'place' && !/iron|bucket/.test(s.item)))
  assert.ok(p.cells.every(c => c.state.waterlogged !== true))
  assert.equal(p.chestPairs.length, 2)
  const equipment = p.placements.filter(s => ['furniture', 'storage'].includes(s.component))
  assert.equal(equipment.length, 9)
  for (const s of equipment) {
    assert.deepEqual(s.position, q.byId.get(s.id).position)
    assert.equal(s.temporary, false)
    for (const cell of s.expectedCells) {
      const floor = p.floor.find(f => f.local.x === cell.local.x && f.local.z === cell.local.z)
      assert.equal(floor.item, 'cobblestone')
      assert.equal(q.byId.has(`water:${floor.id}`), false)
    }
  }
  const counts = p.placements.reduce((out, s) => (out[s.item] = (out[s.item] ?? 0) + 1, out), {})
  assert.deepEqual(counts, { cobblestone_slab: 113, cobblestone: 107, furnace: 3, crafting_table: 1, bed: 1, chest: 4, wooden_door: 1, torch: 3 })
  assert.equal(counts.cobblestone + Math.ceil(counts.cobblestone_slab / 6) * 3 + counts.furnace * 8, starter.BLUEPRINT.material_bill.raw_resources.cobblestone)
  assert.equal(p.floor.length, 66)
  assert.equal(p.temporarySteps.length, 114)
  assert.ok(p.temporarySteps.every(s => !['furniture', 'storage', 'floor'].includes(s.component)))
})

test('starter coordinates, door halves, pair identity and actual staircase rises rotate together', () => {
  for (const rotation of [0, 90, 180, 270]) {
    const p = starter.plan({ ...origin, rotation })
    assert.equal(starter.isStarter(p.origin), true)
    assert.equal(final.plan(p.origin).origin.constructionStage, undefined, 'the final plan cache never inherits the home stage')
    const door = p.byId.get('starter-door-lower')
    assert.equal(door.cells.length, 2)
    assert.equal(door.expectedCells[0].state.closed_plane_side, final.direction('east', rotation))
    for (const pair of p.chestPairs) {
      assert.equal(pair.slotCount, 54)
      assert.deepEqual(pair[0].pairedPosition, pair[1].position)
      assert.deepEqual(pair[1].pairedPosition, pair[0].position)
    }
  }
  const w = world(), p = starter.plan(origin)
  for (const s of p.steps) w.apply(s)
  const path = starter.BLUEPRINT.access.construction_stairs.path
  for (let i = 0; i < path.length; i++) {
    const [x, y, z] = path[i]
    assert.equal(standable(w.read, { x, y: origin.y + y, z }), true, `received step ${i}`)
    if (i) {
      assert.ok(y - path[i - 1][1] <= 1)
      assert.equal(Math.abs(x - path[i - 1][0]) + Math.abs(z - path[i - 1][2]), 1)
    }
  }
})

test('legacy dry and source-water upper supports are retained without iron, while unsafe or incorrect supports never satisfy the plinth', () => {
  const q = final.plan(origin), plinth = q.byId.get('upper_slab-8-0-10'), cell = plinth.expectedCells[0]
  const wet = [received('water', { liquid_depth: 0 })]
  assert.equal(final.matchesCell(cell, received('cobblestone')), true)
  assert.equal(final.matchesCell(cell, received('cobblestone_slab', { 'minecraft:vertical_half': 'top' }, wet)), true)
  assert.equal(final.matchesCell(cell, received('cobblestone_slab', { 'minecraft:vertical_half': 'top' })), true)
  for (const invalid of [received('cobblestone_slab', { 'minecraft:vertical_half': 'bottom' }), received('cobblestone_slab', { 'minecraft:vertical_half': 'bottom' }, wet), received('cobblestone_slab', { 'minecraft:vertical_half': 'top' }, [received('water', { liquid_depth: 1 })]), { known: false }]) {
    assert.equal(final.matchesCell(cell, invalid, { ignoreWater: true }), false)
  }
  assert.equal(final.isCompatibleHash('eb7de899a74bee2bf05a41cf31b53fd5e45fef1c3059df361ea57676ab977a9c'), true)
  assert.equal(final.isCompatibleHash('unrelated-blueprint'), false)
  const retained = starter.plan(origin).byId.get('upper_slab-7-0-9').expectedCells[0]
  assert.equal(final.matchesCell(retained, received('cobblestone_slab', { 'minecraft:vertical_half': 'top' }, wet)), true)
  assert.equal(final.matchesCell(retained, received('cobblestone_slab', { 'minecraft:vertical_half': 'top' }, [received('water', { liquid_depth: 1 })])), false)
})

test('starter and expansion operations keep real click faces while equipment and its support remain untouched', () => {
  const w = world(), p = starter.plan(origin), q = final.plan(origin), failures = []
  const from = { x: 13.5, y: 65, z: 9.5 }
  const check = step => {
    if (final.standing(step, w.read)) return
    const stands = nearbyStands(w.read, step.position, from), clicks = step.kind === 'place' ? placementClicks(step, w.read) : []
    const visible = step.kind === 'place' ? clicks.some(click => stands.some(feet => canPlaceFrom(step, click, feet, w.read))) : stands.some(feet => useVisible(step.kind, step.position, feet, w.read))
    if (!visible) failures.push({ id: step.id, kind: step.kind, position: step.local, stands: stands.length, faces: clicks.map(c => c.face) })
  }
  for (const step of p.steps) {
    assert.equal(final.ready(step, w.read, { prepared: p }), true, step.id)
    check(step); w.apply(step)
  }
  assert.equal(starter.inspect(w.read, origin).geometryComplete, true)
  const retained = p.retainedSteps.flatMap(s => s.cells).map(at => [key(at), w.read(at.x, at.y, at.z)])
  // The runtime checks ownership/materials and prevents mining departure
  // around this transaction; this geometry test checks its retained cells.
  // Finish the entire flat floor before exposing/filling any floor water.
  for (const step of q.floor) if (!final.standing(step, w.read)) {
    assert.equal(final.ready(step, w.read, { prepared: q }), true, step.id)
    check(step); w.apply(step)
  }
  const state = { origin, starter: { ready: true, owned: p.temporarySteps.map(s => s.id), upgrade: { started: true } } }
  const remove = step => {
    const at = step.position, point = { x: at.x + 0.5, y: at.y + 0.5, z: at.z + 0.5 }
    const clear = feet => !interactionSightError(p => w.read(p.x, p.y, p.z), eyeAt(feet), point, at) &&
      !step.cells.some(p => Math.floor(feet.x) === p.x && Math.floor(feet.z) === p.z && feet.y >= p.y && feet.y <= p.y + 2) &&
      (step.component !== 'starter.scaffold' || feet.y <= origin.y + 1)
    assert.ok(nearbyStands(w.read, at, from).some(clear), `received safe removal face: ${step.id}`)
    for (const at of step.cells) w.put(at, w.air)
  }
  const removals = stages(state, w.read).removals
  for (const step of removals.filter(s => s.component !== 'starter.scaffold')) remove(step)
  for (const [at, before] of retained) assert.deepEqual(w.blocks.get(at), before)
  const hatch = q.byId.get('roof-hatch'), landing = { x: 13.5, y: 70, z: 9.5 }
  for (const step of q.steps) {
    if (step.position.y >= origin.y + 5 && final.standing(hatch, w.read) && !standable(w.read, landing)) {
      const b = w.read(hatch.position.x, hatch.position.y, hatch.position.z)
      w.put(hatch.position, { ...b, properties: { ...b.properties, open_bit: 1 } })
    }
    if (!final.standing(step, w.read)) {
      assert.equal(final.ready(step, w.read, { prepared: q }), true, step.id)
      check(step); w.apply(step)
    }
    if (final.standing(hatch, w.read)) {
      const b = w.read(hatch.position.x, hatch.position.y, hatch.position.z)
      w.put(hatch.position, { ...b, properties: { ...b.properties, open_bit: 0 } })
    }
  }
  for (const step of removals.filter(s => s.component === 'starter.scaffold')) remove(step)
  assert.deepEqual(failures, [], JSON.stringify(failures.slice(0, 20)))
  assert.equal(final.inspect(w.read, origin).geometryComplete, true)
  for (const step of p.placements.filter(s => ['storage', 'furniture'].includes(s.component))) for (const at of step.cells) assert.deepEqual(w.blocks.get(key(at)), retained.find(([k]) => k === key(at))[1])
})

test('retained construction stairs provide an actual physics route to the third wall layer until the permanent ladder is available', () => {
  const w = world(), p = starter.plan(origin), q = final.plan(origin)
  for (const step of p.steps) w.apply(step)
  for (const step of q.floor) if (!final.standing(step, w.read)) w.apply(step)
  for (const step of p.earlyTemporarySteps) for (const at of step.cells) w.put(at, w.air)
  const next = q.byId.get('stairs-1-3-0')
  for (const step of q.steps) {
    if (step.id === next.id) break
    if (!final.standing(step, w.read)) w.apply(step)
  }
  const navigator = createNavigator({ world: { getBlock: w.read } })
  let from = { x: 13.5, y: 65, z: 9.5 }
  const route = [...starter.BLUEPRINT.access.construction_stairs.path, [2.5, 4.5, 7.5], [1.5, 3, 7.5], [1.5, 3, 1.5]]
  for (const [x, y, z] of route) {
    const target = { x, y: origin.y + y, z }
    const pose = navigator.physics.fromServer({ position: { ...from, y: from.y + 1.62 }, rotation: { yaw: 0, pitch: 0 }, gameMode: 'survival' })
    const plan = navigator.plan(pose, target, { maxDistance: 16 })
    assert.equal(plan.ready, true, `${JSON.stringify(target)}: ${plan.reason}`)
    const stepper = navigator.createStepper(plan, pose, { maxTicks: 800, sprint: false })
    let frame
    for (let i = 0; i < 800; i++) {
      frame = stepper.next()
      assert.equal(frame.predictedState.isInWater, false)
      if (frame.phase !== 'moving') break
    }
    assert.equal(frame.phase, 'awaiting_server_confirmation', `${JSON.stringify(target)}: ${frame.reason}`)
    assert.equal(frame.serverConfirmed, false, 'navigation prediction is separate from Realm position receipt')
    from = target
  }
  assert.ok(placementClicks(next, w.read).some(click => canPlaceFrom(next, click, from, w.read)))
  const firstCover = Math.min(...[12, 13, 14].map(x => q.steps.findIndex(s => s.id === `lower_slab-${x}-4-6`)))
  for (const step of q.constructionAccessSteps) assert.ok(q.steps.indexOf(step) < firstCover, `${step.id} precedes roofing over the retained stair`)
})
