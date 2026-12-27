'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { plannerWorld } = require('./helpers/branch-mine-planner-world')
const { createMineGeometry, extendMineGeometry, mineSteps, segmentPoint } = require('../src/modes/mining/mine-geometry')
const { createMineState, mineWorldScope } = require('../src/modes/mining/mine-state')
const { addBetween } = require('../src/modes/mining/mine-between')

function exhaustedSurvey () {
  const f = plannerWorld()
  let plan = createMineGeometry({ scope: mineWorldScope(f.getState()), anchor: { x: 0, z: 0 },
    surfaceY: 64, upperY: 16, lowerY: -55, progressive: true })
  for (let y = -49; y <= 5; y += 6) plan = extendMineGeometry(plan, { lowerY: y, between: true })
  const layers = plan.layers.filter(l => l.y < 0)
  const current = layers.find(l => l.y === -19), deeper = layers.find(l => l.y === -43)
  const layer = current.id, steps = mineSteps(plan, { layer })
  current.lastDiamondStep = steps[6].id
  const branch = { plan, progress: {}, request: { resource: 'diamond', layer, targetHeld: 3, requester: 'stronghold' },
    shaft: { depth: plan.shaft.bottomY, landings: {} }, lobbyReady: {} }
  for (const row of layers) {
    const state = branch.progress[row.id] = createMineState(plan, { layer: row.id })
    state.cursor = state.confirmedSteps = row.y === -55 ? state.stepCount : 15
    branch.lobbyReady[row.id] = row.y !== -49
    branch.shaft.landings[row.id] = true
  }
  let saved
  const ctx = { shared: { expeditionStarterOnly: true }, memory: { stage: 'stronghold', early: { mine: { branch } }, stronghold: {} },
    getFeet: () => plan.shaft.landings.find(l => l.layer === layer).stand, getBlock: f.world.getBlock,
    runtime: { raw: f.getState, inventory: () => ({ known: true, items: [] }) }, cancelled: () => false,
    saveMine: async () => { saved = structuredClone(branch); return true } }
  return { f, ctx, branch, steps, deeper, current, saved: () => saved, run: () => addBetween(ctx, branch, steps, branch.progress[layer]) }
}

test('with no more surveyed seams the next unsurveyed diamond cuts use the deepest usable existing room', async () => {
  const { branch, run, deeper, saved } = exhaustedSurvey()
  const before = structuredClone(branch)
  const out = await run()
  assert.equal(out?.code, 'MINE_DIAMOND_LEVEL_RESUMED')
  assert.equal(out.status, 'partial')
  assert.deepEqual(saved(), { ...before, request: { ...before.request, layer: deeper.id } })
  assert.deepEqual(branch, saved())
})

test('a pending section, a failed save or an actual diamond at the next face cannot be lost to a depth preference', async () => {
  const { branch, ctx, f, steps, current, run } = exhaustedSurvey()
  branch.segmentTask = { layer: current.id, cursor: 15, stepId: steps[15].id }
  assert.equal(await run(), null)
  delete branch.segmentTask
  const next = steps[15], segment = branch.plan.segments.find(s => s.id === next.segmentId)
  const cell = segmentPoint(segment, next.offset)
  f.put(cell, 'deepslate_diamond_ore')
  assert.equal(await run(), null)
  f.put(cell, 'deepslate')
  delete ctx.shared.mineBetweenChecked
  const before = structuredClone(branch)
  ctx.saveMine = async () => false
  assert.equal((await run())?.code, 'MINE_CHECKPOINT')
  assert.deepEqual(branch, before)
})
