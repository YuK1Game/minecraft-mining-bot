'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { inMain, REQUEST } = require('./helpers/branch-mine-table')
const { requestMine } = require('../src/modes/mining/mine-controller')
const { mineSteps, stepCells } = require('../src/modes/mining/mine-geometry')
const { walkLayer } = require('../src/modes/mining/mine-route')

async function trapped (t) {
  const { w } = await inMain(t)
  const { ctx, plan, branch } = w
  const steps = mineSteps(plan, { layer: 'upper' })
  const first = steps.findIndex(s => s.kind === 'branch')
  for (let i = 0; i < 10 && branch.progress.upper.cursor <= first; i++) await requestMine(ctx, REQUEST)
  const cursor = branch.progress.upper.cursor, step = steps[cursor], cells = stepCells(plan, step)
  assert.equal(step.segmentId, steps[first].segmentId)
  assert.ok(step.offset > 0)
  for (const p of cells.clear) w.put(p, 'air')
  for (const f of cells.floor) w.put(f.position, 'cobblestone_slab', { 'minecraft:vertical_half': 'bottom' })
  const origin = cells.clear[0]
  w.setFeet({ x: origin.x + 0.5, y: origin.y - 0.5, z: origin.z + 0.5 })
  const seal = [0, 1].map(h => ({ x: Math.floor(cells.approach.x), y: origin.y + h, z: Math.floor(cells.approach.z), name: 'minecraft:cobblestone' }))
  for (const p of seal) w.put(p, 'cobblestone')
  branch.segmentTask = { layer: 'upper', stepId: step.id, cursor, closingHazard: true, hazardCode: 'MINE_FINISH_STALLED' }
  branch.temporarySeals = seal.map(p => ({ ...p }))
  return { w, cells, seal, escape: () => walkLayer(ctx, branch, 'upper', cells.approach) }
}

test('only the recorded dry seal blocking the return from the active section may be reopened', async t => {
  const { w, seal, cells, escape } = await trapped(t)
  const start = w.digs.length
  const read = w.ctx.getBlock
  const saved = w.branch.temporarySeals
  w.branch.temporarySeals = []
  assert.equal((await escape()).status, 'blocked')
  w.branch.temporarySeals = saved
  const { x, y, z } = seal[0]
  for (const value of [{ known: false }, { known: true, name: 'minecraft:lava', extra: [] }]) {
    w.ctx.getBlock = (a, b, c) => a === x + 1 && b === y && c === z ? value : read(a, b, c)
    assert.equal((await escape()).status, 'blocked')
  }
  w.ctx.getBlock = read
  assert.equal(w.digs.length, start)
  const out = await escape()
  assert.equal(out.status, 'completed', JSON.stringify(out))
  assert.equal(w.digs.length - start, 2)
  for (const p of seal) assert.equal(w.getBlock(p.x, p.y, p.z).name, 'minecraft:air')
  assert.equal(w.branch.temporarySeals.length, 0)
  assert.ok(Math.hypot(w.feet().x - cells.approach.x, w.feet().z - cells.approach.z) <= 0.2)
})
