'use strict'

// An edge of the body over lava one block down (src/modes/ledge-footing.js `lavaUnderEdge`). Terrain as received in the
// warped forest (nether, 2027-01-01); the stance is the one of 2027-01-02 00:52-00:58 JST. Real: the planner, its
// physics and the scaffold's hands. Stand-in: the server's answer to a placed block.
const test = require('node:test')
const assert = require('node:assert/strict')
const { createNavigator } = require('../src/movement/navigation')
const { createScaffoldPorts } = require('../src/modes/player-scaffold-ports')
const { lavaUnderEdge } = require('../src/modes/ledge-footing')
const rows = require('./fixtures/nether-lava-rim.json')

const EMPTY = /^(?:air|lava|flowing_lava|fire)$/
function scene ({ feet = { x: -383, y: 84, z: 54.8 }, items = [{ slot: 0, name: 'minecraft:netherrack', count: 56 }], refuses = 0 } = {}) {
  const cells = new Map(Object.entries(rows)), placed = []
  const getBlock = (x, y, z) => { const name = cells.get(`${x},${y},${z}`); return name ? { known: true, name: `minecraft:${name}`, boundingBox: EMPTY.test(name) ? 'empty' : 'block', properties: {}, extra: [] } : { known: false } }
  const plan = () => {
    const navigator = createNavigator({ world: { getBlock, revision: () => placed.length } })
    const state = navigator.physics.fromServer({ position: { x: feet.x, y: feet.y + 1.62, z: feet.z }, rotation: { yaw: 0, pitch: 0 }, gameMode: 'survival' }, { onGround: true })
    return navigator.plan(state, { x: -381.5, y: 84, z: 53.5 }, { maxDistance: 16 })
  }
  const ports = createScaffoldPorts({
    operations: {
      inventory: { equip: async () => {} }, mining: {}, movement: { start: () => { throw new Error('no step over lava') } },
      interactions: { previewPlaceAgainst: () => ({ ready: true }), placeAgainst: async o => { placed.push(o); if (placed.length > refuses) cells.set(`${o.position.x},${o.position.y},${o.position.z}`, 'netherrack') } }
    },
    getBlock, getFeet: () => ({ ...feet }), getInventory: () => ({ known: true, items }), getMotion: () => ({ phase: 'idle' }), pillarStep: async () => ({}), sleep: async () => {}
  })
  return { ports, plan, placed, getBlock, feet }
}

test('with an edge of the body over lava no walk starts; the lava is filled from a face the eye sees, and the walk is planned', async () => {
  const s = scene()
  assert.equal(s.plan().reason, 'The starting footprint has no known safe support')
  assert.deepEqual(lavaUnderEdge(s.getBlock, s.feet), [{ x: -384, y: 83, z: 54 }])
  assert.equal(await s.ports.footing(), true)
  assert.equal(s.placed.length, 1)
  assert.deepEqual(s.placed[0].position, { x: -384, y: 83, z: 54 })
  assert.deepEqual(s.placed[0].clicked, { x: -384, y: 82, z: 54 }, 'the floor of the lava, not the edge-on face of the block underfoot')
  const route = s.plan()
  assert.equal(route.ready, true, route.reason)
})

test('a face the server does not take is followed by another', async () => {
  const s = scene({ refuses: 1 })
  assert.equal(await s.ports.footing(), true)
  assert.equal(s.placed.length, 2)
  assert.notDeepEqual(s.placed[1].clicked, s.placed[0].clicked)
})

test('away from the lava, or with no block to fill it, nothing is placed', async () => {
  const clear = scene({ feet: { x: -381.5, y: 84, z: 53.5 } })
  assert.equal(await clear.ports.footing(), false)
  assert.equal(clear.placed.length, 0)
  const empty = scene({ items: [] })
  assert.equal(await empty.ports.footing(), false)
  assert.equal(empty.placed.length, 0)
})
