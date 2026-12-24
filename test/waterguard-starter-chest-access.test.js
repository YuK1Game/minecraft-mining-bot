'use strict'

// Live 2026-12-24 13:09-13:50 JST: the starter's first chest pair stood before the floor of its doorway. The pair can be
// proved only from inside, the door's stands were air, and the check held the build for 40 minutes:
// 「隣の箱を置く前に、ラージチェストの相方と54枠を確認しています。」 ×76, chest-2-4-0 at (230..231,118,128),
// floor (231..233,117,129) air.
const test = require('node:test')
const assert = require('node:assert/strict')
const { builderWorld } = require('./helpers/waterguard-builder-world')
const { runWaterguard, progressOf } = require('../src/modes/house/waterguard-runtime')
const model = require('../src/modes/house/waterguard-blueprint')
const starter = require('../src/modes/house/waterguard-starter-blueprint')

const key = p => `${p.x},${p.y},${p.z}`
const doorway = dry => dry.steps.filter(step => step.component === 'floor' && step.local.z === 9 && step.local.x >= 7)

test('every starter chest waits for the floor in front of it and the doorway floor', () => {
  for (const rotation of [0, 90, 180, 270]) {
    const dry = starter.plan({ x: 100, y: 64, z: -40, rotation })
    const floorAt = new Map(dry.steps.filter(step => step.component === 'floor').map(step => [key(step.position), step.id]))
    const entry = [[11, 0, 9], [13, 0, 9]].map(([x, y, z]) => dry.steps.find(step => step.component === 'floor' && step.local.x === x && step.local.y === y && step.local.z === z).id)
    for (const pair of dry.chestPairs) {
      const fronts = pair.frontAccess.map(p => floorAt.get(key({ ...p, y: p.y - 1 })))
      for (const step of pair) for (const id of [...fronts, ...entry]) assert.ok(step.dependencies.includes(id), `${rotation} ${step.id} waits for ${id}`)
      for (const step of pair) assert.ok(dry.steps.indexOf(step) > Math.max(...[...fronts, ...entry].map(id => dry.steps.findIndex(s => s.id === id))))
    }
  }
})

test('with chests in hand and no slabs, no chest is placed before its doorway floor', async t => {
  const w = builderWorld(t), state = progressOf(w.ctx)
  for (const row of w.items) if (row.name === 'minecraft:cobblestone_slab') row.count = 0
  assert.equal((await runWaterguard(w.ctx, { findSite: async () => ({ ...w.origin }) })).code, 'WATERGUARD_SITE_SELECTED')
  const entry = doorway(w.dry)
  for (let tick = 0; tick < 60; tick++) {
    await runWaterguard(w.ctx)
    for (const place of w.places.filter(p => /^chest-/.test(p.stepId))) assert.fail(`${place.stepId} placed with the doorway floor ${entry.filter(s => !model.standing(s, w.getBlock)).map(s => s.id).join(',')} missing`)
  }
  assert.ok(w.places.some(p => /^upper_slab-/.test(p.stepId)), 'the floor that needs no slab item was laid meanwhile')
  assert.equal(state.verifiedPairs?.length ?? 0, 0)
})

test('a chest pair standing before the doorway floor no longer holds the build: the floor is laid, then the pair proved', async t => {
  const w = builderWorld(t), state = progressOf(w.ctx)
  assert.equal((await runWaterguard(w.ctx, { findSite: async () => ({ ...w.origin }) })).code, 'WATERGUARD_SITE_SELECTED')
  // The live state: every floor cell but the doorway's, and the first pair standing on it.
  const missing = new Set(doorway(w.dry).map(step => step.id))
  for (const step of w.dry.steps) {
    if (!(step.component === 'floor' && !missing.has(step.id)) && !/^chest-2-4-0-/.test(step.id)) continue
    for (const cell of step.expectedCells) w.put(cell.position, cell.nativeItem.replace(/^minecraft:/, ''), model.propertiesFor(cell))
  }
  state.pendingUnit = 'chest-2-4-0'
  const codes = []
  let placedBeforeProof = []
  for (let tick = 0; tick < 80 && !(state.verifiedPairs ?? []).length; tick++) {
    const out = await runWaterguard(w.ctx)
    codes.push(out?.code)
    placedBeforeProof = w.places.map(p => p.stepId)
  }
  assert.equal(state.verifiedPairs.length, 1, JSON.stringify({ codes: codes.slice(-12), lines: w.lines.slice(-6), feet: w.feet() }))
  for (const id of missing) assert.ok(placedBeforeProof.includes(id), `${id} laid before the pair was proved`)
  assert.equal(placedBeforeProof.some(id => /^chest-2-3-0-/.test(id)), false, 'the next pair waits for the first one')
  assert.ok(w.lines.some(line => /確認を後にして施工を続けます/.test(line)), 'the deferral is said once')
  assert.ok(codes.filter(code => code === 'WATERGUARD_VERIFY_STORAGE').length <= 2, JSON.stringify(codes))
})
