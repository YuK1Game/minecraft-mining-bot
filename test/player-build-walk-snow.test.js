'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { createMining } = require('../src/actions/mining')
const { buildWalk } = require('../src/modes/player-build-walk')

function ridge () {
  const state = { phase: 'spawned', dimension: 'overworld', gameMode: 'survival', position: { x: 0.5, y: 66.62, z: 0.5 },
    health: 20, inventory: { known: true, items: [] }, selectedSlot: null, heldItem: null }
  const block = name => ({ name: 'minecraft:' + name, runtimeId: name === 'snow' ? 5 : 1, known: true, extra: [], boundingBox: name === 'air' ? 'empty' : 'block' })
  const snow = block('snow')
  const target = { x: 1, y: 65, z: 0 }
  const world = { getBlock: (x, y, z) => {
    if (x === 1 && y === 65 && z === 0) return snow
    return block(y < 65 ? 'packed_ice' : 'air')
  } }
  const input = { lookAt () {}, start () {}, stop () {}, sendAction () {}, stats: () => ({ running: false }) }
  const mining = createMining({ getState: () => state, world, getInput: () => input })
  return { state, block, target, world, snow, mining }
}

test('a full travel pack does not prevent clearing a grass block on the way out', async () => {
  const f = ridge()
  Object.assign(f.snow, f.block('grass_block'))
  f.state.inventory.items = Array.from({ length: 36 }, (_, slot) => ({ slot, name: 'minecraft:dirt', count: 64 }))
  let feet = { x: 0.5, y: 65, z: 0.5 }
  const ports = {
    feet: () => feet, block: f.world.getBlock, fill: () => 0,
    canMine: p => f.mining.preview([p]).ready,
    mine: async p => {
      assert.equal(p.travelStep, true)
      Object.assign(f.snow, f.block('air'))
      return true
    },
    walk: async p => { feet = p; return true }
  }
  const out = await buildWalk({ ports, target: f.target, done: p => p.x === 1 && p.z === 0 && p.y === 65, limits: { pad: 0, rise: 0 }, rounds: 1 })
  assert.equal(out.ok, true, JSON.stringify(out))
})

test('a player walk can clear the exact received snow obstacle on an ice ridge once and then walk onto the cleared cell', async () => {
  const f = ridge()
  let feet = { x: 0.5, y: 65, z: 0.5 }
  const calls = []
  const ports = {
    feet: () => feet, block: f.world.getBlock, fill: () => 0,
    canMine: p => f.mining.preview([p]).ready,
    mine: async p => {
      assert.equal(p.accessPreparation, 'travel_snow')
      assert.equal(p.expectedRuntimeId, 5)
      calls.push(p)
      Object.assign(f.snow, f.block('air'))
      return true
    },
    walk: async p => {
      assert.equal(f.snow.name, 'minecraft:air')
      feet = p
      return true
    }
  }
  const out = await buildWalk({ ports, target: f.target, done: p => p.x === 1 && p.z === 0 && p.y === 65, limits: { pad: 0, rise: 0 }, rounds: 1 })
  assert.equal(out.ok, true, JSON.stringify(out))
  assert.equal(calls.length, 1)
})

test('a travel snow clearance cannot harvest snow for a quarry, break ice or clear unverified, protected or wet ground', () => {
  for (const issue of ['valid', 'plain', 'ice', 'powder', 'changed', 'protected', 'wet', 'unknown', 'placed', 'dimension']) {
    const f = ridge()
    const target = { ...f.target, accessPreparation: 'travel_snow', expectedName: 'minecraft:snow', expectedRuntimeId: 5 }
    if (issue === 'protected') f.snow.protected = true
    if (issue === 'wet') f.snow.extra = [f.block('water')]
    if (issue === 'unknown') f.snow.known = false
    if (issue === 'placed') f.snow.natural = false
    if (issue === 'ice') f.snow.name = 'minecraft:ice'
    if (issue === 'powder') f.snow.name = 'minecraft:powder_snow'
    if (issue === 'changed') f.snow.runtimeId++
    if (issue === 'dimension') f.state.dimension = 'nether'
    const preview = f.mining.preview([issue === 'plain' ? f.target : target])
    assert.equal(preview.ready, issue === 'valid', issue + ' ' + JSON.stringify(preview.errors))
  }
})

async function snowyStep (problem) {
  const f = ridge(), target = { x: 1, y: 64, z: 0 }
  let feet = { x: 0.5, y: 65, z: 0.5 }, cancelled = false
  let layer = { ...f.block('snow_layer'), boundingBox: 'empty', properties: { covered_bit: 0, height: 0 } }
  let floor = f.block('grass_block')
  if (problem === 'protected') layer.protected = true
  if (problem === 'covered') layer.properties.covered_bit = 1
  if (problem === 'unknown') layer.known = false
  if (problem === 'wet') layer.extra = [f.block('water')]
  const world = { getBlock: (x, y, z) => {
    if (x === 1 && z === 0 && y === 65) return layer
    if (x === 1 && z === 0 && y === 64) return floor
    return f.block(y < 65 ? 'grass_block' : 'air')
  } }
  const mining = createMining({ getState: () => f.state, world, getInput: () => ({}) })
  const dug = []
  const ports = {
    feet: () => feet, block: world.getBlock, fill: () => 0,
    canMine: p => mining.preview([p]).ready,
    mine: async p => {
      assert.equal(p.travelStep, true)
      assert.equal(mining.preview([p]).ready, true)
      dug.push(p.y)
      if (p.y === 65) {
        if (problem !== 'no receipt') layer = f.block('air')
        if (problem === 'changed') floor = f.block('dirt')
        if (problem === 'cancelled') cancelled = true
      } else floor = f.block('air')
      return true
    },
    walk: async p => { feet = p; return true }
  }
  if (!problem) assert.equal(ports.canMine({ ...target, travelStep: true }), false)
  const out = await buildWalk({ ports, target, done: p => p.x === 1 && p.z === 0 && p.y === 64,
    aborted: () => cancelled, limits: { pad: 0, rise: 0 }, rounds: 1 })
  return { out, dug }
}

test('a walkable zero-height layer covering the next downhill cut is mined before the soil', async () => {
  const { out, dug } = await snowyStep()
  assert.deepEqual(dug, [65, 64], JSON.stringify(out))
  assert.equal(out.ok, true)
})

test('a refused, unreceived or interrupted snow clearance never authorizes the underlying cut', async () => {
  for (const problem of ['protected', 'covered', 'unknown', 'wet', 'no receipt', 'changed', 'cancelled']) {
    const { out, dug } = await snowyStep(problem)
    assert.equal(out.ok, false, problem)
    assert.deepEqual(dug, ['no receipt', 'changed', 'cancelled'].includes(problem) ? [65] : [], problem)
  }
})
