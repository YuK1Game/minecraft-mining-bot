'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createMineWorld } = require('./helpers/branch-mine-world')
const { requestMine } = require('../src/modes/mining/mine-controller')
const { workVein } = require('../src/modes/mining/mine-veins')
const { mineSteps, stepCells } = require('../src/modes/mining/mine-geometry')
const { bottomSlab } = require('../src/modes/mining/mine-observed')

// The end slab of a narrow branch is also where the vein step begins.
// After it is lifted that exact stand is unavailable until the hole is filled.
test('ore under the original return cell is closed from the neighbouring slab even after reloading', async t => {
  const w = createMineWorld(t)
  const steps = mineSteps(w.plan, { layer: 'upper' })
  const index = steps.findIndex(s => s.kind === 'branch')
  const cells = stepCells(w.plan, steps[index])
  const end = cells.floor.at(-1).position
  const ore = { ...end, y: end.y - 1 }
  const read = p => w.getBlock(p.x, p.y, p.z)
  for (let i = 0; i < 80 && w.branch.progress.upper.cursor <= index; i++) {
    await requestMine(w.ctx, { resource: 'raw_iron', targetHeld: 8 })
  }
  assert.equal(w.branch.progress.upper.cursor, index + 1)
  assert.ok(bottomSlab(read(end)))
  w.setFeet({ x: end.x + 0.5, y: end.y + 0.5, z: end.z + 0.5 })
  w.put(ore, 'iron_ore')
  const first = await workVein(w.ctx, w.branch, cells)
  assert.equal(first.code, 'MINE_VEIN_ADVANCED', JSON.stringify(first))
  assert.equal(read(ore).name, 'minecraft:air')
  assert.equal(read(end).name, 'minecraft:air')
  assert.ok(w.items.some(i => i.name === 'minecraft:raw_iron' && i.count === 1))
  // Resume with the original return point on the open hole.
  w.branch.vein = structuredClone(w.branch.vein)
  for (let i = 0; i < 12 && w.branch.vein; i++) await workVein(w.ctx, w.branch, cells)
  assert.equal(w.branch.vein, undefined)
  assert.equal(read(ore).name, 'minecraft:cobblestone')
  assert.ok(bottomSlab(read(end)), JSON.stringify(w.lines.slice(-2)))
  assert.equal(w.branch.progress.upper.cursor, index + 1)
  assert.ok(!w.lines.some(line => /開けたまま/.test(line)))
})
