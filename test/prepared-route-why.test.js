'use strict'
// A refused start names what changed since the preview (movement/prepared-route.js `why`, `differs`).
const test = require('node:test')
const assert = require('node:assert/strict')
const { createPreparedRouteCache } = require('../src/movement/prepared-route')

const context = (over = {}) => ({
  state: { profile: 'bot', connectionId: 'c', startedAt: 's', runtimeEntityId: 1n, dimension: 'overworld', health: 9, positionUpdatedAt: 't1', positionSource: 'server', ...over.state },
  initial: { onGround: true, position: { x: 0, y: 64, z: 0 }, ...over.initial }, target: { x: 3, y: 64, z: 0 }, settings: { maxDistance: 12, ...over.settings },
  sprint: true, automatic: false, allowWater: false, emergency: true, allowLowHealth: true
})

test('a refused start names the part that changed, and the cache still refuses it', () => {
  let time = 0, terrain = true
  const world = { revision: () => 1, getBlock: () => null, observeTerrain: () => ({ run: fn => fn(), current: () => terrain, reuse: () => terrain }) }
  const cache = createPreparedRouteCache({ world, clock: () => time })
  assert.equal(cache.why(context()), 'not_stored')
  cache.set(context(), { ready: true }, cache.observe())
  assert.deepEqual(cache.get(context()), { ready: true })
  for (const [over, name] of [
    [{ state: { health: 10 } }, 'health'],
    [{ state: { positionUpdatedAt: 't2' }, initial: { position: { x: 0.1, y: 64, z: 0 } } }, 'positionUpdatedAt,initial.position'],
    [{ settings: { avoidance: [{ x: 1 }] } }, 'settings.avoidance']
  ]) {
    assert.equal(cache.get(context(over)), null)
    assert.equal(cache.why(context(over)), name)
  }
  time = 501
  assert.equal(cache.get(context()), null)
  assert.equal(cache.why(context()), 'age')
  time = 0; terrain = false
  assert.equal(cache.get(context()), null)
  assert.equal(cache.why(context()), 'terrain')
})
