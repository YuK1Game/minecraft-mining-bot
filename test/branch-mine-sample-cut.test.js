'use strict'

const assert = require('node:assert/strict')
const test = require('node:test')
const { createMineWorld } = require('./helpers/branch-mine-world')
const { requestMine } = require('../src/modes/mining/mine-controller')
const { mineSteps, stepCells } = require('../src/modes/mining/mine-geometry')
const { findCut, nextCut, survey } = require('../src/modes/mining/mine-sample-cut')
const order = { resource: 'diamond', targetHeld: 5, requester: 'stronghold' }

async function prepared (t) {
  const w = createMineWorld(t)
  const { ctx, branch, plan } = w
  ctx.shared.expeditionStarterOnly = true
  ctx.memory.stage = 'stronghold'
  ctx.memory.stronghold = {}
  ctx.runtime.hostiles = () => []
  w.give('oak_log', 8)
  w.give('stone_sword')
  const steps = mineSteps(plan, { layer: 'lower' })
  const first = steps.findIndex(s => s.kind === 'branch')
  const start = stepCells(plan, steps[first]).clear.filter(p => p.y === 60).at(-1)
  const target = { x: start.x + 4, y: start.y + 1, z: start.z }
  plan.closed = steps.filter(s => s.segmentId === 'lower:branch-10-left').map(s => s.id)
  for (let i = 0; i < 20 && branch.progress.lower.cursor <= first; i++) await requestMine(ctx, order)
  assert.equal(branch.progress.lower.cursor, first + 1)
  w.put(target, 'deepslate_diamond_ore')
  return { w, start, target, first, find: () => findCut(ctx, branch, 'lower') }
}

test('a shield refit can take received iron through a short sealed cut without advancing a branch', async t => {
  const w = createMineWorld(t)
  const { ctx, branch, plan } = w
  const iron = { resource: 'raw_iron', targetHeld: 1, requester: 'stronghold' }
  ctx.shared.expeditionStarterOnly = true
  ctx.memory.stage = 'stronghold'
  ctx.memory.stronghold = {}
  ctx.runtime.hostiles = () => []
  ctx.memory.nether = { roundTrip: true }
  ctx.memory.recovery = { rearm: true, lootChecked: true, gather: { name: 'shield', count: 1 } }
  w.give('oak_log', 8)
  w.give('stone_sword')
  const steps = mineSteps(plan, { layer: 'upper' })
  const first = steps.findIndex(s => s.kind === 'branch')
  const start = stepCells(plan, steps[first]).clear.filter(p => p.y === 66).at(-1)
  const target = { ...start, x: start.x + 4, y: start.y + 1 }
  plan.closed = steps.filter(s => s.segmentId === 'upper:branch-10-left').map(s => s.id)
  for (let i = 0; i < 20 && branch.progress.upper.cursor <= first; i++) await requestMine(ctx, iron)
  const prior = structuredClone(branch.progress.upper)
  w.put(target, 'diamond_ore')
  assert.equal(survey(ctx, branch, 'upper'), null, 'a diamond is not an iron source')
  w.put(target, 'deepslate_iron_ore')
  ctx.memory.recovery.lootChecked = false
  assert.equal(survey(ctx, branch, 'upper'), null)
  ctx.memory.recovery.lootChecked = true
  assert.deepEqual(survey(ctx, branch, 'upper')?.ore, target)
  const out = await requestMine(ctx, iron)
  assert.equal(out.result?.code, 'MINE_VEIN_ADVANCED', JSON.stringify([out, branch.request, w.lines.slice(-3)]))
  assert.ok(branch.vein?.cut)
  ctx.shared.worldClocks = { overworld: { name: 'minecraft:overworld', source: 'server_sync_world_clocks', time: 16300 } }
  require('../src/modes/mining/mine-night').hold(ctx)
  const { workAtNight } = require('../src/modes/mining/mine-night-work')
  assert.equal(await workAtNight(ctx, { danger: true }), null)
  for (let n = 0; n < 15 && branch.vein; n++) await workAtNight(ctx)
  assert.equal(branch.vein, undefined)
  assert.ok(w.items.some(i => i.name === 'minecraft:raw_iron' && i.count === 1))
  assert.equal(w.getBlock(target.x, target.y, target.z).name, 'minecraft:cobblestone')
  assert.deepEqual(branch.progress.upper, prior)
})

