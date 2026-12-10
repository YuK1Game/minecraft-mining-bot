'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const flush = require('../src/modes/nether/pigman-flush')

const MIN = 60000
const home = { x: 1916, y: 63, z: 1828 }

function setup ({ actors = [], feet = home, health = 20 } = {}) {
  const logs = []
  const state = { feet, actors }
  const ctx = {
    getFeet: () => state.feet,
    log: line => logs.push(line),
    runtime: { raw: () => ({ health }), host: () => ({ entities: { snapshot: () => state.actors } }) }
  }
  const n = { gate: { x: 1934, y: 74, z: 1455 } }
  const hunt = { arrived: { cell: home, at: 0, entered: 0 } }
  return { ctx, n, hunt, logs, state }
}
const mob = (type, p) => ({ entityType: `minecraft:${type}`, alive: true, dimension: 'nether', position: p })
const pigmen = k => Array.from({ length: k }, (_, i) => mob('zombie_pigman', { x: home.x + i, y: 63, z: home.z + 3 }))
const pending = reason => ({ status: 'pending', reason })
const site = { x: 1944, z: 1816 }

test('pigman flush waits for the place to be held by pigmen with no enderman in sight', async () => {
  let s = setup({ actors: pigmen(8) })
  assert.equal(await flush.step(s.ctx, s.n, home, s.hunt, site, { pending, now: 5 * MIN }), null, 'too soon after the arrival')
  s = setup({ actors: [...pigmen(8), mob('enderman', { x: home.x + 30, y: 80, z: home.z })] })
  assert.equal(await flush.step(s.ctx, s.n, home, s.hunt, site, { pending, now: 11 * MIN }), null, 'an enderman in sight')
  s = setup({ actors: pigmen(3) })
  assert.equal(await flush.step(s.ctx, s.n, home, s.hunt, site, { pending, now: 11 * MIN }), null, 'few pigmen')
  s = setup({ actors: pigmen(8) })
  s.hunt.contactAt = 10 * MIN
  assert.equal(await flush.step(s.ctx, s.n, home, s.hunt, site, { pending, now: 11 * MIN }), null, 'a blow a minute ago')
})

test('pigman flush walks away, waits, and counts the pigmen on its return', async () => {
  const s = setup({ actors: pigmen(8) })
  // No tunnel on record: the walk away has no way and the Bot turns back at once.
  let r = await flush.step(s.ctx, s.n, home, s.hunt, site, { pending, now: 11 * MIN, walk: async () => true })
  assert.equal(r.status, 'pending')
  assert.equal(s.hunt.flush.phase, 'back')
  assert.match(s.logs[0], /ブタゾンビなどが 8 体/)
  // Away by the tunnel (here set by hand): the wait, then the way back.
  s.hunt.flush = { entered: 0, phase: 'out', at: 12 * MIN, since: 12 * MIN, before: 8 }
  const away = { x: home.x, y: 114, z: home.z - 60 }
  s.state.feet = away
  r = await flush.step(s.ctx, s.n, away, s.hunt, site, { pending, now: 13 * MIN })
  assert.equal(s.hunt.flush.phase, 'wait')
  r = await flush.step(s.ctx, s.n, away, s.hunt, site, { pending, now: 13 * MIN + 30000 })
  assert.match(r.reason, /消えるのを待ちます/)
  r = await flush.step(s.ctx, s.n, away, s.hunt, site, { pending, now: 14 * MIN + 1000 })
  assert.equal(s.hunt.flush.phase, 'back')
  // Back at the place: two pigmen and an enderman now.
  s.state.feet = home
  s.state.actors = [...pigmen(2), mob('enderman', { x: home.x + 20, y: 63, z: home.z })]
  r = await flush.step(s.ctx, s.n, home, s.hunt, site, { pending, now: 15 * MIN })
  assert.equal(r, null)
  assert.deepEqual(s.hunt.flushes.map(f => [f.before, f.after, f.endermen]), [[8, 2, 1]])
  assert.match(s.logs.at(-1), /8 体 → いま 2 体、見えるエンダーマン 1 体/)
  assert.equal(s.hunt.flush.phase, 'idle')
  // The next one waits EVERY_MS from this return.
  s.state.actors = pigmen(8)
  assert.equal(await flush.step(s.ctx, s.n, home, s.hunt, site, { pending, now: 20 * MIN }), null)
})

test('pigman flush stops itself after tries that leave the pigmen', async () => {
  const s = setup({ actors: pigmen(8) })
  s.hunt.flushes = [{ before: 8, after: 7 }, { before: 9, after: 8 }]
  s.hunt.flush = { entered: 0, phase: 'back', at: 0, since: 30 * MIN, before: 8 }
  assert.equal(await flush.step(s.ctx, s.n, home, s.hunt, site, { pending, now: 31 * MIN }), null)
  assert.equal(s.hunt.flushOff, true)
  assert.match(s.logs.at(-1), /この狩りではやめます/)
  assert.equal(await flush.step(s.ctx, s.n, home, s.hunt, site, { pending, now: 50 * MIN }), null)
  assert.equal(s.hunt.flush.phase, 'idle')
})

test('pigman flush of an earlier stay is dropped', async () => {
  const s = setup({ actors: pigmen(1) })
  s.hunt.flush = { entered: -5, phase: 'wait', since: 0, before: 8 }
  assert.equal(await flush.step(s.ctx, s.n, home, s.hunt, site, { pending, now: 3 * MIN }), null)
  assert.equal(s.hunt.flush, null)
})
