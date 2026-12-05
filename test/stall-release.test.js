'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { releaseStalledTargets, AVOID_MS } = require('../src/modes/goal/stall-release')
const { coolLava } = require('../src/modes/dragon-early-quarry')

// Live 2026-12-05: three stalls of one day each kept their target through 43 and more decisions.
test('a stalled goal lets go of the lava basin, the remembered basin and the mine step it kept', async () => {
  const lava = { x: 5, y: -55, z: 0 }
  const record = { early: { mine: {
    pond: { bank: { x: 4, y: -55, z: 0 }, stand: { x: 4, y: -54, z: 0 }, water: { x: 4, y: -54, z: 0 }, lava, waits: 0 },
    lavaHint: { lava: { x: 9, y: -55, z: 9 } },
    branch: { approachMiss: { stepId: 'lower:branch-40-left:1', count: 1, limit: 3 } }
  } } }
  const dropped = releaseStalledTargets(record, { now: () => 1000 })
  assert.deepEqual(dropped, ['lava 5,-55,0', 'lavaHint', 'mine lower:branch-40-left:1'])
  assert.equal(record.early.mine.pond, undefined)
  assert.equal(record.early.mine.lavaHint, undefined)
  assert.deepEqual(record.early.mine.badLava, [{ ...lava, until: 1000 + AVOID_MS }])
  assert.equal(record.early.mine.branch.approachMiss.count, 3, 'the next miss skips the step')

  // The same basin is not chosen again by the pour at the feet (the 21:35-22:00 case).
  const block = (name, box = 'block') => ({ known: true, name: 'minecraft:' + name, boundingBox: box, properties: name === 'lava' ? { liquid_depth: 0 } : {}, extra: [] })
  const world = new Map([['5,-55,0', block('lava', 'empty')], ['4,-55,0', block('deepslate')]])
  const ctx = {
    memory: record, cancelled: () => false, shared: {}, log: () => {}, now: () => 2000,
    runtime: { inventory: () => ({ known: true, items: [{ name: 'minecraft:water_bucket', slot: 0, count: 1 }] }) },
    getBlock: (x, y, z) => world.get(`${x},${y},${z}`) ?? (y < -55 ? block('deepslate') : block('air', 'empty')),
    getFeet: () => ({ x: 4.5, y: -54, z: 0.5 }),
    supplies: { waterAt: async () => { throw Error('must not pour on a basin let go') } }
  }
  assert.equal(await coolLava(ctx, [lava]), false)
})

test('a placed pond and an empty record are left as they are', () => {
  const record = { early: { mine: { pond: { placed: true, lava: { x: 1, y: 2, z: 3 } } } } }
  assert.deepEqual(releaseStalledTargets(record), [])
  assert.ok(record.early.mine.pond)
  assert.deepEqual(releaseStalledTargets(null), [])
})

test('dropped items age only while the Bot is near their site', () => {
  const { lootAge } = require('../src/modes/dragon-recovery')
  const loot = { position: { x: 0, y: 60, z: 0 }, at: 0 }
  const far = { x: 130, y: 80, z: 0 }, near = { x: 10, y: 60, z: 0 }
  assert.equal(lootAge(loot, far, 60000), 30000, 'the first half minute counts')
  assert.equal(lootAge(loot, far, 20 * 60000), 30000, 'away from the site nothing ages')
  assert.equal(lootAge(loot, near, 20 * 60000 + 60000), 90000)
  assert.equal(lootAge(loot, far, 2 * 60 * 60000), Infinity, 'kept an hour at most')
})
