'use strict'

// Live 2026-12-25 03:40-05:50 JST, plan 3ca68b347d83f0d158a9: the mine's only level stood at Y48 (surface Y112), where
// a chunk holds about a third of the iron it holds at Y16; five iron ores came in two hours of corridor, and the shield
// and the iron armour asked 24.
const test = require('node:test'), assert = require('node:assert/strict')
const { plannerWorld } = require('./helpers/branch-mine-planner-world')
const { planMineExtension } = require('../src/modes/mining/mine-extension')
const { createMineGeometry, extendMineGeometry, mineSteps, stepCells, point } = require('../src/modes/mining/mine-geometry')
const { mineWorldScope, createMineState } = require('../src/modes/mining/mine-state')
const { layerOf, IRON_BAND } = require('../src/modes/mining/mine-layers')
const { addIronBand, bandWanted, bandCells, RETRY_MS, OBSERVE_RETRY_MS } = require('../src/modes/mining/mine-iron-band')
const { footprint, protectedByWorkings } = require('../src/modes/mining/mine-kept')
const { protectedBySites } = require('../src/modes/mining/mine-sites')
const { upper48, ores } = require('./helpers/branch-mine-upper-level')

test('a revived shaft prefers its last surveyed iron landing over an unsurveyed high floor', () => {
  const layers = [48, 16, 32, 0].map((y, i) => ({ id: 'l' + i, y, resources: ['raw_iron'],
    oreRoute: { resource: 'raw_iron', ends: { seam: 3 } } }))
  const progress = Object.fromEntries(layers.map(({ id }) => [id, { cursor: 20, stepCount: 100, confirmedSteps: 12 }]))
  progress.l1.cursor = 100
  const branch = { plan: { layers }, progress, revived: true, shaft: { landings: { l0: true, l1: true, l2: true, l3: true } },
    request: { resource: 'raw_iron', layer: 'l0' } }
  for (const key of ['segmentTask', 'pendingAction', 'intent', 'vein']) {
    branch[key] = {}
    assert.equal(layerOf(branch, 'raw_iron'), 'l0')
    delete branch[key]
  }
  assert.equal(layerOf(branch, 'raw_iron'), 'l3')
  delete branch.shaft.landings.l3
  assert.equal(layerOf(branch, 'raw_iron'), 'l2')
  delete layers[2].oreRoute
  assert.equal(layerOf(branch, 'raw_iron'), 'l0')
})

function mineCtx (f, plan, { items = [], feet = plan.shaft.approach, now = () => 0, saveMine = async () => true, observe = null } = {}) {
  const upper = createMineState(plan, { layer: 'upper' })
  upper.cursor = 3; upper.confirmedSteps = 3; upper.status = 'building'
  const branch = { plan, progress: { upper }, shaft: { depth: 48, landings: { upper: true }, entry: true }, storage: { pairs: {} }, request: { resource: 'raw_iron', targetHeld: 3, layer: 'upper' } }
  const lines = [], saved = []
  const ctx = { shared: {}, memory: { early: { mine: { branch, sites: [] } } }, cancelled: () => false, getFeet: () => feet, getBlock: f.world.getBlock, now, log: line => lines.push(line),
    runtime: { mineState: f.getState, inventory: () => ({ known: true, items }), host: () => ({ world: f.world }) },
    saveMine: async () => { saved.push(structuredClone(branch)); return saveMine() }, sleep: async () => {}, ...(observe ? { minePorts: { observe } } : {}) }
  return { ctx, branch, lines, saved }
}
const IRON = { resource: 'raw_iron', targetHeld: 24 }

test('the new iron level starts from the connected branch with reachable observed iron', async () => {
  const f = plannerWorld(), plan = upper48(f)
  const next = extendMineGeometry(plan, { lowerY: 12, stacked: true })
  const steps = mineSteps(next, { layer: 'lower' })
  const wanted = steps.filter(s => s.kind === 'branch').at(-1)
  const ore = stepCells(next, wanted).clear[0]
  f.put(ore, 'iron_ore')
  const r = await planMineExtension({ ...f, plan, resource: 'raw_iron', targetCount: 1, band: { low: 12, high: 12 } })
  assert.equal(r.status, 'planned')
  const order = mineSteps(r.plan, { layer: 'lower' })
  assert.equal(order.find(s => s.kind === 'branch').segmentId, wanted.segmentId)
  assert.equal(r.plan.evaluation.requiredPrefix.steps, order.findIndex(s => s.id === wanted.id) + 1)
})

test('a worked-out iron band yields to a shaft with room to survey it and the nearer high floor cannot pull it back', () => {
  const { nearest, nearerSite } = require('../src/modes/mining/mine-revive')
  const scope = upper48(plannerWorld()).scope
  function site (x, full) {
    let plan = createMineGeometry({ scope, anchor: { x, z: 0 }, direction: 'east',
      surfaceY: 72, upperY: 48, lowerY: -55, width: 48, length: 48, progressive: true })
    if (full) for (const y of [-49, -43, -37, -31, -25, -19, -13, -7, 12, 18]) {
      plan = extendMineGeometry(plan, { lowerY: y, between: true, stacked: y > 0 })
    }
    const progress = Object.fromEntries(plan.layers.map(l => [l.id, createMineState(plan, { layer: l.id })]))
    for (const [id, p] of Object.entries(progress)) {
      p.cursor = id === 'upper' ? Math.min(p.stepCount - 1, 160) : p.stepCount
      p.confirmedSteps = p.cursor
    }
    return { plan, progress, shaft: { depth: -55, landings: { lower: true } },
      request: { resource: 'raw_iron', requester: 'stronghold', layer: 'upper', targetHeld: 14 } }
  }
  const old = site(0, true), other = site(160, false), home = old.plan.shaft.approach
  const choose = () => nearerSite([other], scope, home, old.plan, 'raw_iron', old)
  assert.equal(choose(), other)
  assert.equal(nearest([old, other], scope, home, 'raw_iron')[0], other)
  assert.equal(nearerSite([old], scope, home, other.plan, 'raw_iron', other), null)
  old.segmentTask = { layer: 'upper' }
  assert.equal(choose(), null)
})

