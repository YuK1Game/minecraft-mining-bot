'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { createMineGeometry, mineSteps, stepCells, key } = require('../src/modes/mining/mine-geometry')
const { createMineState, resumeMineState, advanceMineState, skipMineSegment } = require('../src/modes/mining/mine-state')
const { expediteMine, saveOreOrder } = require('../src/modes/mining/mine-expedite')
const { createMineWorld } = require('./helpers/branch-mine-world')

const layer = 'lower'
function fixture (direction) {
  const plan = createMineGeometry({ scope: { profile: 'test', realmId: 'r', dimension: 'overworld' },
    anchor: { x: -60, z: 0 }, direction, surfaceY: 70, upperY: 18, lowerY: 12, width: 64, length: 64, progressive: true })
  const basic = mineSteps(plan, { layer })
  const ids = [...new Set(basic.filter(s => s.kind === 'branch').map(s => s.segmentId))]
  const first = ids[9], second = ids[16]
  plan.layers[1].branchPriority = [second, first]
  const original = mineSteps(plan, { layer })
  const targets = [first, second].map(segmentId => original.find(s => s.segmentId === segmentId && s.offset === 3))
  plan.evaluation = { source: 'current_received_world', targetLayer: layer, oreUnion: targets.map(step => ({
    position: stepCells(plan, step).clear[0], resource: 'raw_iron'
  })) }
  const cursor = original.findIndex(s => s.kind === 'branch') + 2
  const saved = { ...createMineState(plan, { layer }), cursor, confirmedSteps: cursor, status: 'building' }
  const branch = { plan: Object.freeze(plan), progress: { lower: saved }, request: { resource: 'raw_iron', layer } }
  return { branch, original, saved, first, second, plan }
}

test('focus the remaining mine on received ore while retaining the exact current step, history and every unworked tail', () => {
  for (const direction of ['east', 'west', 'north', 'south']) {
    const { branch, original, saved, first, second, plan } = fixture(direction)
    const next = expediteMine(branch, layer, 'raw_iron')
    const steps = mineSteps(next.plan, { layer })
    assert.deepEqual(steps.slice(0, saved.cursor + 1), original.slice(0, saved.cursor + 1))
    assert.deepEqual(mineSteps(next.plan, { layer: 'upper' }), mineSteps(plan, { layer: 'upper' }))
    assert.equal(next.progress.cursor, saved.cursor)
    assert.equal(next.progress.confirmedSteps, saved.confirmedSteps)
    assert.equal(steps.length, original.length)
    assert.deepEqual(new Set(steps.map(s => s.id)), new Set(original.map(s => s.id)))
    assert.equal(steps.slice(saved.cursor + 1).find(s => s.kind === 'branch').segmentId, first)
    assert.ok(steps.findIndex(s => s.segmentId === second) < steps.findIndex(s => s.segmentId === first && s.offset === 6))
    const open = new Set(plan.shaft.landings.find(l => l.layer === layer).clear.map(key))
    const offsets = new Map()
    for (const step of steps) {
      assert.equal(step.offset, offsets.get(step.segmentId) ?? 0)
      offsets.set(step.segmentId, step.offset + step.count)
      const cells = stepCells(next.plan, step), a = cells.approach
      assert.ok(open.has(key({ x: Math.floor(a.x), y: Math.ceil(a.y), z: Math.floor(a.z) })), step.id)
      for (const p of cells.clear) open.add(key(p))
    }
    assert.throws(() => resumeMineState(saved, { plan: next.plan, scope: plan.scope }), /ORDER_CHANGED/)
    const resumed = resumeMineState(next.progress, { plan: next.plan, scope: plan.scope })
    const step = steps[saved.cursor], liveScope = 'connection'
    const receipt = { liveScope, planId: next.plan.id, stepId: step.id, serverConfirmed: true, receivedAir: true, walkConfirmed: true, finishConfirmed: true, cursor: saved.cursor }
    const advanced = advanceMineState(resumed, receipt, { step, liveScope, plan: next.plan })
    assert.equal(advanced.cursor, saved.cursor + 1)
    const atFirst = { ...advanced, cursor: steps.findIndex(s => s.segmentId === first) }
    const closed = skipMineSegment(atFirst, { plan: next.plan, segmentId: first, code: 'MINE_HAZARD', attempts: 3, liveScope })
    assert.equal(closed.blocked.length, 2, 'both a hazardous approach and its later tail stay sealed')
    assert.equal(expediteMine({ ...branch, plan: next.plan, progress: { lower: next.progress } }, layer, 'raw_iron'), null)
  }
})

