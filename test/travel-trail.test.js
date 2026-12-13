'use strict'
// Live 2026-12-11 02:34-02:40 JST: house → overworld gate (about 180 m) took 6 m 51 s, the relay search going back and
// forth over the same high ground every trip. An arrived trip's trail is walked again (src/travel/travel-trail.js).
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createTravelTrail } = require('../src/travel/travel-trail')
const { createLongTravel } = require('../src/travel/long-travel')

const line = (from, to, n) => Array.from({ length: n + 1 }, (_, i) => ({ x: from.x + (to.x - from.x) * i / n, y: 70, z: from.z + (to.z - from.z) * i / n }))

test('an arrived trip keeps its trail, and the next trip either way walks its points ahead', () => {
  let saved = null, t = 0
  const trail = createTravelTrail({ store: list => { saved = list }, now: () => t })
  const path = line({ x: 0, z: 0 }, { x: 100, z: 0 }, 50)
  trail.begin(path[0], { x: 100, z: 0 }, 'overworld')
  for (const p of path.slice(1)) trail.step(p)
  t = 60000
  assert.ok(trail.arrive(path[path.length - 1]))
  assert.equal(saved.length, 1)
  trail.begin({ x: 1, y: 70, z: 1 }, { x: 105, z: 3 }, 'overworld')
  const next = trail.next({ x: 1, y: 70, z: 1 }, { x: 105, z: 3 }, 'overworld')
  assert.ok(next && next.trail && next.x > 8 && next.x <= 16, JSON.stringify(next))
  trail.failed(next)
  const other = trail.next({ x: 1, y: 70, z: 1 }, { x: 105, z: 3 }, 'overworld')
  assert.ok(other && other.x < next.x, 'a failed point is not offered again')
  trail.end()
  trail.begin({ x: 99, y: 70, z: 0 }, { x: 2, z: 0 }, 'overworld')
  const back = trail.next({ x: 99, y: 70, z: 0 }, { x: 2, z: 0 }, 'overworld')
  assert.ok(back && back.x < 99 && back.x >= 85, JSON.stringify(back))
  assert.equal(trail.next({ x: 99, y: 70, z: 0 }, { x: 2, z: 0 }, 'the_nether'), null, 'another dimension has no trail')
  assert.equal(trail.next({ x: 50, y: 70, z: 40 }, { x: 2, z: 0 }, 'overworld'), null, 'off the trail')
})

test('a slower trip between the same ends does not replace a faster trail; a short trip keeps none', () => {
  let t = 0
  const trail = createTravelTrail({ now: () => t })
  const path = line({ x: 0, z: 0 }, { x: 80, z: 0 }, 20)
  trail.begin(path[0], { x: 80, z: 0 }, 'o'); path.forEach(p => trail.step(p)); t = 30000; trail.arrive(path[20])
  trail.begin(path[20], { x: 0, z: 0 }, 'o'); [...path].reverse().forEach(p => trail.step(p)); t = 200000; assert.equal(trail.arrive(path[0]), null)
  assert.equal(trail.trails()[0].ms, 30000)
  trail.begin({ x: 0, y: 70, z: 0 }, { x: 20, z: 0 }, 'o'); trail.step({ x: 20, y: 70, z: 0 }); assert.equal(trail.arrive({ x: 20, y: 70, z: 0 }), null)
})

test('long travel walks a trail point before searching for a relay point', async () => {
  let feet = { x: 0, y: 70, z: 0 }, searched = 0
  const walked = []
  const trail = createTravelTrail()
  const old = line({ x: 0, z: 0 }, { x: 100, z: 0 }, 25)
  trail.begin(old[0], { x: 100, z: 0 }, 'overworld'); old.forEach(p => trail.step(p)); trail.arrive(old[25])
  const travel = createLongTravel({
    getState: () => ({ phase: 'spawned', health: 20, dimension: 'overworld', position: { x: feet.x, y: feet.y + 1.62, z: feet.z }, lifecycle: { deathId: 0 } }),
    chunkTravel: { start: async () => {}, status: () => ({ busy: false, phase: 'failed' }) },
    findPoint: async (from, dest) => { searched++; return { x: Math.min(dest.x, from.x + 12), y: 70, z: 0 } },
    walkTo: async p => { walked.push(p); feet = { x: p.x, y: p.y, z: p.z }; return { ok: true } },
    trail, sleep: async () => {}
  })
  travel.start({ destination: { x: 100, z: 0 } })
  for (let i = 0; i < 200 && travel.status().busy; i++) await new Promise(r => setImmediate(r))
  assert.equal(travel.status().phase, 'arrived')
  assert.ok(walked.length >= 4 && walked.slice(0, 4).every(p => p.trail), JSON.stringify(walked.slice(0, 4)))
  assert.ok(searched <= 1, `relay searches ${searched}`)
})

test('a stretch that went round is cut from the trail before it is kept', () => {
  const { unloop } = require('../src/travel/travel-trail')
  const pts = [{ x: 0, y: 70, z: 0 }, { x: 8, y: 70, z: 0 }, { x: 8, y: 70, z: 8 }, { x: 16, y: 70, z: 8 }, { x: 9, y: 70, z: 1 }, { x: 16, y: 70, z: 0 }]
  assert.deepEqual(unloop(pts).map(p => p.x), [0, 8, 16])
})

test('a saved trail that leads into a rejected loop falls back to a new relay in the same pass', async () => {
  const A = { x: 0.5, y: 70, z: 0.5 }, B = { x: 12.5, y: 70, z: 0.5 }, goal = { x: 80.5, z: 0.5 }
  let feet = A, detourCount = 0, skipped = 0, found = 0
  const travel = createLongTravel({
    getState: () => ({ phase: 'spawned', health: 20, position: { ...feet, y: feet.y + 1.62 } }),
    chunkTravel: { start: () => assert.fail('a new relay is available'), status: () => ({ busy: false }) },
    trail: { next: p => {
      if (detourCount && p.x < 20) return { ...B, trail: true }
      return null
    }, failed: () => skipped++ },
    findPoint: async (p, d) => {
      if (detourCount) { found++; return { x: Math.min(d.x, p.x + 30), y: 70, z: 0.5 } }
      return p.x === A.x ? B : A
    },
    walkTo: async point => { feet = point; return { ok: true } },
    detour: async () => { detourCount++; feet = { ...A, x: 1.5 }; return { ok: true, code: 'DETOUR_BUILT' } },
    sleep: async () => {}, stopWhenBlocked: true
  })
  travel.start({ destination: goal })
  for (let i = 0; i < 30 && travel.status().busy; i++) await new Promise(resolve => setImmediate(resolve))
  assert.equal(travel.status().phase, 'arrived')
  assert.equal(detourCount, 1)
  assert.equal(skipped, 1)
  assert.ok(found > 0)
})
