'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { createMineGeometry } = require('../src/modes/mining/mine-geometry')
const { enterMine } = require('../src/modes/mining/mine-route')
const { insideMine } = require('../src/modes/mining/mine-location')

test('a dry cave crossing future branches does not take all three chances to walk back into the mine', async () => {
  const scope = { profile: 'p', realmId: 'r', dimension: 'overworld' }
  const plan = createMineGeometry({ scope, anchor: { x: 0, z: 0 }, surfaceY: 64, upperY: 16 })
  const branch = { plan, shaft: { depth: 16, landings: { upper: true } },
    progress: { upper: { cursor: 5, blocked: [{ fromCursor: 4, toCursor: 5 }] } } }
  const raw = { profile: 'p', realm: { id: 'r' }, dimension: 'overworld', connectionId: 'c1', startedAt: 's',
    runtimeEntityId: '1', lifecycle: { deathId: 0 }, phase: 'spawned', health: 20 }
  let feet = { x: 18.5, y: 16, z: 11.5 }, rises = 0
  const attempts = []
  const ctx = {
    shared: {}, cancelled: () => false, getFeet: () => feet,
    runtime: { raw: () => raw, mineState: () => raw, inventory: () => ({ known: true, items: [] }) },
    getBlock (x, y, z) {
      if (y === 15) return { known: true, name: 'minecraft:stone', boundingBox: 'block' }
      if (y === 16 || y === 17) return { known: true, name: 'minecraft:cave_air', boundingBox: 'empty' }
      return { known: false }
    },
    climbUp: async () => { rises++ },
    hands: { walk: async target => { attempts.push(target); feet = target } }
  }
  assert.equal(insideMine(ctx, branch), false)
  const result = await enterMine(ctx, branch)
  assert.equal(result.code, 'MINE_INSIDE')
  assert.equal(insideMine(ctx, branch), true)
  assert.deepEqual(attempts, [{ x: 11.5, y: 16, z: 11.5 }])
  assert.equal(rises, 0)
})
