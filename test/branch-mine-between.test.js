'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { plannerWorld } = require('./helpers/branch-mine-planner-world')
const { createMineGeometry, extendMineGeometry, mineSteps, point } = require('../src/modes/mining/mine-geometry')
const { createMineState, extendMineProgress, mineWorldScope } = require('../src/modes/mining/mine-state')
const { planMineExtension } = require('../src/modes/mining/mine-extension')

function fixture () {
  const f = plannerWorld()
  const plan = createMineGeometry({ scope: mineWorldScope(f.getState()), direction: 'east', anchor: { x: -8, z: -12 },
    surfaceY: 64, upperY: 16, lowerY: -55, width: 24, length: 24, progressive: true })
  for (let y = -55; y <= 64; y++) f.put({ ...plan.shaft.ladder, y }, 'ladder')
  for (const u of [8, 9]) for (const v of [11, 12]) f.put(point(plan, u, -27, v), 'deepslate_diamond_ore')
  const options = { ...f, plan, resource: 'diamond', targetCount: 3, between: true }
  return { ...f, plan, options }
}

test('an added diamond floor can stop at the surveyed horizon and size its room for that exact corridor', () => {
  const { plan: seed } = fixture()
  const plan = createMineGeometry({ scope: seed.scope, anchor: seed.site.anchor, direction: 'south',
    surfaceY: 64, upperY: 16, lowerY: -55, width: 128, length: 128, progressive: true })
  const next = extendMineGeometry(plan, { lowerY: -26, between: true })
  const id = next.layers.at(-1).id
  const main = next.segments.find(s => s.layer === id && s.kind === 'main')
  assert.equal(main.to.z - plan.site.anchor.z, 51)
  assert.equal(next.storage.at(-1).pairs.length, 4)
  assert.equal(next.storage[1].pairs.length, 8)
  assert.deepEqual(next.site, plan.site)
  assert.deepEqual(next.shaft.ladder, plan.shaft.ladder)
  assert.deepEqual(next.segments.filter(s => s.layer !== id), plan.segments)
  assert.equal(mineSteps(next, { layer: id }).filter(s => s.kind === 'storage').length, 2)
})

test('the observed seam keeps priority through its last step, including approaches from earlier plans', () => {
  const { throughSeam } = require('../src/modes/mining/mine-between')
  const steps = [0, 3, 6, 9].map(offset => ({ segmentId: 'left', offset, id: 'left:' + offset }))
  const older = { oreRoute: { resource: 'diamond', ends: { left: 3 } } }
  assert.equal(throughSeam(older, steps, 1), false)
  assert.equal(throughSeam(older, steps, 2), true)
  const later = { ...older, lastDiamondStep: 'left:6' }
  assert.equal(throughSeam(later, steps, 2), false)
  assert.equal(throughSeam(later, steps, 3), true)
  assert.equal(throughSeam({}, steps, 3), false)
})

test('a received seam can be served by an extra landing without lowering, relocating, or recosting the shaft', async () => {
  const { plan, options } = fixture()
  const before = structuredClone(plan)
  const out = await planMineExtension(options)
  assert.equal(out.status, 'planned', JSON.stringify(out.diagnostics))
  assert.deepEqual(plan, before)
  const next = out.plan, extra = next.layers.at(-1)
  assert.ok(Math.abs(extra.y + 27) <= 1)
  assert.equal(next.id, plan.id)
  assert.equal(next.shaft.bottomY, -55)
  assert.equal(next.shaft.landings.length, 3)
  assert.equal(next.evaluation.costs.ladderPlacements, 0)
  assert.ok(next.evaluation.availableTargetOre >= 3)
  assert.ok(next.evaluation.targetCost > 0)
  const progress = Object.fromEntries(plan.layers.map(({ id }) => [id, createMineState(plan, { layer: id })]))
  progress.lower.cursor = progress.lower.stepCount
  progress.lower.confirmedSteps = 12
  const updated = extendMineProgress(progress, { previous: plan, plan: next })
  assert.deepEqual(updated.lower, progress.lower)
  assert.deepEqual(updated.upper, progress.upper)
  assert.equal(updated[extra.id].cursor, 0)
  for (const { id } of plan.layers) assert.deepEqual(mineSteps(plan, { layer: id }), mineSteps(next, { layer: id }))
})