test('a warden below an observed crosscut keeps both the approach and the ore untouched', async t => {
  const { w, target } = await prepared(t)
  const { ctx, branch } = w
  const digs = w.digs.length, walks = w.walks.length
  ctx.runtime.hostiles = () => [{ entityType: 'minecraft:warden', alive: true, positionKnown: true,
    position: { ...target, y: target.y - 17 } }]
  const out = await requestMine(ctx, order)
  assert.equal(out.result?.code, 'MINE_VEIN_UNSAFE')
  assert.equal(w.digs.length, digs)
  assert.equal(w.walks.length, walks)
  assert.equal(branch.vein, undefined)
  assert.equal(w.getBlock(target.x, target.y, target.z).name, 'minecraft:deepslate_diamond_ore')
})

test('the night crew can close a safe pocket while the next section borders an open cave', async t => {
  const { w, target } = await prepared(t)
  const { branch, ctx } = w
  const { workAtNight } = require('../src/modes/mining/mine-night-work')
  const { hold } = require('../src/modes/mining/mine-night')
  ctx.shared.worldClocks = { overworld: { name: 'minecraft:overworld', source: 'server_sync_world_clocks', time: 15300 } }
  const cursor = branch.progress.lower.cursor
  const next = mineSteps(w.plan, { layer: 'lower' })[cursor]
  const cliff = stepCells(w.plan, next).floor.at(-1).position
  w.put(cliff, 'air')
  const climbed = w.climbs.length
  hold(ctx)
  assert.equal(await workAtNight(ctx, { danger: true }), null)
  const out = await workAtNight(ctx)
  assert.equal(out?.result?.code, 'MINE_VEIN_ADVANCED', JSON.stringify(out))
  assert.ok(branch.vein?.cut)
  for (let n = 0; n < 12 && branch.vein; n++) await workAtNight(ctx)
  assert.equal(branch.vein, undefined)
  assert.ok(w.items.some(i => i.name === 'minecraft:diamond' && i.count === 1))
  assert.equal(w.getBlock(target.x, target.y, target.z).name, 'minecraft:cobblestone')
  assert.equal(w.getBlock(cliff.x, cliff.y, cliff.z).name, 'minecraft:air')
  assert.equal(branch.progress.lower.cursor, cursor)
  assert.equal(w.climbs.length, climbed)
  assert.ok(ctx.shared.mineNightHold)
})

test('a surveyed side cut from a finished branch is collected and backfilled without advancing any planned line', async t => {
  const { w, start, target, find } = await prepared(t)
  const { branch, ctx } = w
  const planned = find()
  assert.deepEqual(planned?.ore, target)
  const progress = structuredClone(branch.progress.lower), closed = [...branch.plan.closed]
  const amount = () => w.items.filter(i => i.name === 'minecraft:diamond').reduce((sum, i) => sum + i.count, 0)
  const got = amount()
  w.put({ ...target, y: target.y + 1 }, 'diamond_ore')
  let out = await requestMine(ctx, order)
  assert.equal(out.result?.code, 'MINE_VEIN_ADVANCED', JSON.stringify([out, w.lines.slice(-2)]))
  assert.ok(branch.vein?.cut)
  assert.equal(amount(), got)
  assert.ok(w.saved.some(m => m.branch.vein?.cut && m.branch.vein.opened.length === 0))
  // A checkpoint from before closed torch supports were filtered may
  // contain a request to relight an unbuilt, permanently closed branch.
  branch.vein.relight = [...closed]
  ctx.minePorts.ensureSegment = async () => assert.fail('no finishing on the closed line')
  for (let i = 0; branch.vein && i < 16; i++) out = await requestMine(ctx, order)
  assert.equal(out.result?.code, 'MINE_VEIN_CLOSED', JSON.stringify([out, w.lines.slice(-2)]))
  assert.equal(amount(), got + 2)
  assert.deepEqual(branch.progress.lower, progress)
  assert.deepEqual(branch.plan.closed, closed)
  assert.equal(branch.vein, undefined)
  for (let x = start.x + 1; x <= target.x; x++) {
    for (let y = start.y; y <= target.y; y++) assert.equal(w.getBlock(x, y, start.z).name, 'minecraft:cobblestone')
  }
  assert.equal(w.getBlock(target.x, target.y + 1, target.z).name, 'minecraft:cobblestone')
})