test('a diamond-only upper layout and exhausted deep iron approach still allow surveying a middle landing', async () => {
  const f = plannerWorld()
  const plan = extendMineGeometry(extendMineGeometry(upper48(f), { lowerY: -44 }), { lowerY: -56, stacked: true })
  const { ctx, branch } = mineCtx(f, plan)
  plan.layers[0].resources = []
  ctx.shared.expeditionStarterOnly = true
  Object.assign(ctx.memory, { stage: 'stronghold', nether: { roundTrip: true }, stronghold: {} })
  const last = plan.layers.at(-1)
  branch.request = { resource: 'raw_iron', targetHeld: 9, layer: last.id, requester: 'stronghold' }
  branch.shaft = { depth: -56, landings: { lower: true, [last.id]: true } }
  const steps = mineSteps(plan, { layer: last.id })
  const end = steps.findIndex(s => s.kind === 'branch')
  last.oreRoute = { resource: 'raw_iron', start: 0, ends: { [steps[end].segmentId]: steps[end].offset } }
  for (const l of plan.layers.slice(1)) branch.progress[l.id] = createMineState(plan, { layer: l.id })
  branch.progress[last.id].cursor = end
  assert.equal(bandWanted(ctx, branch, branch.request), false)
  branch.progress[last.id].cursor++
  assert.equal(bandWanted(ctx, branch, branch.request), true)
  for (let y = -56; y < 48; y++) f.put({ ...plan.shaft.ladder, y }, 'ladder')
  ores(f, plan, 16)
  await addIronBand(ctx, branch, branch.request)
  assert.ok(Math.abs(branch.plan.layers.at(-1).y - 16) <= 1)
  assert.equal(branch.plan.shaft.bottomY, -56)
})

test('a first iron order after the diamond shaft can use a received intermediate vein before starting an unbuilt high floor', async () => {
  const f = plannerWorld()
  const plan = extendMineGeometry(upper48(f), { lowerY: -55 })
  const { ctx, branch } = mineCtx(f, plan)
  ctx.shared.expeditionStarterOnly = true
  ctx.memory.stage = 'stronghold'
  ctx.memory.nether = { roundTrip: true }
  ctx.memory.stronghold = {}
  branch.request.requester = 'stronghold'
  branch.shaft.depth = -55
  branch.shaft.landings = { lower: true }
  branch.progress.lower = createMineState(plan, { layer: 'lower' })
  branch.progress.upper = createMineState(plan, { layer: 'upper' })
  for (let y = -55; y < 48; y++) f.put({ ...plan.shaft.ladder, y }, 'ladder')
  ores(f, plan, 16)
  assert.equal(bandWanted(ctx, branch, IRON), true)
  assert.equal(await addIronBand(ctx, branch, IRON), null)
  const added = branch.plan.layers.at(-1)
  assert.ok(Math.abs(added.y - 16) <= 1)
  assert.equal(branch.plan.shaft.bottomY, -55)
  assert.equal(branch.progress.upper.cursor, 0)
  assert.equal(branch.progress[added.id].confirmedSteps, 0)
  assert.equal(layerOf(branch, 'raw_iron'), added.id)
})

test('after finishing a short iron level the expedition can survey the remaining band before returning to Y48', async () => {
  const f = plannerWorld(), upper = upper48(f)
  const plan = extendMineGeometry(upper, { lowerY: 18, stacked: true })
  const { ctx, branch } = mineCtx(f, plan)
  ctx.shared.expeditionStarterOnly = true
  const prior = branch.progress.lower = createMineState(plan, { layer: 'lower' })
  assert.equal(bandWanted(ctx, branch, IRON), false, 'first finish the existing level')
  Object.assign(prior, { cursor: prior.stepCount, confirmedSteps: 6, status: 'partial' })
  branch.shaft.depth = 18
  branch.shaft.landings.lower = true
  branch.lobbyReady = { lower: 'seen' }
  ores(f, plan, 12)
  assert.equal(bandWanted(ctx, branch, IRON), true)
  assert.equal(await addIronBand(ctx, branch, IRON), null)
  const next = branch.plan.layers.at(-1)
  assert.equal(next.id, 'layer-2', JSON.stringify(branch.ironBand))
  assert.ok(next.y >= IRON_BAND.low && next.y <= 12)
  assert.equal(layerOf(branch, 'raw_iron'), next.id)
  assert.deepEqual(branch.progress.lower, prior)
  assert.equal(branch.progress[next.id].confirmedSteps, 0)
  assert.equal(bandWanted(ctx, branch, IRON), false)
})

