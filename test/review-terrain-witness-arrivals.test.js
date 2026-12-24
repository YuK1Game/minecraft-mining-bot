'use strict'

// A terrain witness (host/terrain-observer.js) is void once a section it read changes (current). settled() leaves out
// the sections that came after they were read unknown: such a read took nothing from them. Live 2026-12-25 08:22 JST,
// twenty seconds after a join, the mine's band survey ended MINE_TERRAIN_CHANGED while sections around the Bot were
// still arriving.
const test = require('node:test'), assert = require('node:assert/strict')
const { createTerrainObservers } = require('../src/host/terrain-observer')
const { plannerWorld } = require('./helpers/branch-mine-planner-world')

function observers () {
  const versions = new Map(), held = new Set()
  let epoch = 0
  const terrain = createTerrainObservers({ epoch: () => epoch, version: id => versions.get(id) ?? null, received: id => held.has(id) })
  const receive = (id, version) => { versions.set(id, version); held.add(id) }
  return { terrain, versions, held, receive, nextEpoch: () => { epoch++ } }
}

test('a section that comes after it was read unknown leaves a witness settled, though no longer current', () => {
  const t = observers()
  t.receive('0,0,0', 1)
  const witness = t.terrain.observe()
  witness.run(() => { t.terrain.read(0, 0, 0); t.terrain.read(0, 1, 0) })
  assert.equal(witness.current(), true); assert.equal(witness.settled(), true)
  t.receive('0,1,0', 2)
  assert.equal(witness.current(), false); assert.equal(witness.settled(), true)
  // Read again once it came, its blocks were taken: a change after that voids the reads.
  witness.run(() => t.terrain.read(0, 1, 0))
  assert.equal(witness.settled(), true)
  t.versions.set('0,1,0', 3)
  assert.equal(witness.settled(), false)
})

test('a change, an eviction or a new life in a section read whole voids both', () => {
  const changed = observers()
  changed.receive('0,0,0', 1)
  const a = changed.terrain.observe()
  a.run(() => changed.terrain.read(0, 0, 0))
  changed.versions.set('0,0,0', 2)
  assert.equal(a.current(), false); assert.equal(a.settled(), false)
  // Read again after the change, within the same run.
  const b = changed.terrain.observe()
  b.run(() => { changed.terrain.read(0, 0, 0); changed.versions.set('0,0,0', 3); changed.terrain.read(0, 0, 0) })
  assert.equal(b.settled(), false)
  const evicted = observers()
  evicted.receive('0,0,0', 1)
  const c = evicted.terrain.observe()
  c.run(() => evicted.terrain.read(0, 0, 0))
  evicted.versions.delete('0,0,0'); evicted.held.delete('0,0,0')
  assert.equal(c.settled(), false)
  const life = observers()
  const d = life.terrain.observe()
  d.run(() => life.terrain.read(5, 5, 5))
  life.nextEpoch()
  assert.equal(d.settled(), false); assert.equal(d.current(), false)
})

test('a section held only in part (a block update before its section) reads unknown, and its coming leaves the reads settled', () => {
  const t = observers()
  t.versions.set('9,0,9', 7)
  const witness = t.terrain.observe()
  witness.run(() => t.terrain.read(9, 0, 9))
  t.receive('9,0,9', 8)
  assert.equal(witness.current(), false); assert.equal(witness.settled(), true)
})

test('the World witness tells a section it holds whole from one it does not', () => {
  const f = plannerWorld({ minSection: 5 })
  f.section(0, 1, 0, 'stone')
  const witness = f.world.observeTerrain()
  witness.run(() => { f.world.getBlock(1, 20, 1); f.world.getBlock(1, 5, 1) })
  f.section(0, 0, 0, 'stone')
  assert.equal(witness.current(), false); assert.equal(witness.settled(), true)
  f.put({ x: 1, y: 20, z: 1 }, 'air')
  assert.equal(witness.settled(), false)
})