test('no ore schedule changes while work is pending, a closure extends ahead, or the observation belongs elsewhere', () => {
  const { branch, saved } = fixture('north')
  for (const field of ['segmentTask', 'intent', 'vein', 'pendingAction']) {
    assert.equal(expediteMine({ ...branch, [field]: {} }, layer, 'raw_iron'), null)
  }
  assert.equal(expediteMine(branch, layer, 'diamond'), null)
  saved.blocked = [{ fromCursor: saved.cursor + 3, toCursor: saved.cursor + 5 }]
  assert.equal(expediteMine(branch, layer, 'raw_iron'), null)
})

test('after losing equipment, a received vein on the old upper floor takes priority without skipping the active cut', async t => {
  const w = createMineWorld(t)
  const { ctx } = w, { plan } = fixture('south')
  const id = 'upper', original = mineSteps(plan, { layer: id })
  const cursor = original.findIndex(step => step.kind === 'main')
  const target = original.find((step, i) => i > cursor + 30 && step.kind === 'branch' && step.offset === 3)
  const ore = stepCells(plan, target).clear[0]
  const progress = { ...createMineState(plan, { layer: id }), cursor, confirmedSteps: cursor, status: 'building' }
  const branch = { plan, progress: { [id]: progress }, request: { requester: 'nether', resource: 'raw_iron', targetHeld: 24, layer: id },
    lobbyReady: { [id]: true }, shaft: { landings: { [id]: true } } }
  ctx.shared.expeditionStarterOnly = true
  ctx.memory.stage = 'nether'
  ctx.memory.early.mine.branch = branch
  ctx.getFeet = () => plan.shaft.landings.find(l => l.layer === id).stand
  ctx.saveMine = async () => false
  w.put(ore, 'iron_ore')
  const run = () => saveOreOrder(ctx, branch, id, 'raw_iron')
  branch.vein = {}
  assert.equal(await run(), null)
  delete branch.vein
  assert.equal((await run())?.code, 'MINE_CHECKPOINT')
  assert.equal(branch.plan, plan)
  assert.equal(branch.progress[id], progress)
  let written
  ctx.saveMine = async () => { written = structuredClone(branch); return true }
  const out = await run()
  assert.equal(out?.code, 'MINE_ORE_ORDER_SAVED')
  assert.match(out.detail, /鉄鉱石/)
  assert.notEqual(out.serverConfirmed, true)
  const steps = mineSteps(written.plan, { layer: id })
  assert.ok(steps.findIndex(s => s.id === target.id) < original.indexOf(target))
  assert.equal(written.plan.layers[0].oreRoute.resource, 'raw_iron')
  assert.equal(written.plan.layers[0].lastDiamondStep, undefined)
  assert.deepEqual(steps.slice(0, cursor + 1), original.slice(0, cursor + 1))
  assert.deepEqual(steps.map(s => s.id).sort(), original.map(s => s.id).sort())
  assert.equal(resumeMineState(written.progress[id], { plan: written.plan, scope: plan.scope }).cursor, cursor)
  assert.equal(await run(), null)
  assert.equal(w.digs.length, 0)
})

