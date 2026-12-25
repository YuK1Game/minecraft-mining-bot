'use strict'

// A constructed single level at Y48 under a surface at Y64 (the test world's stone ends at Y63), East, 16 x 16 at (0,0):
// the lobby is x 2-5, the main x 6-15 at z 7-8, branches at x 7, 10, 13 (helpers/branch-mine-planner-world.js).
const { createMineGeometry, mineSteps, stepCells, point } = require('../../src/modes/mining/mine-geometry')
const { mineWorldScope } = require('../../src/modes/mining/mine-state')

function upper48 (f) {
  const plan = createMineGeometry({ scope: mineWorldScope(f.current), anchor: { x: 0, z: 0 }, width: 16, length: 16, surfaceY: 64, upperY: 48 })
  for (const step of mineSteps(plan)) {
    const cells = stepCells(plan, step)
    for (const p of cells.clear) f.put(p, 'air')
    for (const { position } of cells.floor) f.put(position, 'cobblestone_slab')
    for (const { position } of cells.torch) f.put(position, 'torch')
  }
  for (const room of plan.storage) for (const pair of room.pairs) for (const p of pair.positions) f.put(p, 'chest')
  for (let y = 48; y <= 64; y++) for (const [i, column] of plan.shaft.columns.entries()) f.put({ ...column, y }, i === 0 ? 'ladder' : 'cobblestone')
  for (const landing of plan.shaft.landings) {
    for (const p of landing.clear) f.put(p, 'air')
    for (const { position } of landing.floor) f.put(position, 'cobblestone_slab')
  }
  f.put({ ...plan.shaft.columns[3], y: 48 }, 'torch')
  f.put(plan.shaft.entryTorch.position, 'torch')
  return plan
}
const ores = (f, plan, y) => { for (let u = 8; u <= 12; u++) for (let v = 6; v <= 9; v++) f.put(point(plan, u, y, v), 'iron_ore') }

module.exports = { upper48, ores }