for (const height of [24, 30]) test(`a deep shaft can reach observed iron at Y${height} without replacing any level or digging a gravel doorway`, async () => {
  const f = plannerWorld()
  let plan = upper48(f)
  for (const y of [18, 12, -55]) plan = extendMineGeometry(plan, { lowerY: y, stacked: y > 0 })
  const { ctx, branch } = mineCtx(f, plan)
  ctx.shared.expeditionStarterOnly = true
  ctx.memory.stage = 'nether'
  branch.shaft.depth = -55
  branch.lobbyReady = { upper: 'seen' }
  for (const level of plan.layers.slice(1)) {
    const p = branch.progress[level.id] = createMineState(plan, { layer: level.id })
    if (level.y > 0) Object.assign(p, { cursor: p.stepCount, confirmedSteps: 8, status: 'partial' })
    branch.shaft.landings[level.id] = true
    branch.lobbyReady[level.id] = 'seen'
  }
  for (let y = -55; y < 48; y++) f.put({ ...plan.shaft.ladder, y }, 'ladder')
  ores(f, plan, 24)
  if (height === 30) {
    f.put({ ...plan.shaft.columns[1], y: 24 }, 'gravel')
    branch.request.requester = 'nether'
    ctx.getFeet = () => ({ ...plan.shaft.approach, x: plan.shaft.approach.x + 45, y: 47.5 })
    let requests = 0
    ctx.minePorts = { observe: () => { requests++ } }
    await addIronBand(ctx, branch, IRON)
    assert.equal(requests, 0)
    assert.equal(branch.ironBand, undefined, 'a failed remote check must leave the local survey available')
    assert.equal(bandWanted(ctx, branch, IRON), false, 'avoid repeating a failed remote check each tick')
    ctx.getFeet = () => plan.shaft.approach
    assert.equal(bandWanted(ctx, branch, IRON), true)
    ctx.getFeet = () => ({ ...plan.shaft.approach, x: plan.shaft.approach.x + 45, y: 47.5 })
    delete ctx.shared.ironLandingLook
    ores(f, plan, height)
  }
  const old = structuredClone(branch.progress)
  assert.equal(bandWanted(ctx, branch, IRON), true)
  assert.equal(await addIronBand(ctx, branch, IRON), null)
  const extra = branch.plan.layers.at(-1)
  assert.ok(Math.abs(extra.y - height) <= 1, JSON.stringify(branch.ironBand))
  assert.equal(branch.plan.shaft.bottomY, -55)
  assert.deepEqual(branch.plan.layers.slice(0, -1), plan.layers)
  for (const [id, before] of Object.entries(old)) assert.deepEqual(branch.progress[id], before)
  assert.equal(layerOf(branch, 'raw_iron'), extra.id)
  assert.equal(branch.progress[extra.id].confirmedSteps, 0)
  assert.ok(branch.plan.evaluation.availableTargetOre > 0)
  assert.equal(bandWanted(ctx, branch, IRON), false)
})

test('a well worked high landing can use observed iron just below the exhausted band on the same shaft', async () => {
  const f = plannerWorld()
  let plan = upper48(f)
  for (const y of [32, 18, 12, -55]) plan = extendMineGeometry(plan, { lowerY: y, stacked: y > 0 })
  const { ctx, branch } = mineCtx(f, plan)
  ctx.shared.expeditionStarterOnly = true
  ctx.memory.stage = 'nether'
  ctx.memory.nether = { roundTrip: true }
  branch.shaft.depth = -55
  branch.lobbyReady = { upper: 'seen' }
  for (const level of plan.layers.slice(1)) {
    const p = branch.progress[level.id] = createMineState(plan, { layer: level.id })
    if ([18, 12].includes(level.y)) Object.assign(p, { cursor: p.stepCount, status: 'partial' })
    branch.shaft.landings[level.id] = true
    branch.lobbyReady[level.id] = 'seen'
  }
  const high = plan.layers[1]
  branch.request = { ...IRON, requester: 'nether', layer: high.id }
  branch.ironBand = { layer: high.id, y: high.y }
  assert.equal(bandWanted(ctx, branch, IRON), false, 'first check the chosen landing')
  for (let y = -55; y < 48; y++) f.put({ ...plan.shaft.ladder, y }, 'ladder')
  ores(f, plan, 4)
  const work = branch.progress[high.id]
  Object.assign(work, { cursor: work.stepCount - 1, confirmedSteps: work.stepCount - 1, status: 'building' })
  const original = structuredClone(branch.progress)
  assert.equal(bandWanted(ctx, branch, IRON), true)
  assert.equal(await addIronBand(ctx, branch, IRON), null)
  const extra = branch.plan.layers.at(-1)
  assert.ok(Math.abs(extra.y - 4) <= 1, JSON.stringify(branch.ironBand))
  assert.equal(branch.plan.shaft.bottomY, -55)
  assert.deepEqual(branch.plan.layers.slice(0, -1), plan.layers)
  for (const [id, before] of Object.entries(original)) assert.deepEqual(branch.progress[id], before)
  assert.equal(layerOf(branch, 'raw_iron'), extra.id)
  assert.equal(bandWanted(ctx, branch, IRON), false)
})

test('an intermediate iron cut needs an installed ladder, actual ore and clearance from existing rooms', async () => {
  const f = plannerWorld(), plan = extendMineGeometry(extendMineGeometry(upper48(f), { lowerY: 18, stacked: true }), { lowerY: -55 })
  const check = () => planMineExtension({ ...f, plan, resource: 'raw_iron', targetCount: 6, between: true, band: IRON_BAND })
  ores(f, plan, 19)
  assert.notEqual((await check()).status, 'planned')
  for (let y = -55; y < 48; y++) f.put({ ...plan.shaft.ladder, y }, 'ladder')
  assert.notEqual((await check()).status, 'planned')
  ores(f, plan, 24)
  f.put({ ...plan.shaft.ladder, y: 24 }, 'air')
  assert.notEqual((await check()).status, 'planned')
})

test('a slab floor may be installed over uncut dry gravel on a received foundation, never a floating stack', async () => {
  const f = plannerWorld(), plan = upper48(f)
  ores(f, plan, 12)
  const next = extendMineGeometry(plan, { lowerY: 12, stacked: true })
  const room = mineSteps(next, { layer: 'lower' })[0]
  const floor = stepCells(next, room).floor[0].position
  const run = () => planMineExtension({ ...f, plan, resource: 'raw_iron', targetCount: 8, band: { low: 12, high: 12 } })
  for (let i = 1; i <= 3; i++) f.put({ ...floor, y: floor.y - i }, 'gravel')
  assert.equal((await run()).status, 'observing', 'the base would be below the narrow survey')
  f.put({ ...floor, y: floor.y - 3 }, 'stone')
  const dry = await run()
  assert.equal(dry.status, 'planned', JSON.stringify(dry.diagnostics?.refusals))
  for (const name of ['air', 'water']) {
    f.put({ ...floor, y: floor.y - 3 }, name)
    assert.notEqual((await run()).status, 'planned', name)
  }
  f.put({ ...floor, y: floor.y - 3 }, 'stone')
  f.put(floor, 'gravel')
  assert.notEqual((await run()).status, 'planned', 'the floor being dug is still protected')
})

