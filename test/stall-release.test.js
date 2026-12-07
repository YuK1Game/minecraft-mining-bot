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

// Live 2026-12-06 06:42-06:51 JST: the finish let go at decisions 75 and 76 came back with the next step's new copy.
test('what a release lets go is saved, unless a step still runs and saves it itself', () => {
  const { releaseAndSave } = require('../src/modes/goal/stall-release')
  const saved = []
  const record = () => ({ early: { mine: { branch: { segmentTask: { stepId: 'upper:branch-26-left:3' } } } } })
  const one = record()
  assert.deepEqual(releaseAndSave(one, { save: value => saved.push(value) }), ['mine finish upper:branch-26-left:3'])
  assert.deepEqual(saved, [one])
  assert.equal(saved[0].early.mine.branch.segmentTask.closingHazard, true)
  releaseAndSave(record(), { save: value => saved.push(value), running: () => true })
  releaseAndSave({ early: {} }, { save: value => saved.push(value) })
  assert.equal(saved.length, 1, 'nothing let go, or a running step, saves nothing here')
  assert.doesNotThrow(() => releaseAndSave(record(), { save: () => { throw new Error('no world') } }))
})

// Live 2026-12-07 06:02-09:47 JST: an already-started mine stuck on NO_BUILD_ROUTE at its entrance
// was never released by mineShaftEntry (which only checked unstarted shafts).
test('an already-started mine with entryUnreachable retires and enables directFallback on stall release', () => {
  const record = {
    early: {
      mine: {
        branch: {
          plan: { shaft: { topY: 101 } },
          shaft: { entry: true, depth: 60, landings: { upper: true } },
          entryUnreachable: 1,
          segmentTask: { stepId: 'lower:branch-1-left:0' }
        }
      }
    }
  }
  const first = releaseStalledTargets(record, { now: () => 1000 })
  assert.ok(first.includes('mine entry unreachable retry'))
  assert.equal(record.early.mine.branch.retiring, undefined)

  const second = releaseStalledTargets(record, { now: () => 2000 })
  assert.ok(second.includes('mine entry unreachable retire'))
  assert.equal(record.early.mine.branch.retiring, 'MINE_ENTRY_UNREACHABLE')
  assert.equal(record.early.mine.branch.segmentTask, undefined)
  assert.equal(record.early.mine.directFallback.until, 2000 + AVOID_MS)
  assert.equal(record.early.mine.directFallback.reason, 'MINE_ENTRY_UNREACHABLE')
})

test('repeated stall decisions with no other release target enable mine directFallback', () => {
  const record = {
    early: {
      mine: {
        branch: {
          plan: { shaft: { topY: 101 } },
          shaft: { entry: true, depth: 60, landings: { upper: true } }
        }
      }
    }
  }
  assert.deepEqual(releaseStalledTargets(record, { now: () => 1000 }), [])
  assert.equal(record.early.mine.directFallback, undefined)
  assert.deepEqual(releaseStalledTargets(record, { now: () => 2000 }), ['mine direct fallback'])
  assert.equal(record.early.mine.directFallback.until, 2000 + AVOID_MS)
  assert.equal(record.early.mine.directFallback.reason, 'MINE_STALLED')
})
