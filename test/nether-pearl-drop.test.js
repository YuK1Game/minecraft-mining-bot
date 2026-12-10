'use strict'
// A pearl on the ground that no walk leads to (src/modes/nether/pearl-drop.js). Live 2026-12-10 11:25:29 JST the
// second enderman died and the bag stayed at one pearl; the log could not tell whether a pearl lay out of reach.
const test = require('node:test')
const assert = require('node:assert/strict')
const { step, SPENT_MS, NEAR_MS, LEAVE_MS } = require('../src/modes/nether/pearl-drop')

const pending = reason => ({ done: false, reason })
function scene ({ moves = true } = {}) {
  let feet = { x: 0.5, y: 60, z: 0.5 }
  const said = [], asked = []
  const ctx = { shared: {}, log: line => said.push(line), getFeet: () => feet, hands: { walk: async () => true } }
  // The route walk: four metres nearer a call, or nowhere.
  const build = () => async (place, { done }) => {
    asked.push(place)
    if (!moves) return { ok: false, code: 'NO_ROUTE' }
    const d = Math.hypot(place.x - feet.x, place.y - feet.y, place.z - feet.z)
    const t = Math.min(1, 4 / d)
    feet = { x: feet.x + (place.x - feet.x) * t, y: feet.y + (place.y - feet.y) * t, z: feet.z + (place.z - feet.z) * t }
    return { ok: done({ x: Math.floor(feet.x), y: Math.floor(feet.y), z: Math.floor(feet.z) }) }
  }
  const hunt = {}
  const cell = () => ({ x: Math.floor(feet.x), y: Math.floor(feet.y + 0.05), z: Math.floor(feet.z) })
  const run = (drops, now) => step(ctx, cell(), drops, hunt, { pending, now, build })
  return { ctx, hunt, said, asked, run, feet: () => feet }
}
const pearl = (x, y, z, id = '50') => ({ runtimeId: id, kind: 'item', name: 'minecraft:ender_pearl', position: { x, y, z } })

test('a pearl seen is said once with its place and gone to by the building route until the Bot stands beside it', async () => {
  const s = scene()
  const drop = pearl(10.5, 56, 0.5)
  assert.equal(await s.run([], 1000), null)
  let out = await s.run([drop], 1000)
  assert.match(out.reason, /落ちたエンダーパールへ、掘る・積む道で近づきます/)
  assert.equal(s.hunt.dropsSeen, 1)
  assert.match(s.said[0], /エンダーパールが落ちています（10, 56, 0・足から 11m）/)
  for (let i = 1; i < 6; i++) out = await s.run([drop], 1000 + i * 1000)
  assert.equal(s.said.filter(line => /落ちています/.test(line)).length, 1)
  assert.ok(Math.hypot(s.feet().x - 10.5, s.feet().y - 56, s.feet().z - 0.5) <= 1.6)
  assert.match(out.reason, /落ちたエンダーパールを拾います/)
  // Taken into the bag: the item is gone, and the hunt goes on.
  assert.equal(await s.run([], 9000), null)
})

test('one that stays out of the bag, or that no route nears, is left: the hunt is not held', async () => {
  // Beside it and never received.
  const s = scene()
  const drop = pearl(1.5, 60, 0.5)
  let out = null, now = 1000
  for (; now <= 1000 + NEAR_MS + 4000 && (out = await s.run([drop], now)); now += 1000) assert.match(out.reason, /拾います/)
  assert.equal(out, null)
  assert.match(s.said.at(-1), /そばに立っても持ち物に入らないため、10 分は取りに行きません/)
  assert.equal(await s.run([drop], now + 60000), null)
  assert.ok(await s.run([drop], now + LEAVE_MS + 1000))
  // No route: the approach's own rests end it, or the time spent does.
  const t = scene({ moves: false })
  const farOne = pearl(20.5, 50, 0.5, '51')
  let last = 'x', at = 1000
  for (; at < 1000 + 20 * 60000 && last !== null; at += 3000) last = await t.run([farOne], at)
  assert.equal(last, null)
  assert.ok(at - 1000 <= SPENT_MS + 4 * 60000)
  assert.match(t.said.at(-1), /10 分は取りに行きません/)
})