test('untouched side gravel needs a dry foundation outside every cut, with no falling roof', async () => {
  const f = plannerWorld(), plan = upper48(f)
  ores(f, plan, 12)
  const side = { x: 6, y: 12, z: 6 }
  const run = () => planMineExtension({ ...f, plan, resource: 'raw_iron', targetCount: 8, band: { low: 12, high: 12 } })
  for (const y of [11, 12, 13]) f.put({ ...side, y }, 'gravel')
  const dry = await run()
  assert.equal(dry.status, 'planned', JSON.stringify(dry.diagnostics?.refusals))
  for (const name of ['air', 'water']) {
    f.put({ ...side, y: 10 }, name)
    assert.notEqual((await run()).status, 'planned', name)
  }
  f.put({ ...side, y: 10 }, 'stone')
  f.put({ ...side, z: 7, y: 14 }, 'gravel')
  assert.notEqual((await run()).status, 'planned', 'never undermine a gravel ceiling')
})

test('an extension through a dry gravel cap on solid rock is re-evaluated once, preserving the received upper landing', async () => {
  const f = plannerWorld(), plan = upper48(f)
  ores(f, plan, 17)
  const { x, z } = plan.shaft.ladder
  for (let y = 22; y <= 25; y++) for (let dx = -2; dx <= 2; dx++) for (let dz = -2; dz <= 2; dz++) f.put({ x: x + dx, y, z: z + dz }, 'gravel')
  const { branch, ctx } = mineCtx(f, plan)
  branch.ironBand = { at: 0, until: RETRY_MS, code: 'MINE_NO_SAFE_RESOURCE_PLAN', why: [{ why: 'construction', name: 'gravel' }] }
  await addIronBand(ctx, branch, IRON)
  assert.equal(branch.plan.layers.length, 2, JSON.stringify(branch.ironBand))
  assert.equal(branch.plan.id, plan.id)
  assert.equal(branch.shaft.depth, 48)
  assert.equal(branch.progress.upper.cursor, 3)
  assert.ok(branch.plan.layers[1].y <= 18)
  f.put({ x, y: 21, z }, 'air')
  const unsafe = mineCtx(f, plan)
  await addIronBand(unsafe.ctx, unsafe.branch, IRON)
  assert.equal(unsafe.branch.plan.layers.length, 1)
  assert.equal(bandWanted(unsafe.ctx, unsafe.branch, IRON), false)
})

test('a band asked for takes the iron level from the ore received in the band, not from the reach under the upper level', async () => {
  const f = plannerWorld(), plan = upper48(f)
  ores(f, plan, 17); ores(f, plan, 40)
  const near = await planMineExtension({ ...f, plan, resource: 'raw_iron', targetCount: 8 })
  assert.equal(near.status, 'planned', JSON.stringify(near))
  const stacked = near.plan.layers.at(-1)
  assert.ok(stacked.y >= 36 && stacked.y <= 42, `level ${stacked.y}: the old reach, twelve under Y48`)
  const band = await planMineExtension({ ...f, plan, resource: 'raw_iron', targetCount: 8, band: IRON_BAND })
  assert.equal(band.status, 'planned', JSON.stringify(band))
  const added = band.plan.layers.at(-1)
  assert.ok(added.y >= 16 && added.y <= 18, `level ${added.y}: by the ore at Y17 (in its floor at Y18)`)
  assert.equal(added.stacked, true)
  assert.deepEqual(band.diagnostics.band, { low: IRON_BAND.low, high: IRON_BAND.high })
  assert.equal(band.diagnostics.surveyBounds.min.y, IRON_BAND.low - 4)
  assert.equal(band.plan.id, plan.id)
  // A band over the upper level's own reach is refused.
  assert.equal((await planMineExtension({ ...f, plan, resource: 'raw_iron', band: { low: 40, high: 44 } })).code, 'MINE_EXTENSION_INVALID')
  assert.equal((await planMineExtension({ ...f, plan, resource: 'diamond', band: IRON_BAND })).code, 'MINE_EXTENSION_INVALID')
})

test('iron by the dozen from a level above the band adds a band level to the same shaft, and the iron is taken from it', async () => {
  const f = plannerWorld(), plan = upper48(f)
  ores(f, plan, 17)
  const { ctx, branch, lines, saved } = mineCtx(f, plan)
  const before = structuredClone(branch)
  assert.equal(await addIronBand(ctx, branch, IRON), null)
  assert.equal(branch.plan.id, before.plan.id)
  assert.equal(branch.plan.layers.length, 2)
  const added = branch.plan.layers[1]
  assert.ok(added.y >= IRON_BAND.low && added.y <= IRON_BAND.high, `level ${added.y}`)
  assert.deepEqual(branch.progress.upper, before.progress.upper)
  assert.equal(branch.progress[added.id].cursor, 0)
  assert.deepEqual(branch.shaft, before.shaft)
  assert.equal(branch.plan.shaft.bottomY, added.y)
  assert.deepEqual(branch.ironBand, { at: 0, layer: added.id, y: added.y })
  assert.ok(saved.some(record => record.plan.layers.length === 2))
  assert.equal(lines.filter(line => line.includes(`同じ縦坑を延ばして鉄の多い Y${added.y} に採掘層 ${added.id} を足しました`)).length, 1, lines.join('\n'))
  // The iron goes to the band level although the request was on the upper one; coal stays where it was asked.
  assert.equal(layerOf(branch, 'raw_iron'), added.id)
  assert.equal(layerOf({ ...branch, request: { resource: 'coal', layer: 'upper' } }, 'coal'), 'upper')
  // Asked once: with the band level unfinished nothing more is added.
  assert.equal(bandWanted(ctx, branch, IRON), false)
  // Worked out, the band level gives the iron back to the request's own level, and no second band level is asked.
  branch.progress[added.id].cursor = branch.progress[added.id].stepCount
  assert.equal(layerOf(branch, 'raw_iron'), 'upper')
  assert.equal(bandWanted(ctx, branch, IRON), false)
})