test('a refit order follows an observed branch through mining, inventory increase and the return climb', async t => {
  const w = createMineWorld(t)
  w.plan.schedule = { upper: 'progressive_v1' }
  w.branch.progress.upper = createMineState(w.plan, { layer: 'upper' })
  w.ctx.shared.expeditionStarterOnly = true
  w.ctx.memory.stage = 'nether'
  const steps = mineSteps(w.plan, { layer: 'upper' })
  const wanted = steps.find(s => s.id === 'upper:branch-10-right:3')
  const offRoute = steps.find(s => s.kind === 'branch')
  const ore = stepCells(w.plan, wanted).clear.find(p => p.y === 66)
  w.put(ore, 'iron_ore')
  const { requestMine } = require('../src/modes/mining/mine-controller')
  let seen = false, out
  for (let i = 0; i < 120 && !out?.done; i++) {
    out = await requestMine(w.ctx, { resource: 'raw_iron', targetHeld: 1, requester: 'nether' })
    if (out.result?.code === 'MINE_ORE_ORDER_SAVED') {
      assert.equal(out.done, false)
      assert.equal(w.items.some(row => row.name === 'minecraft:raw_iron' && row.count > 0), false)
      seen = true
    }
  }
  assert.equal(out?.done, true, JSON.stringify({ out, last: w.lines.slice(-3) }))
  assert.ok(seen)
  assert.ok(w.digs.some(d => key(d.target) === key(ore)))
  assert.equal(w.digs.some(d => stepCells(w.plan, offRoute).clear.some(p => key(p) === key(d.target))), false)
  assert.equal(w.items.find(row => row.name === 'minecraft:raw_iron')?.count, 1)
  assert.ok(w.feet().y >= w.plan.shaft.topY)
})

test('an iron refit without a new seam resumes an unfinished observed approach on another open floor', async t => {
  const { ctx, digs } = createMineWorld(t)
  const { plan } = fixture('south')
  const { layerOf } = require('../src/modes/mining/mine-layers')
  const first = 'upper', other = 'lower'
  const order = mineSteps(plan, { layer: other })
  const cursor = order.findIndex(s => s.kind === 'branch') + 1, end = order[cursor + 3]
  plan.layers[1].resources = ['raw_iron', 'coal']
  plan.layers[1].oreRoute = { resource: 'raw_iron', ends: {}, start: 0,
    followUps: [{ start: cursor - 1, ends: { [end.segmentId]: end.offset } }] }
  const active = createMineState(plan, { layer: first }), saved = createMineState(plan, { layer: other })
  Object.assign(active, { cursor: 30, confirmedSteps: 30 })
  Object.assign(saved, { cursor, confirmedSteps: cursor })
  const branch = { plan, progress: { upper: active, lower: saved },
    request: { requester: 'nether', resource: 'raw_iron', targetHeld: 20, layer: first },
    lobbyReady: { upper: true, lower: true }, shaft: { landings: { upper: true, lower: true } } }
  ctx.memory.stage = 'nether'
  ctx.memory.nether = { roundTrip: true }
  ctx.shared.expeditionStarterOnly = true
  ctx.memory.early.mine.branch = branch
  ctx.getFeet = () => plan.shaft.landings.find(l => l.layer === first).stand
  ctx.saveMine = async () => false
  assert.equal((await saveOreOrder(ctx, branch, first, 'raw_iron')).code, 'MINE_CHECKPOINT')
  assert.equal(branch.resumedIron, undefined)
  assert.equal(branch.request.layer, first)
  assert.equal(layerOf(branch, 'raw_iron'), first)
  ctx.saveMine = async () => true
  const out = await saveOreOrder(ctx, branch, first, 'raw_iron')
  assert.equal(out?.code, 'MINE_IRON_LEVEL_RESUMED')
  assert.equal(layerOf(branch, 'raw_iron'), other)
  assert.equal(branch.request.layer, other)
  assert.equal(saved.cursor, cursor)
  assert.equal(active.cursor, 30)
  assert.equal(digs.length, 0)
  saved.cursor = cursor + 4
  assert.equal(layerOf(branch, 'raw_iron'), other, 'the vein is checked after the last cut')
  saved.cursor++
  assert.equal(layerOf(branch, 'raw_iron'), other, 'an extra night section cannot replace the vein check')
  delete branch.resumedIron
  assert.equal(layerOf(branch, 'raw_iron'), first)
})