for (const height of [-1, 2]) test('a cut reaches the last pocket at relative height ' + height + ' and restores its stand', async t => {
  const { w, start, target, find } = await prepared(t)
  w.put(target, 'stone')
  const ore = { ...target, y: start.y + height }
  w.put(ore, 'diamond_ore')
  assert.deepEqual(find()?.ore, ore)
  let out = await requestMine(w.ctx, order)
  assert.ok(w.branch.vein?.cut)
  for (let i = 0; w.branch.vein && i < 16; i++) out = await requestMine(w.ctx, order)
  assert.equal(out.result?.code, 'MINE_VEIN_CLOSED')
  assert.equal(w.items.filter(i => i.name === 'minecraft:diamond').reduce((n, i) => n + i.count, 0), 1)
  for (const y of new Set([ore.y, start.y, start.y + 1])) assert.equal(w.getBlock(ore.x, y, ore.z).name, 'minecraft:cobblestone')
})

test('a second diamond along the floor needs the first footing to be restored and confirmed', async t => {
  const { w, start, target } = await prepared(t)
  const ore = { ...target, y: start.y - 1 }
  const second = { ...ore, z: ore.z - 1 }
  w.put(target, 'stone')
  w.put(ore, 'diamond_ore')
  w.put(second, 'diamond_ore')
  const amount = () => w.items.filter(i => i.name === 'minecraft:diamond').reduce((s, i) => s + i.count, 0)
  const floor = p => w.getBlock(p.x, p.y, p.z).name
  const orig = w.ctx.minePorts.walk
  w.ctx.minePorts.walk = async to => {
    if (Math.floor(to.x) === ore.x && Math.floor(to.z) === ore.z && to.y === start.y) {
      assert.equal(floor(ore), 'minecraft:cobblestone')
    }
    return orig(to)
  }
  let out = await requestMine(w.ctx, order)
  for (let i = 0; w.branch.vein && i < 16; i++) out = await requestMine(w.ctx, order)
  assert.equal(out.result?.code, 'MINE_VEIN_CLOSED')
  assert.equal(amount(), 2)
  assert.equal(floor(ore), 'minecraft:cobblestone')
  assert.equal(floor(second), 'minecraft:cobblestone')
})

test('a floor placement without a block receipt never opens the next column', async t => {
  const { w, start, target } = await prepared(t)
  const ore = { ...target, y: start.y - 1 }, second = { ...ore, z: ore.z - 1 }
  w.put(target, 'stone')
  w.put(ore, 'diamond_ore')
  w.put(second, 'diamond_ore')
  const place = w.ctx.minePorts.place
  let refused = 0
  w.ctx.minePorts.place = async req => {
    const p = req.position
    if (p.x === ore.x && p.y === ore.y && p.z === ore.z) {
      refused++
      return { status: 'completed', serverConfirmed: false }
    }
    return place(req)
  }
  for (let i = 0; !refused && i < 8; i++) await requestMine(w.ctx, order)
  assert.equal(refused, 1)
  assert.equal(w.branch.vein?.closing, true)
  assert.equal(w.branch.vein.frontier.some(p => p.x === ore.x && p.z === ore.z), false)
  w.ctx.minePorts.place = place
  for (let i = 0; w.branch.vein && i < 4; i++) await requestMine(w.ctx, order)
  assert.equal(w.branch.vein, undefined)
  assert.equal(w.getBlock(ore.x, ore.y, ore.z).name, 'minecraft:cobblestone')
  assert.equal(w.getBlock(second.x, second.y, second.z).name, 'minecraft:diamond_ore')
})

test('completed levels are surveyed from their proven corridors and a change of life leaves only backfill work', async t => {
  const { w, first, target } = await prepared(t)
  const { branch, ctx } = w
  const level = branch.plan.layers.find(l => l.id === 'upper')
  level.resources = ['diamond']
  const current = branch.progress.lower
  current.blocked.push({ fromCursor: first + 1, toCursor: current.stepCount })
  current.cursor = current.stepCount
  current.status = 'completed'
  assert.deepEqual(survey(ctx, branch, 'upper')?.ore, target)
  assert.equal((await requestMine(ctx, order)).result.code, 'MINE_VEIN_ADVANCED')
  assert.equal(branch.vein?.layer, 'lower')
  const dug = w.digs.length
  branch.vein.liveScope = 'earlier'
  for (let i = 0; branch.vein && i < 5; i++) await requestMine(ctx, order)
  assert.equal(branch.vein, undefined)
  assert.equal(w.digs.length, dug)
  assert.equal(w.getBlock(target.x, target.y, target.z).name, 'minecraft:deepslate_diamond_ore')
})

