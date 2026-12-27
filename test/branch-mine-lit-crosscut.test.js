'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { createMineWorld } = require('./helpers/branch-mine-world')
const { createMineGeometry, mineSteps, stepCells, segmentPoint } = require('../src/modes/mining/mine-geometry')
const { createMineState } = require('../src/modes/mining/mine-state')
const { requestMine } = require('../src/modes/mining/mine-controller')
const { findCut, checked } = require('../src/modes/mining/mine-sample-cut')
const { followVisibleSeam } = require('../src/modes/mining/mine-visible-seam')
const order = { resource: 'diamond', targetHeld: 2, requester: 'stronghold' }

function room (t) {
  const w = createMineWorld(t), { plan, ctx, branch } = w
  Object.assign(plan, createMineGeometry({ scope: plan.scope, anchor: { x: 0, z: 0 }, direction: 'east',
    surfaceY: 70, upperY: 66, lowerY: 60, width: 24, length: 24, progressive: true }))
  const steps = mineSteps(plan, { layer: 'lower' })
  plan.closed = steps.filter(s => /^lower:branch-(10|13)-left$/.test(s.segmentId)).map(s => s.id)
  branch.request = { ...order, layer: 'lower' }
  for (const layer of ['lower', 'upper']) branch.progress[layer] = createMineState(plan, { layer })
  w.setFeet(plan.shaft.approach)
  ctx.shared.expeditionStarterOnly = true
  ctx.memory.stage = 'stronghold'
  ctx.memory.stronghold = {}
  ctx.runtime.hostiles = () => []
  w.give('oak_log', 8)
  w.give('stone_sword')
  const face = steps.findLastIndex(s => s.segmentId === 'lower:branch-7-left')
  const light = stepCells(plan, steps[face]).torch.at(-1).position
  const target = { ...light, x: light.x + 7 }
  return { w, steps, face, light, target }
}

test('a surveyed diamond alongside a protected torch is reached from the adjacent slab, then every opening is restored', async t => {
  const { w, face, light, target } = room(t)
  const { ctx, branch, plan } = w
  let out
  for (let n = 0; n < 30 && branch.progress.lower.cursor <= face; n++) out = await requestMine(ctx, order)
  assert.equal(branch.progress.lower.cursor, face + 1, JSON.stringify([out, w.lines.slice(-2)]))
  const ore = { ...target, y: target.y + 1 }
  w.put(target, 'deepslate_diamond_ore')
  w.put(ore, 'diamond_ore')
  const prior = structuredClone(branch.progress.lower), closed = [...plan.closed]
  const find = () => findCut(ctx, branch, 'lower')
  const proposed = find()
  assert.deepEqual(proposed?.ore, target)
  const cut = proposed.cells.cut
  assert.equal(cut.length, 7)
  assert.equal(checked(ctx, branch, { ...cut, length: 8 }), false)
  assert.equal(checked(ctx, branch, { ...cut, turn: 2 }), false)
  const wall = { x: target.x + 1, y: target.y, z: target.z + 1 }
  for (const block of ['lava', 'water', 'gravel', 'chest', 'air']) {
    w.put(wall, block)
    assert.equal(find(), null, block)
  }
  w.put(wall, 'stone')
  const read = ctx.getBlock
  ctx.getBlock = (x, y, z) => x === wall.x && y === wall.y && z === wall.z ? { known: false } : read(x, y, z)
  assert.equal(find(), null)
  ctx.getBlock = read
  const torch = w.getBlock(light.x, light.y, light.z)
  w.put(light, 'air')
  assert.equal(find(), null)
  w.put(light, 'torch', torch.properties)
  plan.closed = []
  assert.equal(find(), null, 'do not cross a future corridor')
  plan.closed = closed
  const digs = w.digs.length
  out = await requestMine(ctx, order)
  assert.ok(branch.vein?.cut, JSON.stringify([out, w.lines.slice(-2)]))
  for (let i = 0; branch.vein && i < 26; i++) out = await requestMine(ctx, order)
  assert.equal(out.result?.code, 'MINE_VEIN_CLOSED', JSON.stringify([out, w.lines.slice(-2)]))
  assert.equal(branch.vein, undefined)
  assert.equal(w.items.find(i => i.name === 'minecraft:diamond')?.count, 2)
  assert.deepEqual(branch.progress.lower, prior)
  assert.deepEqual(branch.plan.closed, closed)
  assert.equal(w.getBlock(light.x, light.y, light.z).name, 'minecraft:torch')
  const taken = w.digs.slice(digs).map(d => d.target)
  assert.equal(taken.length, 17)
  for (const p of taken) assert.equal(w.getBlock(p.x, p.y, p.z).name, 'minecraft:cobblestone')
})

test('a planned torch can guide a future approach but cannot stand in for a finished floor or a real torch', async t => {
  const { w, steps, face, target } = room(t)
  const { ctx, branch, plan } = w
  const progress = branch.progress.lower, level = plan.layers[1]
  const next = () => followVisibleSeam(ctx, branch, level, steps, progress)
  const segment = plan.segments.find(s => s.id === steps[face].segmentId)
  const before = segmentPoint(segment, 3)
  // The same ore is also visible from the opposite approach. Close
  // both ways, then make just the intended branch passable.
  const opposite = plan.segments.find(s => s.id === 'lower:branch-16-left')
  w.put(segmentPoint(opposite, 3), 'lava')
  w.put(target, 'deepslate_diamond_ore')
  w.put(before, 'lava')
  assert.equal(await next(), null)
  w.put(before, 'stone')
  const out = await next()
  assert.equal(out?.status, 'partial', JSON.stringify(out))
  assert.equal(branch.plan.layers[1].lastDiamondStep, steps[face].id)
  assert.equal(branch.progress.lower.cursor, 0)
  assert.equal(findCut(ctx, branch, 'lower'), null)
  assert.equal(w.digs.length, 0)
})