test('no band level is asked for a few iron, away from the shaft, with work begun, or for a level already low', async () => {
  const f = plannerWorld(), plan = upper48(f)
  ores(f, plan, 17)
  const few = mineCtx(f, plan)
  assert.equal(bandWanted(few.ctx, few.branch, { resource: 'raw_iron', targetHeld: 3 }), false)
  assert.equal(bandWanted(few.ctx, few.branch, { resource: 'coal', targetHeld: 24 }), false)
  const away = mineCtx(f, plan, { feet: { x: plan.shaft.approach.x + 40, y: 64, z: plan.shaft.approach.z } })
  assert.equal(bandWanted(away.ctx, away.branch, IRON), false)
  const begun = mineCtx(f, plan)
  begun.branch.segmentTask = { stepId: 'upper:main:1', layer: 'upper' }
  assert.equal(bandWanted(begun.ctx, begun.branch, IRON), false)
  for (const y of [32, 16]) {
    const g = plannerWorld(), low = createMineGeometry({ scope: mineWorldScope(g.current), anchor: { x: 0, z: 0 }, width: 16, length: 16, surfaceY: 64, upperY: y })
    const mine = mineCtx(g, low)
    assert.equal(bandWanted(mine.ctx, mine.branch, IRON), false, `upper Y${y}`)
  }
  // A shaft already under the band (the diamonds' level added first) takes no band level over its bottom.
  const deep = mineCtx(f, plan)
  deep.branch.plan = { ...plan, shaft: { ...plan.shaft, bottomY: -55 }, layers: [...plan.layers, { id: 'lower', y: -55 }] }
  deep.branch.progress.lower = { stepCount: 10, cursor: 0 }
  assert.equal(bandWanted(deep.ctx, deep.branch, IRON), false)
  const held = mineCtx(f, plan, { items: [{ slot: 0, name: 'minecraft:raw_iron', count: 20 }] })
  assert.equal(bandWanted(held.ctx, held.branch, IRON), false, 'four more is not by the dozen')
  assert.equal(bandWanted(few.ctx, few.branch, IRON), true)
})

test('a band the received terrain does not plan leaves the mine as it was, retires nothing, and is tried again an hour later', async () => {
  const f = plannerWorld(), plan = upper48(f)
  let at = 0
  const { ctx, branch, lines } = mineCtx(f, plan, { now: () => at })
  const before = structuredClone(branch)
  assert.equal(await addIronBand(ctx, branch, IRON), null)
  assert.deepEqual(branch.plan, before.plan); assert.deepEqual(branch.progress, before.progress)
  assert.equal(branch.retiring, undefined)
  assert.equal(branch.ironBand.code, 'MINE_NO_OBSERVED_LOWER_ORE')
  assert.equal(branch.ironBand.until, RETRY_MS)
  assert.equal(lines.filter(line => /鉄の多い高さ（Y8〜24）に採掘層を計画できませんでした（MINE_NO_OBSERVED_LOWER_ORE）。Y48 の層で続け、60 分後に見直します/.test(line)).length, 1, lines.join('\n'))
  at = RETRY_MS - 1
  assert.equal(bandWanted(ctx, branch, IRON), false)
  ores(f, plan, 17)
  at = RETRY_MS
  assert.equal(await addIronBand(ctx, branch, IRON), null)
  assert.equal(branch.plan.layers.length, 2)
})

// Live 2026-12-25 08:44:27 JST the band's terrain was received and the level refused (MINE_NO_SAFE_RESOURCE_PLAN), and
// nothing said which part of it refused it.
test('a band level the received terrain refuses says for each height why, and keeps it with the try', async () => {
  const f = plannerWorld(), plan = upper48(f)
  ores(f, plan, 17)
  const cave = { ...plan.shaft.columns[1], y: 30 }
  f.put(cave, 'air')
  const refused = await planMineExtension({ ...f, plan, resource: 'raw_iron', targetCount: 8, band: IRON_BAND })
  assert.equal(refused.code, 'MINE_NO_SAFE_RESOURCE_PLAN', JSON.stringify(refused))
  const at = `${cave.x},30,${cave.z}`, void30 = y => ({ y, why: 'shaft_void', at, name: 'air' })
  // The heights of the received ore first, then every other height of the band from its middle out.
  assert.deepEqual(refused.diagnostics.refusals, [16, 17, 15, 14, 18, 13, 19, 12, 20, 11, 21, 10, 22, 9, 23, 8, 24].map(void30))
  assert.equal(refused.diagnostics.unsafeSamples.shaft_void[0].at, at)
  const { ctx, branch, lines } = mineCtx(f, plan)
  assert.equal(await addIronBand(ctx, branch, IRON), null)
  assert.equal(branch.plan.layers.length, 1)
  assert.deepEqual(branch.ironBand, { at: 0, until: RETRY_MS, code: 'MINE_NO_SAFE_RESOURCE_PLAN', why: [16, 17, 15, 14].map(void30) })
  const cell = `${cave.x}, 30, ${cave.z} の air`
  const said = `理由: Y16 は縦坑の通り道に空洞（${cell}）、Y17 は縦坑の通り道に空洞（${cell}）、Y15 は縦坑の通り道に空洞（${cell}）、Y14 は縦坑の通り道に空洞（${cell}）。Y48 の層で続け、60 分後に見直します`
  assert.equal(lines.filter(line => line.includes('（MINE_NO_SAFE_RESOURCE_PLAN）。' + said)).length, 1, lines.join('\n'))
})