test('between-level planning requires the installed ladder, clearance from all levels, natural dry doorway and actual diamonds', async () => {
  const { plan, put, options } = fixture()
  assert.throws(() => extendMineGeometry(plan, { lowerY: -52, between: true }), /INVALID/)
  assert.throws(() => extendMineGeometry(plan, { lowerY: -27 }), /INVALID/)
  assert.equal((await planMineExtension({ ...options, resource: 'raw_iron' })).status, 'blocked')
  for (let y = -29; y <= -25; y++) put({ ...plan.shaft.ladder, y }, 'air')
  assert.notEqual((await planMineExtension(options)).status, 'planned')
  for (let y = -29; y <= -25; y++) {
    put({ ...plan.shaft.ladder, y }, 'ladder')
    put({ ...plan.shaft.columns[1], y }, 'water')
  }
  assert.notEqual((await planMineExtension(options)).status, 'planned')
  const empty = fixture()
  for (const u of [8, 9]) for (const v of [11, 12]) empty.put(point(empty.plan, u, -27, v), 'deepslate')
  assert.notEqual((await planMineExtension(empty.options)).status, 'planned')
})

test('a mine checkpoint and the next diamond order change together, after measured work only', async () => {
  const { addBetween } = require('../src/modes/mining/mine-between')
  const f = fixture(), { plan } = f, steps = mineSteps(plan, { layer: 'lower' })
  const branch = { plan, request: { layer: 'lower', resource: 'diamond', targetHeld: 3, requester: 'early' },
    progress: Object.fromEntries(plan.layers.map(({ id }) => [id, createMineState(plan, { layer: id })])),
    shaft: { depth: -55, landings: { lower: true } }, lobbyReady: { lower: true } }
  let saved, durable = false
  const ctx = { shared: { expeditionStarterOnly: true }, memory: { stage: 'early', early: { mine: { branch } } },
    getFeet: () => plan.shaft.landings[1].stand, runtime: { raw: f.getState, host: () => ({ world: f.world }),
      inventory: () => ({ known: true, items: [] }) }, cancelled: () => false, saveMine: async () => {
      if (durable) saved = structuredClone(branch)
      return durable
    } }
  const run = () => addBetween(ctx, branch, steps, branch.progress.lower)
  assert.equal(await run(), null)
  branch.progress.lower.cursor = steps.length
  branch.segmentTask = { stepId: 'unfinished' }
  assert.equal(await run(), null)
  delete branch.segmentTask
  assert.equal((await run()).code, 'MINE_CHECKPOINT')
  assert.equal(branch.plan, plan)
  assert.equal(branch.request.layer, 'lower')
  assert.equal(branch.progress['layer-2'], undefined)
  durable = true
  assert.equal((await run()).code, 'MINE_DIAMOND_LEVEL_PLANNED')
  assert.equal(saved.request.layer, 'layer-2')
  assert.equal(saved.progress['layer-2'].cursor, 0)
  assert.equal(saved.progress.lower.cursor, steps.length)
  assert.equal(saved.shaft.landings['layer-2'], undefined)
})

test('a second diamond kit resumes a surveyed branch in an existing room before building a new landing', async () => {
  const { addBetween } = require('../src/modes/mining/mine-between')
  const f = fixture(), plan = (await planMineExtension(f.options)).plan
  const earlier = plan.layers.at(-1)
  const oldSteps = mineSteps(plan, { layer: earlier.id })
  const access = oldSteps.findIndex(s => s.id === earlier.lastDiamondStep)
  assert.ok(access > 0)
  const branch = { plan, request: { layer: 'lower', resource: 'diamond', targetHeld: 5, requester: 'early' },
    progress: Object.fromEntries(plan.layers.map(({ id }) => [id, createMineState(plan, { layer: id })])),
    shaft: { depth: -55, landings: { lower: true, [earlier.id]: true } }, lobbyReady: { lower: true } }
  const steps = mineSteps(plan, { layer: 'lower' })
  const current = branch.progress.lower
  current.cursor = steps.length
  const other = branch.progress[earlier.id]
  other.cursor = access
  let durable = false, saved
  const ctx = { shared: { expeditionStarterOnly: true }, memory: { stage: 'early', early: { mine: { branch } } },
    getFeet: () => plan.shaft.landings[1].stand, runtime: { raw: f.getState,
      inventory: () => ({ known: true, items: [] }) }, cancelled: () => false, saveMine: async () => {
      if (durable) saved = structuredClone(branch)
      return durable
    } }
  const run = () => addBetween(ctx, branch, steps, current)
  assert.equal(await run(), null, 'unbuilt room')
  branch.lobbyReady[earlier.id] = true
  other.cursor++
  assert.equal(await run(), null, 'past the final known seam')
  other.cursor--
  const closed = plan.closed
  plan.closed = [...(closed ?? []), oldSteps[access].id]
  assert.equal(await run(), null, 'closed branch')
  plan.closed = closed
  ctx.shared.inventoryUncertain = true
  assert.equal(await run(), null, 'unconfirmed inventory')
  ctx.shared.inventoryUncertain = false
  branch.vein = {}
  assert.equal(await run(), null, 'unfinished vein')
  delete branch.vein
  const before = structuredClone(branch)
  assert.equal((await run())?.code, 'MINE_CHECKPOINT')
  assert.deepEqual(branch, before)
  durable = true
  const result = await run()
  assert.equal(result?.code, 'MINE_DIAMOND_LEVEL_RESUMED')
  assert.equal(result.status, 'partial')
  assert.deepEqual(saved, { ...before, request: { ...before.request, layer: earlier.id } })
})

