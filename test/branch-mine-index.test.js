'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { createMineGeometry, extendMineGeometry, mineSteps, stepCells, classifyMineCell,
  floorStepOf, torchSupportOf, isMineTorchTarget } = require('../src/modes/mining/mine-geometry')

test('one level lookup retains exact floor, lighting and chest reservations before and after adding an intermediate room', () => {
  for (const direction of ['east', 'west', 'south', 'north']) {
    const initial = createMineGeometry({ scope: { profile: 'bot', realmId: 'one', dimension: 'overworld' },
      anchor: { x: -18, z: -26 }, direction, surfaceY: 90, upperY: 12, lowerY: -55, width: 24, length: 24, progressive: true })
    const plan = extendMineGeometry(initial, { lowerY: -32, between: true })
    for (const step of mineSteps(plan).reverse()) {
      const cells = stepCells(plan, step)
      for (const { position } of cells.floor) {
        assert.equal(floorStepOf(plan, position), step.id)
        if (step.layer !== 'layer-2') assert.equal(floorStepOf(initial, position), step.id)
        else assert.equal(floorStepOf(initial, position), null)
      }
      for (const t of cells.torch) {
        assert.ok(isMineTorchTarget(plan, t.position))
        assert.equal(isMineTorchTarget(plan, t.support), false)
        assert.equal(classifyMineCell(plan, t.support).protected, true)
        assert.equal(classifyMineCell(plan, t.position).layer, step.layer)
        const first = torchSupportOf(plan, t.support)
        assert.deepEqual(first.torch.support, t.support)
        assert.equal(first.torch.position.y, t.position.y)
      }
    }
    assert.equal(isMineTorchTarget(plan, plan.shaft.entryTorch.position), false)
    for (const room of plan.storage) for (const pair of room.pairs) for (const p of pair.positions) {
      assert.equal(floorStepOf(plan, { ...p, y: p.y - 1 }), null)
      assert.equal(classifyMineCell(plan, p).role, 'storage')
    }
  }
})
