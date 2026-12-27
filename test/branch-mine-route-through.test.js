'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { createMineWorld } = require('./helpers/branch-mine-world')
const { createMineGeometry, segmentPoint } = require('../src/modes/mining/mine-geometry')
const { createMineState } = require('../src/modes/mining/mine-state')
const { walkLayer } = require('../src/modes/mining/mine-route')

function passage (t) {
  const w = createMineWorld(t)
  const plan = createMineGeometry({ scope: w.plan.scope, anchor: { x: 0, z: 0 }, direction: 'east',
    surfaceY: 70, upperY: 66, lowerY: 60, width: 48, length: 24, progressive: true })
  w.branch.plan = plan
  const progress = createMineState(plan, { layer: 'upper' })
  w.branch.progress.upper = { ...progress, cursor: progress.stepCount, confirmedSteps: progress.stepCount }
  const run = plan.segments.find(s => s.kind === 'branch' && s.layer === 'upper')
  const cell = (i, dy = 0) => segmentPoint(run, i, 0, dy)
  const mid = i => { const p = cell(i); return { x: p.x + 0.5, y: p.y, z: p.z + 0.5 } }
  for (let i = 0; i <= 16; i++) for (const y of [0, 1]) w.put(cell(i, y), i === 12 ? 'cobblestone' : 'air')
  w.setFeet(mid(0))
  return { w, cell, mid, walk: () => walkLayer(w.ctx, w.branch, 'upper', mid(16)) }
}

test('a far obstruction in the middle of a received gallery is approached from its reachable side before any dig', async t => {
  const { w, walk, mid, cell } = passage(t)
  const dig = w.ctx.minePorts.mine, origins = []
  w.ctx.minePorts.mine = async p => { origins.push(w.feet()); return dig(p) }
  const out = await walk()
  assert.equal(out.serverConfirmed, true, JSON.stringify(out))
  assert.equal(origins.length, 2)
  for (const p of origins) assert.ok(Math.hypot(p.x - mid(11).x, p.z - mid(11).z) < 0.5)
  for (const dy of [0, 1]) { const p = cell(12, dy); assert.equal(w.getBlock(p.x, p.y, p.z).name, 'minecraft:air') }
  assert.ok(Math.hypot(w.feet().x - mid(16).x, w.feet().z - mid(16).z) < 0.5)
})

test('a fluid arriving beside a blockage during the approach prevents both digs', async t => {
  const { w, walk, cell } = passage(t)
  const move = w.ctx.minePorts.walk
  let changed = false
  w.ctx.minePorts.walk = async p => {
    const out = await move(p)
    w.put(cell(12, 2), 'lava')
    changed = true
    return out
  }
  assert.notEqual((await walk()).serverConfirmed, true)
  assert.equal(changed, true)
  assert.deepEqual(w.digs, [])
})

test('a refused final approach cannot mine the intervening column', async t => {
  const { w, walk } = passage(t)
  const dig = w.ctx.minePorts.mine, calls = []
  w.ctx.minePorts.walk = async () => ({ status: 'blocked', code: 'MINE_WALK_REFUSED' })
  w.ctx.minePorts.mine = async p => { calls.push(p); return dig(p) }
  assert.notEqual((await walk()).serverConfirmed, true)
  assert.deepEqual(calls, [])
})