// Under the mine at (212, 123) caves ran through the upper rooms' footprint at Y13-25, none at Y11-12 (read 2026-12-25
// 09:03 JST); a cave under the storage room refuses a height whatever ore it holds.
test('a cave under the band level\'s storage room at the heights of the received ore: another height of the band is planned, without ore along it', async () => {
  const f = plannerWorld(), plan = upper48(f)
  ores(f, plan, 17)
  // A cave through the storage room's floor from Y13 to Y20, three cells in every four.
  const mid = Math.floor((plan.site.width - 2) / 2)
  for (let u = 2; u <= 7; u++) for (let v = mid - 3; v <= mid + 4; v++) for (let y = 13; y <= 20; y++) if ((u + v + y) % 4) f.put(point(plan, u, y, v), 'air')
  const out = await planMineExtension({ ...f, plan, resource: 'raw_iron', targetCount: 8, band: IRON_BAND })
  assert.equal(out.status, 'planned', JSON.stringify(out.diagnostics))
  const added = out.plan.layers.at(-1)
  assert.ok(added.y < 14 || added.y > 21, `level ${added.y}: its storage room stands on rock`)
  assert.ok(added.y >= IRON_BAND.low && added.y <= IRON_BAND.high)
  assert.deepEqual(out.diagnostics.refusals.slice(0, 2).map(r => [r.y, r.why]), [[16, 'storage'], [17, 'storage']])
})

// Live 2026-12-25 08:44 and 09:45 JST under the mine at (212, 123): every height of the band refused, the storage rooms'
// solid floors (「Y19 は収納室の床（214, 18, 121 の andesite）」) inside the box of a site left at nightfall with nothing
// dug, 8356c3a2c69617e610dd (planned bottom Y16).
test('a site left with nothing dug over the band does not keep the band level off; a level it opened does', async () => {
  const f = plannerWorld(), plan = upper48(f)
  ores(f, plan, 17)
  const scope = mineWorldScope(f.current)
  // Its 128-block box over the whole band under the mine in hand, its own shaft 40 blocks off.
  const other = createMineGeometry({ scope, anchor: { x: -40, z: -4 }, direction: 'east', width: 24, length: 60, surfaceY: 64, upperY: 16 })
  const left = { version: 1, plan: other, bounds: footprint(other), shaft: { depth: other.shaft.topY, landings: {} }, storage: { pairs: {} },
    progress: { upper: { cursor: 0, confirmedSteps: 0, status: 'planned' } }, retireReason: 'MINE_ENTRANCE_STALLED' }
  const old = await planMineExtension({ ...f, plan, resource: 'raw_iron', targetCount: 8, band: IRON_BAND, isProtected: protectedBySites([left], scope) })
  assert.equal(old.code, 'MINE_NO_SAFE_RESOURCE_PLAN', 'the whole box refused it until 2026-12-25')
  assert.equal(old.diagnostics.refusals[0].why, 'storage')
  assert.equal(old.diagnostics.refusals[0].kept, true, 'refused as kept, not for what it is')
  const { ctx, branch, lines } = mineCtx(f, plan)
  ctx.memory.early.mine.sites = [left]
  assert.equal(await addIronBand(ctx, branch, IRON), null)
  assert.equal(branch.plan.layers.length, 2, lines.join('\n'))
  const added = branch.plan.layers[1]
  assert.ok(added.y >= 16 && added.y <= 18, `level ${added.y}: by the ore at Y17`)
  // The same site with its level reached keeps its corridors: the band level is planned clear of them, or not at all.
  const opened = { ...left, shaft: { depth: 16, dugDepth: 16, entry: true, landings: { upper: true } }, progress: { upper: { cursor: 4, confirmedSteps: 4, status: 'building' } } }
  const kept = protectedByWorkings([opened], scope)
  const clear = await planMineExtension({ ...f, plan, resource: 'raw_iron', targetCount: 8, band: IRON_BAND, isProtected: kept })
  if (clear.status === 'planned') {
    const level = clear.plan.layers.at(-1)
    for (const step of mineSteps(clear.plan, { layer: level.id }).slice(0, 12)) for (const p of stepCells(clear.plan, step).clear) assert.equal(kept(p), false, JSON.stringify(p))
  } else assert.ok(clear.diagnostics.refusals.length > 0, JSON.stringify(clear))
})

test('an added band level that cannot be saved is taken back', async () => {
  const f = plannerWorld(), plan = upper48(f)
  ores(f, plan, 17)
  const { ctx, branch } = mineCtx(f, plan, { saveMine: async () => false })
  const before = structuredClone(branch)
  const out = await addIronBand(ctx, branch, IRON)
  assert.equal(out.code, 'MINE_CHECKPOINT')
  assert.deepEqual(branch, before)
})

