'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { createMineGeometry, mineSteps, stepCells, key } = require('../src/modes/mining/mine-geometry')
const { createMineState, resumeMineState, advanceMineState, skipMineSegment } = require('../src/modes/mining/mine-state')
const { scheduleSteps } = require('../src/modes/mining/mine-schedule')
const { compactSite } = require('../src/modes/mining/mine-sites')
const { reviveSite } = require('../src/modes/mining/mine-revive')
const { createMineWorld } = require('./helpers/branch-mine-world')
const { requestMine } = require('../src/modes/mining/mine-controller')

const geometry = direction => createMineGeometry({ scope: { profile: 'test', realmId: 'r', dimension: 'overworld' },
  anchor: { x: -64, z: 32 }, direction, surfaceY: 70, upperY: 16, lowerY: -55, width: 128, length: 128 })
const floorCell = p => key({ x: Math.floor(p.x), y: Math.ceil(p.y), z: Math.floor(p.z) })

test('observed ore can lead a new batch without reordering a saved layer or crossing unopened main steps', () => {
  const plan = geometry('south'), layer = 'lower'
  plan.schedule = { upper: 'progressive_v1', lower: 'progressive_v1' }
  const base = mineSteps(plan, { layer }), upper = mineSteps(plan, { layer: 'upper' })
  const previous = createMineState(plan, { layer })
  const branches = [...new Set(base.filter(s => s.kind === 'branch').map(s => s.segmentId))]
  plan.layers[1].branchPriority = [branches[9], branches[5]]
  const sorted = mineSteps(plan, { layer })
  assert.equal(sorted.find(s => s.kind === 'branch').segmentId, branches[5])
  assert.deepEqual(sorted.filter(s => s.segmentId === branches[5]), base.filter(s => s.segmentId === branches[5]))
  assert.equal(sorted.findIndex(s => s.segmentId === branches[9]), base.findIndex(s => s.segmentId === branches[8]))
  assert.deepEqual(mineSteps(plan, { layer: 'upper' }), upper)
  assert.deepEqual(new Set(sorted.map(s => s.id)), new Set(base.map(s => s.id)))
  assert.throws(() => resumeMineState(previous, { plan, scope: plan.scope }), /ORDER_CHANGED/)
})

test('new schedules reach branches sooner while every approach is in an already completed corridor', () => {
  for (const direction of ['east', 'south', 'west', 'north']) {
    const plan = geometry(direction), legacy = mineSteps(plan, { layer: 'upper' })
    plan.schedule = { upper: 'progressive_v1' }
    const steps = scheduleSteps(plan, 'upper', legacy)
    assert.deepEqual(new Set(steps.map(step => step.id)), new Set(legacy.map(step => step.id)), 'no construction work is lost or duplicated')
    const opened = new Set(plan.shaft.landings.find(landing => landing.layer === 'upper').clear.map(key))
    const nextOffset = new Map()
    for (const step of steps) {
      assert.equal(step.offset, nextOffset.get(step.segmentId) ?? 0, `segment order: ${step.id}`)
      nextOffset.set(step.segmentId, step.offset + step.count)
      const cells = stepCells(plan, step)
      assert.ok(opened.has(floorCell(cells.approach)), `supported approach before ${step.id} (${direction})`)
      for (const cell of cells.clear) opened.add(key(cell))
    }
    const constructionBeforeBranch = list => list.slice(0, list.findIndex(step => step.kind === 'branch')).reduce((sum, step) => {
      const cells = stepCells(plan, step)
      return sum + cells.clear.length + cells.floor.length
    }, 0)
    assert.ok(constructionBeforeBranch(steps) < constructionBeforeBranch(legacy) / 2, 'the first ore-bearing branch needs less than half the former construction prefix')
  }
})

test('legacy cursors keep their exact step IDs when a new layer opts in to progressive work', () => {
  const plan = geometry('east'), oldSteps = mineSteps(plan, { layer: 'upper' })
  const saved = { ...createMineState(plan, { layer: 'upper' }), cursor: 57, confirmedSteps: 57 }
  const before = structuredClone(plan)
  assert.equal(scheduleSteps(plan, 'upper', oldSteps), oldSteps)
  assert.deepEqual(plan, before, 'scheduling does not mutate a saved plan')
  plan.schedule = { lower: 'progressive_v1' }
  const resumed = resumeMineState(saved, { plan, scope: plan.scope })
  assert.deepEqual(mineSteps(plan, { layer: 'upper' }), oldSteps)
  assert.equal(mineSteps(plan, { layer: 'upper' })[resumed.cursor].id, oldSteps[57].id)
  assert.deepEqual(mineSteps(plan).filter(step => step.layer === 'upper'), oldSteps)
})

