'use strict'
// Each planner fallback run takes about 10 s here (three or more times that on the Windows runner), so this file runs
// as 3 processes: itself and its part files (branch-mine-compact-fallback.partN.test.js), each keeping every 3rd test.
const { test: register } = require('node:test')
const PARTS = 3, PART = Number(globalThis.testFilePart ?? 0)
let ordinal = 0
const test = (...args) => (ordinal++ % PARTS === PART ? register(...args) : undefined)
const assert = require('node:assert/strict')
const { createWorld } = require('../src/host/world')
const { planMine, PLAN_RULES } = require('../src/modes/mining/mine-plan')
const { shaftVoids } = require('../src/modes/mining/mine-shaft-boundary')
const { supportsResource } = require('../src/modes/mining/mine-layers')
const { mineSteps, stepCells } = require('../src/modes/mining/mine-geometry')
const { state } = require('./helpers/branch-mine-planner-world')

function deepWorld () {
  const names = ['air', 'stone', 'deepslate', 'deepslate_diamond_ore', 'water', 'lava', 'cobblestone']
  const registry = {
    blocksByRuntimeId: Object.fromEntries(names.map((name, id) => [id, {
      stateId: id,
      name,
      boundingBox: ['air', 'water', 'lava'].includes(name) ? 'empty' : 'block',
      hardness: name === 'deepslate' ? 3 : 1.5,
      diggable: !['air', 'water', 'lava'].includes(name)
    }])),
    blockStates: names.map(name => ({ name, states: {} })),
    handleStartGame () {}
  }
  const world = createWorld({ registry }), current = state()
  world.applyPacket('start_game', { dimension: 'overworld' })
  const section = (x, y, z, name) => world.applyPacket('subchunk', {
    dimension: 0,
    cache_enabled: false,
    origin: { x, y, z },
    entries: [{ dx: 0, dy: 0, dz: 0, result: 'success', payload: Buffer.from([9, 1, y & 255, 1, names.indexOf(name) << 1]) }]
  })
  const put = (p, name) => world.applyPacket('update_block', { position: p, block_runtime_id: names.indexOf(name), layer: 0 })
  for (let x = -4; x <= 4; x++) for (let z = -4; z <= 4; z++) {
    for (let y = -4; y <= 4; y++) section(x, y, z, y === 4 ? 'air' : y < 0 ? 'deepslate' : 'stone')
  }
  return { world, getState: () => structuredClone(current), put }
}

test('diamond request falls back to lower-only when upper levels are blocked by water/cobblestone', { timeout: 90000 }, async () => {
  assert.ok(PLAN_RULES >= 12)
  const f = deepWorld()
  // Fill every upper candidate height (Y16/32/48) around the centre with non-natural cobblestone
  // while leaving a clear shaft corridor near (x=-16..16, z=-16..16) only at Y=-55.
  for (const upperY of [16, 32, 48]) {
    for (let x = -32; x <= 32; x++) for (let z = -32; z <= 32; z++) {
      // Leave the immediate shaft area around origin clear so shafts can still descend cleanly.
      if (Math.abs(x) <= 2 && Math.abs(z) <= 2) continue
      if (Math.abs(x) % 4 === 0 || Math.abs(z) % 4 === 0) f.put({ x, y: upperY, z }, 'cobblestone')
    }
  }
  f.put({ x: 8, y: -55, z: 0 }, 'deepslate_diamond_ore')

  const out = await planMine({ ...f, origin: { x: 0.5, y: 64, z: 0.5 }, resource: 'diamond', targetCount: 1 })
  assert.equal(out.status, 'planned', JSON.stringify(out.diagnostics))
  assert.equal(out.plan.evaluation.targetLayerOnly, true)
  const upper = out.plan.layers.find(l => l.id === 'upper')
  const lower = out.plan.layers.find(l => l.id === 'lower')
  assert.ok(upper && lower)
  assert.equal(supportsResource(upper, 'raw_iron'), false, 'unevaluated upper layer must not be selected for iron')
  assert.equal(supportsResource(lower, 'diamond'), true)
  assert.deepEqual(shaftVoids(out.plan, p => f.world.getBlock(p.x, p.y, p.z)), [])
})

test('diamond request finds a compact safe mine near observed diamond when caves and past workings block 128x128 and 64x64', { timeout: 90000 }, async () => {
  const f = deepWorld()
  // Put caves under the immediate origin +/- 10 area and cobblestone workings across Y=-55 near origin,
  // leaving a safe pocket around (20, -54, 0) with a single observed diamond ore.
  for (let x = -12; x <= 12; x++) for (let z = -12; z <= 12; z++) {
    f.put({ x, y: 20, z }, 'air')
  }
  for (let x = -40; x <= 40; x++) for (let z = -40; z <= 40; z++) {
    const inSafePocket = x >= 12 && x <= 36 && z >= -10 && z <= 10
    if (!inSafePocket) f.put({ x, y: -54, z }, 'cobblestone')
  }
  f.put({ x: 24, y: -54, z: 0 }, 'deepslate_diamond_ore')

  const out = await planMine({ ...f, origin: { x: 0.5, y: 64, z: 0.5 }, resource: 'diamond', targetCount: 1 })
  assert.equal(out.status, 'planned', JSON.stringify(out.diagnostics))
  assert.ok(out.plan.site.width <= 32 && out.plan.site.length <= 32, `expected compact site, got ${out.plan.site.width}x${out.plan.site.length}`)
  assert.ok(out.plan.evaluation.availableTargetOre >= 1)
  assert.deepEqual(shaftVoids(out.plan, p => f.world.getBlock(p.x, p.y, p.z)), [])
})

test('compact diamond fallback never plans adjacent to lava', { timeout: 90000 }, async () => {
  const f = deepWorld()
  // Block all of Y=-55..-52 with cobblestone except around a diamond ore that has lava right beside it.
  for (let x = -40; x <= 40; x++) for (let z = -40; z <= 40; z++) {
    for (let y = -56; y <= -52; y++) {
      const inPocket = x >= 12 && x <= 36 && z >= -10 && z <= 10
      if (!inPocket) f.put({ x, y, z }, 'cobblestone')
    }
  }
  // Surround the only diamond ore with lava so no safe plan can reach it.
  f.put({ x: 24, y: -54, z: 0 }, 'deepslate_diamond_ore')
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    f.put({ x: 24 + dx, y: -54, z: dz }, 'lava')
  }

  const out = await planMine({ ...f, origin: { x: 0.5, y: 64, z: 0.5 }, resource: 'diamond', targetCount: 1 })
  if (out.status === 'planned') {
    // If any plan is produced, none of its excavated cells or neighbours may touch lava.
    for (const step of mineSteps(out.plan, { layer: 'lower' })) {
      if (out.plan.closed?.includes(step.id)) continue
      for (const p of stepCells(out.plan, step).clear) {
        for (const [dx, dy, dz] of [[0, 0, 0], [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) {
          assert.notEqual(f.world.getBlock(p.x + dx, p.y + dy, p.z + dz).name, 'minecraft:lava')
        }
      }
    }
  } else {
    assert.equal(out.code, 'MINE_NO_SAFE_RESOURCE_PLAN')
  }
})
