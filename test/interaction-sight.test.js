'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { canSeePlacementFloor, interactionSightError } = require('../src/actions/interaction-sight')

const air = { known: true, name: 'minecraft:air', extra: [], boundingBox: 'empty' }
const dirt = { known: true, name: 'minecraft:dirt', extra: [], boundingBox: 'block' }
const unknown = { known: false }
const key = p => [p.x, p.y, p.z].join(',')
const eyeAt = stand => ({ x: stand.x + 0.5, y: stand.y + 1.62, z: stand.z + 0.5 })

test('storage:27 rejects the intermediate dirt and finds a clear floor from the next proposed stand', () => {
  // Received layout, chunk (-3,-13), layer 92. The planned eye and the
  // observed off-centre eye both send the first ray through (-45,92,-207).
  const first = { stand: { x: -44, y: 92, z: -207 }, target: { x: -46, y: 92, z: -207 } }
  const next = { stand: { x: -44, y: 92, z: -208 }, target: { x: -44, y: 92, z: -206 } }
  const cells = new Map([
    ['-44,93,-207', air], ['-45,93,-207', air], ['-45,92,-207', dirt], ['-46,92,-207', air], ['-46,91,-207', dirt],
    ['-44,93,-208', air], ['-44,92,-207', air], ['-44,92,-206', air], ['-44,91,-206', dirt]
  ])
  const read = p => cells.get(key(p)) ?? unknown
  const selected = [first, next].find(c => canSeePlacementFloor(read, eyeAt(c.stand), c.target))
  assert.equal(selected, next)
  assert.equal(canSeePlacementFloor(read, { x: -43.48893774568334, y: 93.62, z: -206.51927900752264 }, first.target), false)
  cells.delete('-44,92,-207')
  assert.equal(canSeePlacementFloor(read, eyeAt(next.stand), next.target), false)
})

test('candidate visibility follows exact interaction range, torch and extra-layer rules', () => {
  const eye = { x: 0.5, y: 93.62, z: 0.5 }, p = { x: 2, y: 92, z: 0 }
  const visibleWith = mid => canSeePlacementFloor(cell => cell.x === 1 ? mid : air, eye, p)
  const torch = { ...air, name: 'minecraft:torch' }
  assert.equal(visibleWith(torch), true)
  assert.equal(visibleWith({ ...torch, boundingBox: 'block' }), false)
  assert.equal(visibleWith({ ...air, extra: [{ name: 'minecraft:water' }] }), false)
  assert.equal(visibleWith({ ...air, name: 'minecraft:short_grass' }), false)
  assert.equal(canSeePlacementFloor(() => air, eye, { ...p, x: 5 }), false)
  const clicked = { x: 2, y: 91, z: 0 }
  const read = cell => key(cell) === key(clicked) ? dirt : air
  assert.equal(interactionSightError(read, eye, { x: 2.5, y: 91.5, z: 0.5 }, clicked), null)
})

// Live 2026-12-04 10:48 JST (.local/incidents/porch-door-1047-1100.log, porch-blocks-1100.json):
// standing in the outer iron door cell (15341,79..80,11519) with cardinal_direction=north, open_bit=0 (panel on the
// east edge x=15341.8125..15342), the eye at x=15341.4 is west of the panel and has clear sight to the west-side
// porch button at (15340,80,11519), while sight through the east panel remains blocked.
test('ownDoorRayClear uses the actual hinged door panel instead of the static registry box', () => {
  const lower = { known: true, name: 'minecraft:iron_door', extra: [], boundingBox: 'block', properties: { 'minecraft:cardinal_direction': 'north', open_bit: 0, upper_block_bit: 0, door_hinge_bit: 0 } }
  const upper = { known: true, name: 'minecraft:iron_door', extra: [], boundingBox: 'block', properties: { 'minecraft:cardinal_direction': 'north', open_bit: 0, upper_block_bit: 1, door_hinge_bit: 0 } }
  const button = { known: true, name: 'minecraft:stone_button', extra: [], boundingBox: 'empty', properties: { facing_direction: 3, button_pressed_bit: 0 } }
  const read = p => {
    if (p.x === 15341 && p.z === 11519 && p.y === 79) return lower
    if (p.x === 15341 && p.z === 11519 && p.y === 80) return upper
    if (p.x === 15340 && p.z === 11519 && p.y === 80) return button
    return air
  }
  const eye = { x: 15341.4, y: 80.62, z: 11519.6 }
  assert.equal(interactionSightError(read, eye, { x: 15340.5, y: 80.5, z: 11519.125 }, { x: 15340, y: 80, z: 11519 }), null)
  assert.match(interactionSightError(read, eye, { x: 15342.5, y: 80.5, z: 11519.5 }, { x: 15342, y: 80, z: 11519 }), /視線/)
})
