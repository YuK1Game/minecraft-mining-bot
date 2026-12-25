'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createMineWorld } = require('./helpers/branch-mine-world')
const { requestMine } = require('../src/modes/mining/mine-controller')
const { workVein } = require('../src/modes/mining/mine-veins')
const { mineSteps, stepCells } = require('../src/modes/mining/mine-geometry')
const { bottomSlab } = require('../src/modes/mining/mine-observed')

// The lifted slab can be either the original stand or the only path
// between that stand and the cell where the ore was dug.
for (const indexFromEnd of [-1, -2]) test(`ore below a narrow branch is closed from its reachable side after reload (offset ${indexFromEnd})`, async t => {
  const w = createMineWorld(t)
  const steps = mineSteps(w.plan, { layer: 'upper' })
  const index = steps.findIndex(s => s.kind === 'branch')
  const cells = stepCells(w.plan, steps[index])
  const end = cells.floor.at(indexFromEnd).position
  const original = cells.floor.at(-1).position
  const ore = { ...end, y: end.y - 1 }
  const read = p => w.getBlock(p.x, p.y, p.z)
  for (let i = 0; i < 80 && w.branch.progress.upper.cursor <= index; i++) {
    await requestMine(w.ctx, { resource: 'raw_iron', targetHeld: 8 })
  }
  assert.equal(w.branch.progress.upper.cursor, index + 1)
  assert.ok(bottomSlab(read(end)))
  w.setFeet({ x: original.x + 0.5, y: original.y + 0.5, z: original.z + 0.5 })
  w.put(ore, 'iron_ore')
  const first = await workVein(w.ctx, w.branch, cells)
  assert.equal(first.code, 'MINE_VEIN_ADVANCED', JSON.stringify(first))
  assert.equal(read(ore).name, 'minecraft:air')
  assert.equal(read(end).name, 'minecraft:air')
  assert.ok(w.items.some(i => i.name === 'minecraft:raw_iron' && i.count === 1))
  if (indexFromEnd === -2) {
    const near = cells.floor[0].position
    w.setFeet({ x: near.x + 0.5, y: near.y + 0.5, z: near.z + 0.5 })
  }
  // Resume from a stand on this side, before the old return is walkable.
  w.branch.vein = structuredClone(w.branch.vein)
  for (let i = 0; i < 12 && w.branch.vein; i++) await workVein(w.ctx, w.branch, cells)
  assert.equal(w.branch.vein, undefined)
  assert.equal(read(ore).name, 'minecraft:cobblestone')
  assert.ok(bottomSlab(read(end)), JSON.stringify(w.lines.slice(-2)))
  assert.equal(w.branch.progress.upper.cursor, index + 1)
  assert.ok(!w.lines.some(line => /開けたまま/.test(line)))
})
