'use strict'

// A pearl lying close by is picked up before the walk away for health (src/modes/nether/pearl-grab.js).
const test = require('node:test')
const assert = require('node:assert/strict')
const { grab, SPENT_MS, LEAVE_MS } = require('../src/modes/nether/pearl-grab')

function scene ({ items = [], walkOk = true } = {}) {
  const walks = [], logs = []
  const ctx = {
    shared: {}, log: line => logs.push(line), where: () => ({ x: 0.5, y: 61.62, z: 0.5 }),
    runtime: { host: () => ({ entities: { nearby: () => items } }) },
    hands: { walk: async p => { walks.push(p); return walkOk } }
  }
  return { ctx, walks, logs }
}
const pearl = (x, z) => ({ runtimeId: 'p1', kind: 'item', name: 'minecraft:ender_pearl', dimension: 'nether', alive: true, positionKnown: true, position: { x, y: 60, z } })
const feet = { x: 0.5, y: 60, z: 0.5 }

test('a pearl beside the Bot is walked to before the heal, once said', async () => {
  const s = scene({ items: [pearl(3.5, 2.5)] })
  const r = await grab(s.ctx, feet, { health: 11, now: 10000 })
  assert.match(r.reason, /エンダーパールを拾います/)
  assert.deepEqual(s.walks[0], { x: 3.5, y: 60, z: 2.5 })
  await grab(s.ctx, feet, { health: 11, now: 11000 })
  assert.equal(s.logs.length, 1)
  assert.match(s.logs[0], /3, 60, 2/)
})

test('not with low health, a blow just taken, a foe at hand, or after its time', async () => {
  const s = scene({ items: [pearl(3.5, 2.5)] })
  assert.equal(await grab(s.ctx, feet, { health: 6, now: 10000 }), null)
  assert.equal(await grab(s.ctx, feet, { health: 11, hitAt: 9000, now: 10000 }), null)
  const piglin = { entityType: 'minecraft:piglin', position: { x: 2, y: 60, z: 0 } }
  assert.equal(await grab(s.ctx, feet, { health: 11, hostiles: [piglin], now: 10000 }), null)
  const pigman = { entityType: 'minecraft:zombie_pigman', position: { x: 2, y: 60, z: 0 } }
  assert.ok(await grab(s.ctx, feet, { health: 11, hostiles: [pigman], now: 10000 }))
  assert.equal(await grab(s.ctx, feet, { health: 11, now: 10000 + SPENT_MS + 1 }), null)
  assert.equal(await grab(s.ctx, feet, { health: 11, now: 10000 + SPENT_MS + 1000 }), null, 'left a while')
  assert.ok(await grab(s.ctx, feet, { health: 11, now: 10000 + SPENT_MS + LEAVE_MS + 2 }))
})

test('none near, or a walk refused, and the heal goes on', async () => {
  assert.equal(await grab(scene().ctx, feet, { health: 11, now: 1 }), null)
  const s = scene({ items: [pearl(3.5, 2.5)], walkOk: false })
  assert.equal(await grab(s.ctx, feet, { health: 11, now: 1 }), null)
  assert.equal(await grab(s.ctx, feet, { health: 11, now: 2 }), null)
})