test('a refit with no reachable iron in view can fuel the next cuts from a short received coal approach', async t => {
  const w = createMineWorld(t)
  const { ctx } = w, { plan } = fixture('south'), id = 'upper'
  const original = mineSteps(plan, { layer: id })
  const cursor = original.findIndex(s => s.kind === 'branch') + 1
  const target = original.find((s, i) => i > cursor && s.kind === 'branch' && s.offset === 0)
  const earlier = original[cursor - 1]
  plan.layers[0].oreRoute = { start: 0, resource: 'raw_iron', ends: {} }
  const progress = { ...createMineState(plan, { layer: id }), cursor, confirmedSteps: cursor, status: 'building',
    receipts: [{ cursor: cursor - 1, stepId: earlier.id, serverConfirmed: true }] }
  const request = { requester: 'nether', resource: 'raw_iron', targetHeld: 20, layer: id }
  const branch = { plan, progress: { [id]: progress }, request, lobbyReady: { [id]: true }, shaft: { landings: { [id]: true } } }
  ctx.shared.expeditionStarterOnly = true
  ctx.memory.stage = 'nether'
  ctx.memory.nether = { roundTrip: true }
  ctx.memory.early.mine.branch = branch
  ctx.getFeet = () => plan.shaft.landings.find(l => l.layer === id).stand
  ctx.saveMine = async () => true
  const torch = { name: 'minecraft:torch', count: 8 }
  ctx.runtime.inventory = () => ({ known: true, items: [torch, { name: 'minecraft:stick', count: 6 }] })
  w.put(stepCells(plan, target).clear[0], 'coal_ore')
  assert.equal(await saveOreOrder(ctx, branch, id, 'raw_iron'), null)
  torch.count = 4
  const saved = await saveOreOrder(ctx, branch, id, 'raw_iron')
  assert.equal(saved?.code, 'MINE_ORE_ORDER_SAVED')
  assert.match(saved.detail, /石炭/)
  assert.equal(branch.request, request)
  const ordered = mineSteps(branch.plan, { layer: id })
  assert.deepEqual(ordered.slice(0, cursor), original.slice(0, cursor))
  assert.equal(ordered[cursor].id, target.id)
  assert.equal(branch.plan.layers[0].oreRoute.followUps.at(-1).resource, 'coal')
  assert.equal(resumeMineState(branch.progress[id], { plan: branch.plan, scope: plan.scope }).cursor, cursor)
  assert.equal(w.digs.length, 0)
})

for (const stage of ['nether', 'stronghold']) test(stage + ' after a completed refit cut a fresh seam can precede an untouched distant branch, also on a well used floor', async t => {
  const w = createMineWorld(t)
  const { ctx } = w, { plan } = fixture('south')
  const id = 'upper', floor = plan.layers[0]
  const original = mineSteps(plan, { layer: id })
  const cursor = original.findIndex(s => s.kind === 'branch') + 1
  const target = original.find((s, i) => i > cursor + 30 && s.kind === 'branch' && s.offset === 3)
  const earlier = original[cursor - 1]
  floor.oreRoute = { start: 0, resource: 'raw_iron', ends: {}, followUps: Array.from({ length: 12 }, () =>
    ({ start: cursor - 1, ends: { [earlier.segmentId]: earlier.offset } })) }
  const progress = { ...createMineState(plan, { layer: id }), cursor, confirmedSteps: cursor, status: 'building',
    receipts: [{ cursor: cursor - 1, stepId: earlier.id, serverConfirmed: true }] }
  const branch = { plan, progress: { [id]: progress }, request: { requester: 'nether', resource: 'raw_iron', targetHeld: 24, layer: id },
    lobbyReady: { [id]: true }, shaft: { landings: { [id]: true } } }
  ctx.shared.expeditionStarterOnly = true
  ctx.memory.stage = 'nether'
  ctx.memory.nether = { roundTrip: true }
  ctx.memory.early.mine.branch = branch
  ctx.getFeet = () => plan.shaft.landings.find(l => l.layer === id).stand
  ctx.saveMine = async () => true
  w.put(stepCells(plan, target).clear[0], 'iron_ore')
  ctx.memory.stage = branch.request.requester = stage
  branch.segmentTask = { stepId: original[cursor].id }
  assert.equal(await saveOreOrder(ctx, branch, id, 'raw_iron'), null)
  delete branch.segmentTask
  assert.equal((await saveOreOrder(ctx, branch, id, 'raw_iron'))?.code, 'MINE_ORE_ORDER_SAVED')
  const ordered = mineSteps(branch.plan, { layer: id })
  assert.deepEqual(ordered.slice(0, cursor), original.slice(0, cursor))
  assert.notEqual(ordered[cursor].id, original[cursor].id)
  assert.ok(ordered.findIndex(s => s.id === target.id) < ordered.findIndex(s => s.id === original[cursor].id))
  assert.deepEqual(ordered.map(s => s.id).sort(), original.map(s => s.id).sort())
  assert.equal(resumeMineState(branch.progress[id], { plan: branch.plan, scope: plan.scope }).cursor, cursor)
  assert.equal(w.digs.length, 0)
})