test('a short cut needs a known sealed wall, a working pick, a checked origin and a completely free approach', async t => {
  const { w, start, target, first, find } = await prepared(t)
  const { ctx, branch } = w
  const wall = { ...start, x: start.x + 2, z: start.z - 1 }
  const firstCell = { ...start, x: start.x + 1 }
  assert.ok(find())
  for (const block of ['water', 'lava', 'air', 'gravel', 'chest']) {
    w.put(wall, block)
    assert.equal(find(), null, block)
  }
  w.put(wall, 'stone')
  const read = ctx.getBlock
  ctx.getBlock = (x, y, z) => x === wall.x && y === wall.y && z === wall.z ? { known: false } : read(x, y, z)
  assert.equal(find(), null)
  ctx.getBlock = read
  w.put(firstCell, 'air')
  assert.ok(find(), 'one shallow recess with a solid back can be the entrance')
  w.put(firstCell, 'stone')
  const closed = branch.plan.closed
  branch.plan.closed = []
  assert.equal(find(), null, 'never cross another branch that is scheduled to be mined')
  branch.plan.closed = closed
  branch.progress.lower.blocked.push({ fromCursor: first, toCursor: first + 1 })
  assert.equal(find(), null)
  branch.progress.lower.blocked.pop()
  ctx.memory.stronghold.departed = true
  assert.equal(find(), null)
  ctx.memory.stronghold.departed = false
  w.put(target, 'stone')
  assert.equal(find(), null)
  w.put(target, 'diamond_ore')
  assert.ok(find())
  const original = ctx.runtime.hostiles
  ctx.runtime.hostiles = () => null
  assert.equal(find(), null)
  ctx.runtime.hostiles = original
  for (const item of w.items) if (item.name === 'minecraft:cobblestone') item.count = 0
  assert.equal(find(), null)
  w.give('cobblestone', 32)
  assert.ok(find())
  w.items.find(i => i.name === 'minecraft:iron_pickaxe').count = 0
  assert.equal(find(), null)
})

test('a target lost after the first column closes the opening without searching further through rock', async t => {
  const { w, target } = await prepared(t)
  const { branch, ctx } = w
  await requestMine(ctx, order)
  assert.ok(branch.vein?.cut)
  const opened = structuredClone(branch.vein.opened)
  assert.equal(opened.length, 2)
  w.put(target, 'stone')
  assert.equal(nextCut(ctx, branch), null)
  const digs = w.digs.length
  for (let i = 0; branch.vein && i < 4; i++) await requestMine(ctx, order)
  assert.equal(w.digs.length, digs)
  assert.equal(branch.vein, undefined)
  assert.ok(opened.every(p => w.getBlock(p.x, p.y, p.z).name === 'minecraft:cobblestone'))
})

test('a permanently sealed approach admits a pocket from a different finished branch without ever reopening the sealed line', async t => {
  const { w, target, find } = await prepared(t)
  const { ctx, branch, plan } = w
  plan.closed = []
  const ore = { ...target, x: target.x - 1 }
  w.put(target, 'stone')
  const steps = mineSteps(plan, { layer: 'lower' })
  const cursor = steps.findIndex(s => s.segmentId === 'lower:branch-10-left')
  for (let i = 0; branch.progress.lower.cursor < cursor && i < 10; i++) await requestMine(ctx, order)
  assert.equal(branch.progress.lower.cursor, cursor)
  w.put(ore, 'deepslate_diamond_ore')
  assert.equal(find(), null)
  const old = branch.progress.lower
  const skip = code => require('../src/modes/mining/mine-state').skipMineSegment(old,
    { segmentId: steps[cursor].segmentId, plan, code, attempts: 3, liveScope: branch.activeScope })
  branch.progress.lower = skip('MINE_HAZARD')
  assert.equal(find(), null, 'never infer safety from an excavation failure')
  branch.progress.lower = skip('MINE_APPROACH_SEALED')
  assert.deepEqual(find()?.ore, ore)
  const previous = structuredClone(branch.progress.lower)
  let out = await requestMine(ctx, order)
  assert.ok(branch.vein?.cut)
  for (let i = 0; branch.vein && i < 12; i++) out = await requestMine(ctx, order)
  assert.equal(out.result?.code, 'MINE_VEIN_CLOSED')
  assert.ok(w.items.some(i => i.name === 'minecraft:diamond' && i.count === 1))
  assert.deepEqual(branch.progress.lower, previous)
  assert.deepEqual(plan.closed, [])
})