test('a corrected stop on the requested rung confirms the actual offset before opening a landing', async t => {
  const w = require('./helpers/branch-mine-world').createMineWorld(t)
  const { ensureShaft } = require('../src/modes/mining/mine-shaft')
  const shaft = w.plan.shaft
  for (let y = 60; y <= 70; y++) w.put({ ...shaft.ladder, y }, 'ladder', { facing_direction: shaft.ladder.face })
  w.put({ ...shaft.ladder.support, y: 70 }, 'cobblestone')
  w.branch.shaft = { depth: 60, dugDepth: 60, entry: true, landings: { lower: true } }
  const current = { x: shaft.ladder.x + 0.5, y: 66.37, z: shaft.ladder.z + 0.49 }
  w.ctx.getFeet = () => ({ ...current })
  let checked = null
  w.ctx.minePorts.confirmPosition = async feet => { checked = feet; return { status: 'blocked', code: 'NO_PROOF' } }
  const out = await ensureShaft(w.ctx, w.branch, 'upper')
  assert.deepEqual(checked, current)
  assert.equal(out.code, 'NO_PROOF')
  assert.equal(w.digs.length, 0)
  assert.equal(w.climbs.length, 0)
})

test('real mine controller opens an intermediate door from the old ladder, takes the ore, and keeps the deeper exit', async t => {
  const w = require('./helpers/branch-mine-world').createMineWorld(t)
  const { addBetween } = require('../src/modes/mining/mine-between')
  const { requestMine } = require('../src/modes/mining/mine-controller')
  const { branch, ctx, plan } = w
  Object.assign(plan, createMineGeometry({ scope: plan.scope, anchor: { x: 0, z: 0 }, direction: 'east',
    surfaceY: 70, upperY: 16, lowerY: -55, width: 12, length: 12, progressive: true }))
  for (let y = -55; y <= 70; y++) w.put({ ...plan.shaft.ladder, y }, 'ladder', { facing_direction: plan.shaft.ladder.face })
  w.put({ ...plan.shaft.ladder.support, y: 70 }, 'cobblestone')
  const lower = plan.shaft.landings.find(row => row.layer === 'lower')
  for (const p of lower.clear) w.put(p, 'air')
  for (const entry of lower.floor) w.put(entry.position, 'cobblestone_slab', { 'minecraft:vertical_half': 'bottom' })
  for (let u = 2; u <= 6; u++) {
    w.put(point(plan, u, -56, 5), 'cobblestone_slab', { 'minecraft:vertical_half': 'bottom' })
    for (const y of [-55, -54, -53]) w.put(point(plan, u, y, 5), 'air')
  }
  w.setFeet({ x: 6.5, y: -55.5, z: 5.5 })
  for (const u of [7, 8]) for (const v of [5, 6]) w.put(point(plan, u, -27, v), 'diamond_ore')
  branch.shaft = { depth: -55, dugDepth: -55, landings: { lower: true }, entry: true }
  branch.lobbyReady = { lower: true }
  branch.progress = Object.fromEntries(plan.layers.map(({ id }) => [id, createMineState(plan, { layer: id })]))
  branch.progress.lower.cursor = branch.progress.lower.stepCount
  branch.request = { layer: 'lower', resource: 'diamond', targetHeld: 1, requester: 'early' }
  ctx.shared.expeditionStarterOnly = true
  const save = ctx.saveMine
  ctx.saveMine = async () => {
    if (branch.plan !== plan) Object.assign(plan, structuredClone(branch.plan))
    return save()
  }
  const added = await addBetween(ctx, branch, mineSteps(plan, { layer: 'lower' }), branch.progress.lower)
  assert.equal(added?.code, 'MINE_DIAMOND_LEVEL_PLANNED')
  let out
  for (let i = 0; i < 40; i++) {
    out = await requestMine(ctx, { resource: 'diamond', targetHeld: 1 })
    assert.ok(['completed', 'partial'].includes(out.result?.status), JSON.stringify({ i, out, feet: w.feet(), intent: branch.intent, lines: w.lines.slice(-2) }))
    if (out.done) break
  }
  assert.equal(out?.done, true, JSON.stringify(out))
  assert.ok(w.items.some(i => i.name === 'minecraft:diamond' && i.count > 0))
  assert.equal(branch.shaft.landings['layer-2'], true)
  assert.ok(w.climbs.some(c => c.midLadderStop))
  assert.equal(branch.shaft.depth, -55)
  assert.ok(w.feet().y >= 69.9)
})