// Live 2026-12-25 06:40 JST: 「iron_pickaxe 0/1 ← iron_ingot 0/3 ← raw_iron 0/3」 with no armour and no shield, the
// shield's and the armour's 25 to come right after the pickaxe's three: the band level is added for all of them now.
test('the pickaxe\'s three with the diamond kit\'s iron to come add the band level now', async () => {
  const f = plannerWorld(), plan = upper48(f)
  ores(f, plan, 17)
  const pickaxe = { resource: 'raw_iron', targetHeld: 3 }
  const bare = mineCtx(f, plan)
  bare.ctx.shared.playerDiamondFirst = true
  bare.ctx.runtime.armor = () => ({ known: true, worn: [], offhand: null })
  assert.equal(bandWanted(bare.ctx, bare.branch, pickaxe), true)
  assert.equal(await addIronBand(bare.ctx, bare.branch, pickaxe), null)
  assert.equal(bare.branch.plan.layers.length, 2)
  assert.equal(layerOf(bare.branch, 'raw_iron'), bare.branch.plan.layers[1].id)
  // With the armour and the shield on, the pickaxe's three alone are not by the dozen.
  const armoured = mineCtx(f, plan)
  armoured.ctx.shared.playerDiamondFirst = true
  armoured.ctx.runtime.armor = () => ({ known: true, worn: ['iron_helmet', 'iron_chestplate', 'iron_leggings', 'iron_boots'].map(name => ({ name: `minecraft:${name}`, count: 1 })), offhand: { name: 'minecraft:shield', count: 1 } })
  assert.equal(bandWanted(armoured.ctx, armoured.branch, pickaxe), false)
  // Nor without the diamond-first order (only the pickaxe is then the kit's), nor with the kit's iron carried.
  const plain = mineCtx(f, plan)
  assert.equal(bandWanted(plain.ctx, plain.branch, pickaxe), false)
  const carried = mineCtx(f, plan, { items: [{ slot: 0, name: 'minecraft:iron_ingot', count: 20 }, { slot: 1, name: 'minecraft:raw_iron', count: 5 }] })
  carried.ctx.shared.playerDiamondFirst = true
  carried.ctx.runtime.armor = () => ({ known: true, worn: [], offhand: null })
  assert.equal(bandWanted(carried.ctx, carried.branch, pickaxe), false)
})

// Live 2026-12-25 07:20 JST, the Bot at the shaft's bottom at Y48: 「採掘場: 鉄の多い高さ（Y8〜24）に採掘層を計画できませんでした
// （MINE_LOWER_ORE_OBSERVATION_NEEDED）。Y48 の層で続け、60 分後に見直します」. The host asks only for the Bot's own section and
// the ones over and under it, so the band's Y0-31 were never received; the try now asks for them and plans again.
test('the band\'s unreceived sections are asked for, and the level is planned once they come', async () => {
  const f = plannerWorld({ minSection: 2 }), plan = upper48(f)
  const asked = []
  const { ctx, branch, lines } = mineCtx(f, plan, { observe: async request => {
    asked.push(request)
    f.receive(-4, 1); ores(f, plan, 17)
    return { status: 'blocked', code: 'MINE_TERRAIN_REQUESTED' }
  } })
  assert.equal(f.world.getBlock(plan.shaft.approach.x, 17, plan.shaft.approach.z).known, false)
  assert.equal(await addIronBand(ctx, branch, IRON), null)
  assert.equal(asked.length, 1)
  assert.equal(asked[0].reason, 'MINE_LOWER_ORE_OBSERVATION_NEEDED')
  assert.ok(asked[0].cells.length > 0 && asked[0].cells.length <= 48)
  // The band's sections, nearest the shaft first.
  assert.ok(asked[0].cells.every(p => p.y >= 0 && p.y < 48), JSON.stringify(asked[0].cells))
  const ring = p => Math.floor(Math.hypot(p.x - plan.shaft.approach.x, p.z - plan.shaft.approach.z) / 16)
  assert.deepEqual(asked[0].cells.map(ring), asked[0].cells.map(ring).sort((a, b) => a - b))
  assert.equal(branch.plan.layers.length, 2)
  const added = branch.plan.layers[1]
  assert.ok(added.y >= IRON_BAND.low && added.y <= IRON_BAND.high, `level ${added.y}`)
  assert.equal(layerOf(branch, 'raw_iron'), added.id)
  assert.equal(lines.filter(line => line.includes(`採掘層 ${added.id} を足しました（raw_iron 0/24、計画 2 回、地形の問い合わせ 1 回）`)).length, 1, lines.join('\n'))
})

// Live 2026-12-25 08:22 JST, twenty seconds after a join at the shaft's bottom: 「採掘場: 鉄の多い高さ（Y8〜24）に採掘層を計画
// できませんでした（MINE_TERRAIN_CHANGED）」, with nothing asked. A plan the terrain changed under is made again.
test('a band plan the terrain changed under is made again once it settles', async () => {
  const f = plannerWorld(), plan = upper48(f)
  ores(f, plan, 17)
  const getBlock = f.world.getBlock
  let reads = 0, changed = false
  f.world.getBlock = (...args) => {
    // A block the survey read whole changes while it reads (a received block, not an arrival).
    if (!changed && ++reads === 20000) { changed = true; f.put({ x: Math.floor(plan.shaft.approach.x) + 2, y: 40, z: Math.floor(plan.shaft.approach.z) + 2 }, 'stone') }
    return getBlock(...args)
  }
  const sleeps = []
  const { ctx, branch, lines } = mineCtx(f, plan)
  ctx.sleep = async ms => { sleeps.push(ms) }
  assert.equal(await addIronBand(ctx, branch, IRON), null)
  assert.equal(changed, true)
  assert.deepEqual(sleeps, [1000])
  assert.equal(branch.plan.layers.length, 2, JSON.stringify(branch.ironBand))
  assert.equal(lines.filter(line => line.includes('を足しました（raw_iron 0/24、計画 2 回）')).length, 1, lines.join('\n'))
})

test('a try plans at most five times and stops beginning plans after thirty seconds', async () => {
  const f = plannerWorld(), plan = upper48(f)
  ores(f, plan, 17)
  const getBlock = f.world.getBlock
  let reads = 0
  // Every plan sees a read block change under it.
  f.world.getBlock = (...args) => { if (++reads % 20000 === 0) f.put({ x: Math.floor(plan.shaft.approach.x) + 2, y: 40, z: Math.floor(plan.shaft.approach.z) + 2 }, 'stone'); return getBlock(...args) }
  const { ctx, branch, lines } = mineCtx(f, plan)
  assert.equal(await addIronBand(ctx, branch, IRON), null)
  assert.equal(branch.plan.layers.length, 1)
  assert.deepEqual(branch.ironBand, { at: 0, until: OBSERVE_RETRY_MS, code: 'MINE_TERRAIN_CHANGED', tries: 5 })
  assert.equal(lines.filter(line => line.includes('（MINE_TERRAIN_CHANGED、計画 5 回）。Y48 の層で続け、10 分後に見直します')).length, 1, lines.join('\n'))
  let at = 0
  const timed = mineCtx(f, plan, { now: () => { at += 20000; return at } })
  assert.equal(await addIronBand(timed.ctx, timed.branch, IRON), null)
  assert.equal(timed.branch.ironBand.tries, 2)
})

