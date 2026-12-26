'use strict'
// An ore in a branch step the plan closed for a hazard beside it is a vein's to take: no tunnel reaches it. Read as
// tunnel, the iron at the closed end of upper:branch-14-right, face to face with the last dug cell, was never mined
// (live 2026-11-30 09:43 JST, (15253, 32-33, 11555)).
const test = require('node:test')
const assert = require('node:assert/strict')
const { createMineGeometry, mineSteps, stepCells } = require('../src/modes/mining/mine-geometry')
const { pocketOf, closedCells } = require('../src/modes/mining/mine-vein-geometry')

test('a cell of a closed branch step is a vein pocket beside the dug face, and not while its step is open', () => {
  const plan = createMineGeometry({ scope: { profile: 'test', realmId: 'realm', dimension: 'overworld' }, anchor: { x: 0, z: 0 }, direction: 'east', width: 128, length: 128, surfaceY: 64, upperY: 48, lowerY: -54 })
  const branch = mineSteps(plan, { layer: 'upper' }).filter(step => step.kind === 'branch')
  const [dug, closed] = [branch[0], branch.find((step, index) => index > 0 && step.segmentId === branch[0].segmentId)]
  assert.ok(dug && closed)
  const face = stepCells(plan, closed).clear.find(p => p.y === 48 && stepCells(plan, dug).clear.some(q => q.y === 48 && Math.abs(q.x - p.x) + Math.abs(q.z - p.z) === 1))
  assert.ok(face, 'the closed step begins face to face with the dug one')
  const frontier = stepCells(plan, dug).clear.filter(p => p.y === 48)
  const anchor = frontier.find(p => Math.abs(p.x - face.x) + Math.abs(p.z - face.z) === 1)
  const ask = () => pocketOf(plan, { layer: 'upper', anchor, position: face, frontier })
  assert.equal(ask(), null, 'an open step is the tunnel’s to dig')
  plan.closed = [closed.id]
  assert.equal(closedCells(plan).has(`${face.x},${face.y},${face.z}`), true)
  const pocket = ask()
  assert.deepEqual(pocket?.base, { ...face, y: 48 })
  plan.closed[0] = dug.id
  assert.equal(ask(), null, 'a changed list of the same length cannot reuse the previous pocket')
  plan.closed = Object.freeze([closed.id])
  assert.deepEqual(ask()?.base, { ...face, y: 48 })
  assert.equal(closedCells(plan), closedCells(plan))
})