test('2026-12-31 20:15 JST: before the Nether round trip a thirteenth iron approach is still taken', async t => {
  const w = createMineWorld(t)
  const { ctx } = w, { plan } = fixture('south')
  const id = 'upper', floor = plan.layers[0]
  const original = mineSteps(plan, { layer: id })
  const cursor = original.findIndex(s => s.kind === 'branch') + 1
  const target = original.find((s, i) => i > cursor + 30 && s.kind === 'branch' && s.offset === 3)
  const earlier = original[cursor - 1]
  floor.oreRoute = { start: 0, resource: 'raw_iron', ends: {}, followUps: Array.from({ length: 12 }, () =>
    ({ start: cursor - 1, ends: { [earlier.segmentId]: earlier.offset } })) }
  const progress = { ...createMineState(plan, { layer: id }), cursor, confirmedSteps: cursor, status: 'building',
    receipts: [{ cursor: cursor - 1, stepId: earlier.id, serverConfirmed: true }] }
  const branch = { plan, progress: { [id]: progress }, request: { requester: 'nether', resource: 'raw_iron', targetHeld: 24, layer: id },
    lobbyReady: { [id]: true }, shaft: { landings: { [id]: true } } }
  ctx.shared.expeditionStarterOnly = true
  ctx.memory.stage = 'nether'
  ctx.memory.nether = {}
  ctx.memory.early.mine.branch = branch
  ctx.getFeet = () => plan.shaft.landings.find(l => l.layer === id).stand
  ctx.saveMine = async () => true
  w.put(stepCells(plan, target).clear[0], 'iron_ore')
  const saved = await saveOreOrder(ctx, branch, id, 'raw_iron')
  assert.equal(saved?.code, 'MINE_ORE_ORDER_SAVED')
  assert.equal(branch.plan.layers[0].oreRoute.followUps.length, 13)
  assert.deepEqual(branch.plan.layers[0].oreRoute.followUps.at(-1).ends, { [target.segmentId]: target.offset })
  assert.equal(w.digs.length, 0)
})

