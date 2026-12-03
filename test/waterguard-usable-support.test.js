'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { placementClicks } = require('../src/modes/house/waterguard-placement-plan')
const model = require('../src/modes/house/waterguard-blueprint')
const { received, key } = require('./helpers/waterguard-world')

const origin = { x: 0, y: 64, z: 0, rotation: 0, blueprint: model.ID }

test('a chest over a chest clicks a plain neighbour before the chest that would open', () => {
  const prepared = model.plan(origin)
  const step = prepared.steps.find(s => s.kind === 'place' && s.expectedCells[0].nativeItem === 'minecraft:chest' &&
    prepared.steps.some(o => o.expectedCells?.[0]?.nativeItem === 'minecraft:chest' && o.position.x === s.position.x && o.position.z === s.position.z && o.position.y === s.position.y - 1))
  assert.ok(step, 'the blueprint stacks chests')
  const at = step.position, cells = new Map()
  cells.set(key({ ...at, y: at.y - 1 }), received('chest', { 'minecraft:cardinal_direction': 'north' }))
  // A plain block beside it: every side neighbour is stone.
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) cells.set(key({ x: at.x + dx, y: at.y, z: at.z + dz }), received('stone'))
  const getBlock = (x, y, z) => cells.get(`${x},${y},${z}`) ?? received('air')
  const clicks = placementClicks(step, getBlock)
  assert.ok(clicks.length > 1)
  assert.notEqual(getBlock(clicks[0].clicked.x, clicks[0].clicked.y, clicks[0].clicked.z).name, 'minecraft:chest')
  assert.equal(getBlock(clicks.at(-1).clicked.x, clicks.at(-1).clicked.y, clicks.at(-1).clicked.z).name, 'minecraft:chest', 'the chest stays as a last resort')
})
