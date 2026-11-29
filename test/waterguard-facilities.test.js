'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const model = require('../src/modes/house/waterguard-blueprint')
const { facility, repairSteps } = require('../src/modes/house/house-facilities')
const { chestOf, bedOf } = require('../src/modes/house/house-spawn')
const { createOpenStand } = require('../src/modes/open-stand')
const { createHouseProtection, inYard } = require('../src/safety/house-protection')
const { inView } = require('../src/modes/dragon-supply-gather')
const { accessLayout } = require('../src/modes/house/waterguard-access')
const { waterguardWorld, received } = require('./helpers/waterguard-world')

test('rotated new facilities expose one bed, three furnace alternatives, table and all thirty pairs with known access stands', () => {
  for (const rotation of [0, 90, 180, 270]) {
    const f = waterguardWorld({ rotation }), room = accessLayout(f.origin).inner.inside
    for (const name of ['bed', 'chest', 'furnace', 'table', 'entrance']) assert.equal(facility(f.getBlock, f.origin, name).state, 'standing', `${rotation}/${name}`)
    assert.equal(f.steps.filter(s => s.item === 'furnace').length, 3)
    assert.deepEqual(chestOf(f.origin), model.chestPairs(f.origin)[0][0].position)
    assert.deepEqual(bedOf(f.origin), f.steps.find(s => s.item === 'bed').position)
    const access = createOpenStand({ getBlock: f.getBlock, getFeet: () => room, walk: async () => false })
    for (const step of f.steps.filter(s => ['chest', 'furnace', 'crafting_table', 'bed'].includes(s.item))) assert.ok(access.stands(step.position).length > 0, `${rotation}/${step.id} needs a received, unobstructed open stand`)
  }
})

test('active furnace and occupied bed remain standing; missing furniture retains precise repair dependencies', () => {
  const f = waterguardWorld(), furnaces = f.steps.filter(s => s.item === 'furnace'), bed = f.steps.find(s => s.item === 'bed')
  for (const furnace of furnaces.slice(0, 2)) f.set(furnace.position, received('air'))
  const third = furnaces[2], b = f.getBlock(third.position.x, third.position.y, third.position.z)
  f.set(third.position, received('lit_furnace', b.properties))
  assert.deepEqual(facility(f.getBlock, f.origin, 'furnace').at, third.position)
  for (const cell of bed.cells) { const b = f.getBlock(cell.x, cell.y, cell.z); f.set(cell, { ...b, properties: { ...b.properties, occupied_bit: 1 } }) }
  assert.equal(facility(f.getBlock, f.origin, 'bed').state, 'standing')
  f.set(bed.position, { known: false }); assert.equal(facility(f.getBlock, f.origin, 'bed').state, 'unknown')
  f.set(bed.position, received('air'))
  const table = f.steps.find(s => s.item === 'crafting_table'), floor = f.steps.find(s => s.position.x === bed.position.x && s.position.y === bed.position.y - 1 && s.position.z === bed.position.z)
  f.set(table.position, received('air')); f.set(floor.position, received('air'))
  const repairs = repairSteps(f.getBlock, f.origin, 'bed')
  assert.ok(repairs.includes(bed.id)); assert.ok(repairs.includes(table.id)); assert.ok(repairs.includes(floor.id))
})

test('a placed iron door requires its own two buttons while the unfinished second doorway may still be empty', () => {
  const f = waterguardWorld(), { outer, inner } = accessLayout(f.origin)
  for (const cell of inner.step.cells) f.set(cell, received('air'))
  for (const b of inner.buttons) f.set(b.position, received('air'))
  assert.equal(facility(f.getBlock, f.origin, 'entrance').state, 'standing')
  f.set(outer.buttons[0].position, received('air'))
  const state = facility(f.getBlock, f.origin, 'entrance')
  assert.equal(state.state, 'broken'); assert.ok(state.missing.some(s => s.id === outer.buttons[0].id))
})

test('protection tracks new rotated footprint, doors and retaining ground while preserving the old house', () => {
  const old = { x: -40, y: 63, z: -40 }, raw = received('cobblestone')
  let origin = { x: 100, y: 64, z: 100, blueprint: model.ID, rotation: 0 }
  const protected_ = createHouseProtection(() => ({ origin, protectedOrigins: [old] }), { includeYardRing: true })
  for (const rotation of [0, 90, 180, 270]) {
    origin = { ...origin, rotation }
    for (const local of [[16, 1, 14], [17, 0, 14], [18, -2, 17], [15, 8, 9]]) {
      const at = model.transform(local, origin)
      assert.equal(protected_(raw, at.x, at.y, at.z).houseBlock, true, `${rotation}/${local}`)
    }
    const yard = model.transform([24, -5, 14], origin)
    assert.equal(inYard(origin, yard, raw), true)
    assert.equal(inYard(origin, yard, received('oak_log', { pillar_axis: 'y' })), false)
  }
  assert.equal(protected_(raw, old.x, old.y, old.z).houseBlock, true)
  assert.equal(protected_({ known: false }, old.x, old.y, old.z).known, false)
})

test('gathering protects the reserved new site while the old home is still active', () => {
  const origin = { x: 0, y: 64, z: 0, blueprint: model.ID, rotation: 0 }, protectedStone = { x: 22, y: 64, z: 9 }, available = { x: 26, y: 64, z: 9 }
  const ctx = { shared: { playerHouse: { origin: { x: -70, y: 64, z: -70 } } }, memory: { early: { waterguard: { origin } } }, runtime: { raw: () => ({ dimension: 'overworld' }) }, getFeet: () => ({ x: 24.5, y: 64, z: 9.5 }), getBlock: (x, y, z) => [protectedStone, available].some(p => p.x === x && p.y === y && p.z === z) ? received('stone') : received('air') }
  assert.deepEqual(inView(ctx, 'cobblestone').map(({ distance, ...p }) => p), [available])
})