test('2026-12-31 22:00 JST: a given-up branch tail ahead does not hide the iron behind it, and stays given up', async t => {
  const w = createMineWorld(t)
  const { ctx } = w, { plan } = fixture('south')
  const id = 'upper', done = { segmentId: 'x', code: 'OLD', fromCursor: 0, toCursor: 1 }
  const original = mineSteps(plan, { layer: id })
  const cursor = original.findIndex(s => s.kind === 'branch') + 1
  const from = original.findIndex((s, i) => i > cursor + 4 && s.kind === 'branch' && s.segmentId !== original[cursor].segmentId && s.offset === 3)
  const tailId = original[from].segmentId
  let to = from
  while (original[to].segmentId === tailId) to++
  const target = original.find((s, i) => i > to && s.kind === 'branch' && s.segmentId !== tailId && s.offset === 3)
  const sealed = original.slice(from, to).map(s => s.id)
  const earlier = original[cursor - 1]
  const progress = { ...createMineState(plan, { layer: id }), cursor, confirmedSteps: cursor, status: 'building',
    blocked: [done, { segmentId: tailId, code: 'MINE_FINISH_STAND_UNAVAILABLE', attempts: 3, fromCursor: from, toCursor: to }],
    receipts: [{ cursor: cursor - 1, stepId: earlier.id, serverConfirmed: true }] }
  const branch = { plan, progress: { [id]: progress }, request: { requester: 'nether', resource: 'raw_iron', targetHeld: 24, layer: id },
    lobbyReady: { [id]: true }, shaft: { landings: { [id]: true } } }
  ctx.shared.expeditionStarterOnly = true
  ctx.memory.stage = 'nether'
  ctx.memory.nether = {}
  ctx.memory.early.mine.branch = branch
  ctx.getFeet = () => plan.shaft.landings.find(l => l.layer === id).stand
  ctx.saveMine = async () => true
  w.put(stepCells(plan, target).clear[0], 'iron_ore')
  const saved = await saveOreOrder(ctx, branch, id, 'raw_iron')
  assert.equal(saved?.code, 'MINE_ORE_ORDER_SAVED')
  const ordered = mineSteps(branch.plan, { layer: id }), now = branch.progress[id].blocked
  assert.ok(ordered.findIndex(s => s.id === target.id) < from)
  assert.deepEqual(now[0], done)
  assert.notEqual(now[1].fromCursor, from)
  assert.deepEqual(ordered.slice(now[1].fromCursor, now[1].toCursor).map(s => s.id), sealed)
  assert.equal(resumeMineState(branch.progress[id], { plan: branch.plan, scope: plan.scope }).cursor, cursor)
  assert.equal(w.digs.length, 0)
})

test('Nether gold on a finished diamond route keeps the old diamond order and schedules only new verified cuts', async t => {
  const w = createMineWorld(t)
  const { ctx } = w, { plan } = fixture('east')
  const id = 'lower', level = plan.layers.find(l => l.id === id)
  const first = mineSteps(plan, { layer: id }).find(s => s.kind === 'branch')
  level.oreRoute = { start: 0, resource: 'diamond', ends: { [first.segmentId]: first.offset } }
  const original = mineSteps(plan, { layer: id })
  const cursor = original.findIndex(s => s.id === first.id) + 1
  const target = original.find((s, i) => i > cursor + 30 && s.kind === 'branch' && s.offset === 3)
  const progress = { ...createMineState(plan, { layer: id }), cursor, confirmedSteps: cursor, status: 'building' }
  const branch = { plan, progress: { [id]: progress }, request: { requester: 'nether', resource: 'raw_gold', targetHeld: 4, layer: id },
    lobbyReady: { [id]: true }, shaft: { landings: { [id]: true } } }
  ctx.shared.expeditionStarterOnly = true
  ctx.memory.stage = 'nether'
  ctx.memory.nether = { roundTrip: true }
  ctx.memory.early.mine.branch = branch
  ctx.getFeet = () => plan.shaft.landings.find(l => l.layer === id).stand
  ctx.saveMine = async () => true
  w.put(stepCells(plan, target).clear[0], 'deepslate_gold_ore')
  const scan = () => saveOreOrder(ctx, branch, id, 'raw_gold')
  level.lastDiamondStep = original.at(-1).id
  assert.equal(await scan(), null, 'do not supersede an outstanding diamond cut')
  level.lastDiamondStep = first.id
  const out = await scan()
  assert.equal(out?.code, 'MINE_ORE_ORDER_SAVED')
  assert.match(out.detail, /金鉱石/)
  const updated = branch.plan.layers.find(l => l.id === id)
  assert.equal(updated.oreRoute.resource, 'diamond')
  assert.equal(updated.lastDiamondStep, first.id)
  assert.equal(updated.oreRoute.followUps.at(-1).resource, 'raw_gold')
  const steps = mineSteps(branch.plan, { layer: id })
  assert.deepEqual(steps.slice(0, cursor), original.slice(0, cursor))
  assert.ok(steps.findIndex(s => s.id === target.id) < original.indexOf(target))
  assert.deepEqual(steps.map(s => s.id).sort(), original.map(s => s.id).sort())
  assert.equal(resumeMineState(branch.progress[id], { plan: branch.plan, scope: plan.scope }).cursor, cursor)
  assert.equal(await scan(), null)
  assert.equal(w.digs.length, 0)
})

