'use strict'
// To the level the endermen stand on (src/modes/nether/hunt-level.js). Live 2026-12-10 10:01-10:05 JST the Bot stood
// in its hole on a ledge at (1929, 73, 1812), the endermen walked 9 and 21 blocks below, four looks brought none up.
const test = require('node:test')
const assert = require('node:assert/strict')
const { step, GAP, WAIT_MS, SEEN_MS, MOVES, REST_MS } = require('../src/modes/nether/hunt-level')

const pending = reason => ({ done: false, reason })
const enderman = (x, y, z) => ({ runtimeId: '7', entityType: 'minecraft:enderman', alive: true, dimension: 'nether', kind: 'mob', position: { x, y, z } })

// `hops`: what the route walk does on each call (a cell to move to, or false for a hop that goes nowhere).
function scene ({ feet = { x: 1929.5, y: 73, z: 1812.5 }, actors = [], hops = [] } = {}) {
  let at = { ...feet }
  const said = [], asked = []
  const ctx = {
    shared: {}, log: line => said.push(line), getFeet: () => at, hands: { walk: async () => true },
    runtime: { host: () => ({ entities: { snapshot: () => actors } }) }
  }
  const build = () => async (place, { done }) => {
    asked.push(place)
    const next = hops.shift()
    if (!next) return { ok: false, code: 'NO_BUILD_ROUTE' }
    at = { x: next.x + 0.5, y: next.y, z: next.z + 0.5 }
    return { ok: true }
  }
  const n = { pearlPost: { ready: true, cells: [{ x: 1929, y: 73, z: 1812 }] } }, hunt = {}
  const cellNow = () => ({ x: Math.floor(at.x), y: Math.floor(at.y), z: Math.floor(at.z) })
  const run = now => step(ctx, n, cellNow(), hunt, { pending, now, build })
  return { ctx, n, hunt, run, said, asked, actors, cellNow }
}

test('endermen seen only nine blocks below for a minute: the Bot goes to the cell one stood on, and the hole is chosen again there', async () => {
  const s = scene({ actors: [enderman(1935.5, 64, 1815.5)], hops: [{ x: 1932, y: 68, z: 1813 }, { x: 1934, y: 64, z: 1815 }] })
  assert.equal(await s.run(1000), null)
  assert.equal(await s.run(1000 + WAIT_MS - 1), null)
  assert.ok(s.n.pearlPost, 'the hole serves while the wait runs')
  const go = await s.run(1000 + WAIT_MS)
  assert.match(go.reason, /エンダーマンのいる高さ（1935, 64, 1815）へ下ります/)
  assert.equal(s.n.pearlPost, undefined)
  assert.match(s.said.at(-1), /9 段下の高さにしかいません/)
  // A hop at a time; there when within reach of the place.
  assert.match((await s.run(1000 + WAIT_MS + 3000)).reason, /下ります/)
  assert.deepEqual(s.cellNow(), { x: 1932, y: 68, z: 1813 })
  await s.run(1000 + WAIT_MS + 6000)
  const there = await s.run(1000 + WAIT_MS + 9000)
  assert.match(there.reason, /待つ場所を選びます/)
  assert.match(s.said.at(-1), /エンダーマンのいる高さに着きました（足 1934, 64, 1815）/)
  assert.equal(s.hunt.level.to, undefined)
  assert.equal(s.hunt.level.moves, 1)
  // On their level now: the hunt goes on here.
  assert.equal(await s.run(1000 + WAIT_MS + 12000), null)
  assert.equal(await s.run(1000 + 10 * WAIT_MS), null)
})

test('an enderman on the Bot\'s own level, or a swing made, and the place serves', async () => {
  const s = scene({ actors: [enderman(1940.5, 73 - GAP + 1, 1812.5), enderman(1935.5, 52, 1815.5)] })
  assert.equal(await s.run(1000), null)
  assert.equal(await s.run(1000 + 5 * WAIT_MS), null)
  assert.equal(s.hunt.level.to, undefined)
  // Only the low one left, and a swing made in the meantime: the wait begins again.
  s.actors.shift()
  s.hunt.swings = 1
  assert.equal(await s.run(1000 + 6 * WAIT_MS), null)
  assert.equal(await s.run(1000 + 6 * WAIT_MS + WAIT_MS - 1), null)
  assert.match((await s.run(1000 + 7 * WAIT_MS)).reason, /へ下ります/)
})

test('one seen long ago is no place to go to, and none seen at all keeps the Bot where it is', async () => {
  const s = scene({ actors: [enderman(1935.5, 64, 1815.5)] })
  assert.equal(await s.run(1000), null)
  s.actors.length = 0
  assert.equal(await s.run(1000 + SEEN_MS + 1), null)
  assert.equal(s.hunt.level.to, undefined)
  const none = scene()
  assert.equal(await none.run(1000), null)
  assert.equal(await none.run(1000 + 10 * WAIT_MS), null)
})

test('a way the route walk gives up rests the rule five minutes and the hunt goes on from where the Bot is', async () => {
  const s = scene({ actors: [enderman(1935.5, 64, 1815.5)] })
  await s.run(1000)
  let now = 1000 + WAIT_MS
  assert.match((await s.run(now)).reason, /へ下ります/)
  // Hops that go nowhere: three, a rest of a minute, three times, then left (place-approach.js).
  let out = pending('')
  for (let i = 0; i < 200 && out; i++) { now += 20000; out = await s.run(now) }
  assert.equal(out, null)
  assert.match(s.said.at(-1), /へ行く道がないため、5 分は今いる所（足 1929, 73, 1812）で誘います/)
  assert.equal(await s.run(now + REST_MS - 1000), null)
  assert.equal(s.hunt.level.to, undefined)
  assert.ok(s.hunt.level.restUntil > now)
})

test('three moves a stay', async () => {
  const s = scene({ actors: [enderman(1935.5, 64, 1815.5)] })
  await s.run(1000)
  s.hunt.level.moves = MOVES
  assert.equal(await s.run(1000 + 2 * WAIT_MS), null)
  assert.equal(s.hunt.level.to, undefined)
})