test('a sealed interleaved main stays sealed after branch receipts and a retired mine is revived', () => {
  const plan = geometry('east')
  plan.schedule = { upper: 'progressive_v1' }
  const steps = mineSteps(plan, { layer: 'upper' }), liveScope = 'received-live-scope'
  let progress = createMineState(plan, { layer: 'upper' })
  const confirm = () => {
    const step = steps[progress.cursor]
    progress = advanceMineState(progress, { liveScope, planId: plan.id, stepId: step.id, cursor: progress.cursor,
      serverConfirmed: true, receivedAir: true, walkConfirmed: true, finishConfirmed: true }, { step, liveScope, plan })
  }
  const blockedAt = steps.findIndex((step, index) => step.kind === 'main' && steps[index - 1]?.kind === 'branch')
  assert.ok(blockedAt > 0)
  while (progress.cursor < blockedAt) confirm()
  const segmentId = steps[blockedAt].segmentId
  progress = skipMineSegment(progress, { segmentId, code: 'MINE_ROUTE_SEALED', attempts: 3, plan, liveScope })
  const spans = structuredClone(progress.blocked)
  assert.ok(spans.length > 1, 'all later batches of the same main must stay closed')
  assert.equal(steps[progress.cursor].kind, 'branch')
  let jumpedLaterSpan = false
  while (!jumpedLaterSpan) {
    const before = progress.cursor
    assert.equal(steps[before].kind, 'branch')
    confirm()
    jumpedLaterSpan = progress.cursor > before + 1
  }
  const site = compactSite({ plan, progress: { upper: progress }, shaft: { confirmed: true }, storage: { pairs: {} } })
  const revived = reviveSite(JSON.parse(JSON.stringify(site)))
  progress = resumeMineState(revived.progress.upper, { plan: revived.plan, scope: plan.scope })
  assert.deepEqual(progress.blocked, spans)
  assert.equal(progress.orderVersion, 'progressive_v1')
  assert.equal(progress.needsRevalidation, true)
  assert.deepEqual(progress.receipts, [], 'archive receipts do not certify the live world')
  while (progress.cursor < steps.length) {
    assert.notEqual(steps[progress.cursor].segmentId, segmentId, 'no later receipt reopens the sealed main')
    confirm()
  }
  assert.equal(progress.status, 'partial')
  assert.equal(progress.confirmedSteps, steps.length - spans.reduce((n, span) => n + span.toCursor - span.fromCursor, 0))
  const changedOrder = structuredClone(plan)
  delete changedOrder.schedule
  assert.throws(() => resumeMineState(progress, { plan: changedOrder, scope: plan.scope }), { code: 'MINE_STATE_ORDER_CHANGED' })
})

test('the real mine returns requested branch ore before digging the far main, then resumes its saved schedule', async t => {
  const w = createMineWorld(t)
  const plan = createMineGeometry({ scope: w.plan.scope, anchor: w.plan.site.anchor, direction: 'east', surfaceY: 70, upperY: 66, lowerY: 60, width: 12, length: 48 })
  plan.schedule = { upper: 'progressive_v1' }
  Object.assign(w.plan, plan)
  w.branch.progress = Object.fromEntries(plan.layers.map(layer => [layer.id, createMineState(w.plan, { layer: layer.id })]))
  const steps = mineSteps(w.plan, { layer: 'upper' }), first = steps.find(step => step.kind === 'branch')
  const ore = stepCells(w.plan, first).clear.find(cell => cell.y === 66)
  w.put(ore, 'iron_ore')
  const farMain = new Set(steps.filter(step => step.kind === 'main' && step.offset >= 12).flatMap(step => stepCells(w.plan, step).clear.map(key)))
  const run = async targetHeld => {
    let out
    for (let i = 0; i < 70; i++) {
      out = await requestMine(w.ctx, { resource: 'raw_iron', targetHeld })
      if (out.done) return out
    }
    assert.fail(JSON.stringify({ out, progress: w.ctx.memory.early.mine.branch.progress, last: w.lines.slice(-4) }))
  }
  assert.equal((await run(1)).done, true)
  assert.ok(w.digs.some(dig => key(dig.target) === key(ore)))
  assert.equal(w.digs.some(dig => farMain.has(key(dig.target))), false, 'far main excavation did not delay this delivery')
  const saved = structuredClone(w.ctx.memory.early.mine.branch), cursor = saved.progress.upper.cursor
  assert.ok(cursor > steps.findIndex(step => step.id === first.id))
  const next = steps[cursor]
  assert.equal(next.kind, 'branch')
  w.put(stepCells(w.plan, next).clear.find(cell => cell.y === 66), 'iron_ore')
  w.ctx.memory.early.mine.branch = saved
  assert.equal((await run(2)).done, true)
  assert.ok(w.ctx.memory.early.mine.branch.progress.upper.cursor > cursor)
  assert.equal(w.digs.some(dig => farMain.has(key(dig.target))), false)
})