test('a new gold order uses the shallowest commissioned deep room and honours its existing pair and a resumed order', () => {
  const { layerOf } = require('../src/modes/mining/mine-layers')
  const { commissioningPlan } = require('../src/modes/mining/mine-commissioning')
  const { extendMineGeometry } = require('../src/modes/mining/mine-geometry')
  const original = createMineGeometry({ scope: { profile: 'test', realmId: 'r', dimension: 'overworld' },
    anchor: { x: -60, z: 0 }, direction: 'south', surfaceY: 70, upperY: 18, lowerY: -55, width: 128, length: 128, progressive: true })
  const plan = extendMineGeometry(original, { lowerY: -17, between: true, resources: ['diamond', 'raw_gold'] })
  const level = plan.layers.at(-1), id = level.id
  level.oreRoute = { resource: 'diamond', start: 0, ends: {} }
  const branch = { plan, progress: { [id]: createMineState(plan, { layer: id }) },
    request: { requester: 'nether', resource: 'raw_iron', layer: 'upper' },
    lobbyReady: { [id]: true }, shaft: { landings: {} } }
  assert.equal(layerOf(branch, 'raw_gold'), 'lower')
  branch.shaft.landings[id] = true
  assert.equal(layerOf(branch, 'raw_gold'), id)
  branch.request = { requester: 'nether', resource: 'raw_gold', layer: id }
  assert.equal(commissioningPlan(plan, id, { branch }).limit, 1)
  branch.request.layer = 'lower'
  assert.equal(layerOf(branch, 'raw_gold'), 'lower')
})

test('the miner can collect scheduled iron over a one-column wall pocket and close both openings', async t => {
  const w = createMineWorld(t)
  const { upper, held } = require('./helpers/branch-mine-recovery')
  const { workVein } = require('../src/modes/mining/mine-veins')
  await upper(w)
  w.ctx.shared.expeditionStarterOnly = true
  w.setFeet({ x: 9.5, y: 65.5, z: 6.5 })
  w.branch.request = { resource: 'raw_iron', targetHeld: 12, layer: 'upper', requester: 'nether' }
  const cells = stepCells(w.plan, mineSteps(w.plan, { layer: 'upper' }).filter(s => s.kind === 'main')[1])
  const before = held(w, 'raw_iron')
  w.put({ x: 9, y: 68, z: 7 }, 'iron_ore')
  let out
  for (let i = 0; i < 10; i++) {
    out = await workVein(w.ctx, w.branch, i ? null : cells)
    if (out.code !== 'MINE_VEIN_ADVANCED') break
  }
  assert.equal(out.code, 'MINE_VEIN_CLOSED')
  assert.equal(held(w, 'raw_iron'), before + 1)
  for (const y of [66, 67, 68]) assert.equal(w.getBlock(9, y, 7).name, 'minecraft:cobblestone')
})

test('only a durable checkpoint can change the future order and it carries no excavation receipt', async t => {
  const { ctx } = createMineWorld(t)
  const { branch, saved, plan } = fixture('west')
  ctx.shared.expeditionStarterOnly = true
  ctx.memory.early.mine.branch = branch
  let written
  ctx.saveMine = async () => false
  const fail = await saveOreOrder(ctx, branch, layer, 'raw_iron')
  assert.equal(fail.code, 'MINE_CHECKPOINT')
  assert.equal(branch.plan, plan)
  assert.equal(branch.progress[layer], saved)
  ctx.saveMine = async () => { written = structuredClone(branch); return true }
  const out = await saveOreOrder(ctx, branch, layer, 'raw_iron')
  assert.equal(out.code, 'MINE_ORE_ORDER_SAVED')
  assert.notEqual(out.serverConfirmed, true)
  assert.deepEqual(written.progress[layer].receipts, saved.receipts)
  assert.equal(written.progress[layer].confirmedSteps, saved.confirmedSteps)
  assert.equal(resumeMineState(written.progress[layer], { plan: written.plan, scope: plan.scope }).cursor, saved.cursor)
})
