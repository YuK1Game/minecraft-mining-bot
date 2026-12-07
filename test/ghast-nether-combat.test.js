'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const profiles = require('../src/combat/combat-profiles')
const { createPlayerCover } = require('../src/modes/player-cover')
const { fleeWanted } = require('../src/modes/player-flee')
const { retreatFromFlyer } = require('../src/modes/dragon-nether-route')
const { walkableCells } = require('../src/modes/player-drops')
const { createCombatExposure } = require('../src/combat/combat-exposure')
const { createControlOwner } = require('../src/modes/control-owner')

test('ghast profile never requests melee approach and allows ranged or melee only', () => {
  assert.deepEqual(profiles.allowedModes('minecraft:ghast', { hasBow: true, distance: 18 }), ['ranged'])
  assert.deepEqual(profiles.allowedModes('minecraft:ghast', { hasBow: false, distance: 18 }), [])
  assert.deepEqual(profiles.allowedModes('minecraft:ghast', { hasBow: false, distance: 2.5 }), ['melee'])
})

test('player-cover steps back on open terrain when hit by a ghast beyond bow range or without a bow', async () => {
  const getBlock = (x, y, z) => {
    if (y === 83 && z === 0 && x >= 0 && x <= 6) return { known: true, name: 'minecraft:basalt', boundingBox: 'block' }
    return { known: true, name: 'minecraft:air', boundingBox: 'empty' }
  }
  const sight = createCombatExposure({ world: { getBlock }, entities: {}, scopeOf: () => null }).sight
  const cells = position => walkableCells(position, getBlock).values()
  let time = 100000
  const at = { x: 0.5, y: 84 + 1.62, z: 0.5 }
  const walks = []
  const shared = { playerWanted: true, recentDamageNoPrimary: { at: time - 1000 } }
  const sleep = async ms => { time += ms }
  const ghast = { entityType: 'minecraft:ghast', hostile: true, position: { x: -34.5, y: 90, z: 0.5 } }
  const cover = createPlayerCover({
    getMode: () => 'player', shared, now: () => time, sleep,
    owner: createControlOwner({ shared, now: () => time, fight: () => null, sleep }),
    agent: { running: () => false, stop: () => {} },
    getState: () => ({ health: 14, position: at, inventory: { items: [{ name: 'minecraft:bow', count: 1 }, { name: 'minecraft:arrow', count: 8 }] } }),
    hostiles: () => [ghast], sight, cells,
    walk: async target => { walks.push(target); Object.assign(at, { x: target.x, y: target.y + 1.62, z: target.z }); return true }
  })
  assert.equal(await cover.tick(), true)
  assert.equal(walks.length, 1)
  assert.ok(walks[0].x > 1.5, 'moves away from the ghast along the safe ledge')
})

test('player-flee recognizes a ghast shooting from 20-40 m when hurt and just hit', () => {
  const ghast = { entityType: 'minecraft:ghast', hostile: true, position: { x: 30, y: 90, z: 0 } }
  assert.equal(fleeWanted({ health: 6, hostiles: [ghast], position: { x: 0, y: 85.62, z: 0 }, struck: true })?.name, 'ghast')
})

test('retreatFromFlyer walks back along the recorded nether route away from a ghast', async () => {
  const getBlock = (x, y, z) => {
    if (y === 83 && z === 0 && x >= 10 && x <= 14) return { known: true, name: 'minecraft:basalt', boundingBox: 'block' }
    return { known: true, name: 'minecraft:air', boundingBox: 'empty' }
  }
  const feet = { x: 14.5, y: 84, z: 0.5 }
  const walks = []
  const ctx = {
    getBlock,
    getFeet: () => feet,
    where: () => ({ x: feet.x, y: feet.y + 1.62, z: feet.z }),
    runtime: { raw: () => ({ dead: false, health: 14, phase: 'spawned' }), host: () => ({ world: { revision: () => null } }) },
    hands: { walk: async p => { walks.push(p); return true } }
  }
  const nether = { route: [{ x: 10, y: 84, z: 0 }, { x: 12, y: 84, z: 0 }] }
  const ghast = { entityType: 'minecraft:ghast', position: { x: 25, y: 90, z: 0.5 }, distance: 12 }
  const res = await retreatFromFlyer(ctx, nether, [ghast])
  assert.ok(res)
  assert.equal(walks.length, 1)
  assert.equal(walks[0].x, 12.5)
})

test('magma cubes and slimes are fought with the sword, never the bow', () => {
  assert.deepEqual(profiles.allowedModes('minecraft:slime', { hasBow: true, distance: 20 }), ['melee', 'approach'])
  assert.deepEqual(profiles.allowedModes('minecraft:magma_cube', { hasBow: true, distance: 20 }), ['melee'])
})
