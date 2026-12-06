'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { createPhysics } = require('../src/movement/physics')
const profiles = require('../src/combat/combat-profiles')
const { createPlayerCover } = require('../src/modes/player-cover')
const { fleeWanted } = require('../src/modes/player-flee')
const { retreatFromFlyer } = require('../src/modes/dragon-nether-route')
const { walkableCells } = require('../src/modes/player-drops')
const { createCombatExposure } = require('../src/combat/combat-exposure')
const { createControlOwner } = require('../src/modes/control-owner')

test('stationary physics on a narrow ledge beside open lava does not throw, while walking over lava still throws', () => {
  // Single-wide basalt ledge at x=2037, y=83, z=1452; open lava at x=2036, y=83, z=1452.
  const world = {
    getBlock: (x, y, z) => {
      if (x === 2037 && y === 83 && z === 1452) return { known: true, name: 'minecraft:basalt', properties: {}, extra: [] }
      if (x === 2036 && y === 83 && z === 1452) return { known: true, name: 'minecraft:lava', properties: { liquid_depth: 0 }, extra: [] }
      if (y <= 82) return { known: true, name: 'minecraft:netherrack', properties: {}, extra: [] }
      return { known: true, name: 'minecraft:air', properties: {}, extra: [] }
    }
  }
  const physics = createPhysics({ world, allowWater: true })
  // Footprint overhangs 0.05 blocks into x=2036 (above the lava at y=83), body stays dry at y=84..85.8.
  const state = physics.fromServer({
    position: { x: 2037.25, y: 84 + 1.62, z: 1452.5 },
    rotation: { yaw: 90, pitch: -20 },
    gameMode: 'survival'
  })
  assert.equal(state.onGround, true)
  assert.equal(physics.waterSurface(state.position), null)
  const settled = physics.step(state, {})
  assert.equal(settled.onGround, true)
  assert.equal(settled.isInLava, false)
  // Walking with movement controls toward/over the lava column remains rejected.
  assert.throws(() => physics.step(state, { forward: true }), /Lava/)
})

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