test('asked-for band terrain that does not come ends the try, and it is tried again ten minutes later', async () => {
  const f = plannerWorld({ minSection: 2 }), plan = upper48(f)
  let at = 0, calls = 0
  const { ctx, branch, lines } = mineCtx(f, plan, { now: () => at, observe: async () => { calls++; return { status: 'blocked', code: 'MINE_TERRAIN_UNREQUESTABLE' } } })
  const before = structuredClone(branch)
  assert.equal(await addIronBand(ctx, branch, IRON), null)
  // One round that brought nothing is not asked again.
  assert.equal(calls, 1)
  assert.deepEqual(branch.plan, before.plan); assert.deepEqual(branch.progress, before.progress)
  assert.equal(branch.retiring, undefined)
  assert.deepEqual(branch.ironBand, { at: 0, until: OBSERVE_RETRY_MS, code: 'MINE_LOWER_ORE_OBSERVATION_NEEDED', asked: 1 })
  assert.equal(lines.filter(line => /計画できませんでした（MINE_LOWER_ORE_OBSERVATION_NEEDED、地形の問い合わせ 1 回）。Y48 の層で続け、10 分後に見直します/.test(line)).length, 1, lines.join('\n'))
  at = OBSERVE_RETRY_MS - 1
  assert.equal(bandWanted(ctx, branch, IRON), false)
  at = OBSERVE_RETRY_MS
  assert.equal(bandWanted(ctx, branch, IRON), true)
  // Without the observe port the try plans from what is received, as before.
  const plain = mineCtx(f, plan)
  assert.equal(await addIronBand(plain.ctx, plain.branch, IRON), null)
  assert.equal(plain.branch.ironBand.code, 'MINE_LOWER_ORE_OBSERVATION_NEEDED')
  assert.equal(plain.branch.ironBand.until, OBSERVE_RETRY_MS)
  assert.equal(plain.branch.ironBand.asked, undefined)
  assert.equal(plain.branch.ironBand.tries, undefined)
})

test('the cells asked for put the plan\'s own cells first, then the sections nearest the shaft and the band\'s middle', () => {
  const approach = { x: 8.5, y: 49, z: 8.5 }
  const cells = bandCells({ needsObservation: [{ x: 3, y: 0, z: 0, unknown: 5 }, { x: 0, y: 2, z: 0, unknown: 5 }, { x: 0, y: 1, z: 0, unknown: 5 }, '9,30,9', '9,30,9', { x: 'a', y: 0, z: 0 }] }, approach)
  assert.deepEqual(cells, [{ x: 9, y: 30, z: 9 }, { x: 8, y: 24, z: 8 }, { x: 8, y: 40, z: 8 }, { x: 56, y: 8, z: 8 }])
  assert.deepEqual(bandCells({}, approach), [])
  const many = bandCells({ needsObservation: Array.from({ length: 80 }, (_, i) => ({ x: i, y: 1, z: 0, unknown: 1 })) }, approach)
  assert.equal(many.length, 48)
})

// Live 2026-12-25 10:46 JST: every band height was refused for one column of the main, 23 blocks east of the shaft,
// 「Y19 は掘る所かその脇に避けるブロック（236, 19, 123 の tuff_bricks）」: the west wall of a trial chamber (a vault, copper
// bulbs and tuff bricks behind it, read on the PC at 10:53). The band level's main ends before such a wall (mine-cut.js).
test('a structure wall across the main at every band height ends the band level\'s main before it; in its first blocks it refuses the band', async () => {
  const across = (f, x) => { for (let y = IRON_BAND.low - 4; y <= IRON_BAND.high + 6; y++) for (const z of [7, 8]) f.put({ x, y, z }, 'tuff_bricks') }
  const f = plannerWorld(), plan = upper48(f)
  ores(f, plan, 17)
  // The band level's main runs x 6-15 at z 7-8 as the level above (steps at x 6, 9, 12, 15): x 13 is in its third step.
  across(f, 13)
  const { ctx, branch, lines } = mineCtx(f, plan)
  assert.equal(await addIronBand(ctx, branch, IRON), null)
  assert.equal(branch.plan.layers.length, 2, lines.join('\n'))
  const added = branch.plan.layers[1], id = added.id
  const beyond = [`${id}:main:6`, `${id}:main:9`, ...['left', 'right'].flatMap(side => [0, 3, 6].map(offset => `${id}:branch-13-${side}:${offset}`))]
  assert.deepEqual([...branch.plan.closed].sort(), beyond.sort())
  assert.equal(lines.filter(line => line.includes(`同じ縦坑を延ばして鉄の多い Y${added.y} に採掘層 ${id} を足しました`)).length, 1, lines.join('\n'))
  // x 10 is in the main's second step: what is left would be no main.
  const g = plannerWorld(), near = upper48(g)
  ores(g, near, 17)
  across(g, 10)
  const refused = mineCtx(g, near)
  assert.equal(await addIronBand(refused.ctx, refused.branch, IRON), null)
  assert.equal(refused.branch.plan.layers.length, 1)
  assert.equal(refused.branch.ironBand.code, 'MINE_NO_SAFE_RESOURCE_PLAN')
  assert.ok(refused.lines.some(line => /掘る所かその脇に避けるブロック（10, \d+, [78] の tuff_bricks）/.test(line)), refused.lines.join('\n'))
})
