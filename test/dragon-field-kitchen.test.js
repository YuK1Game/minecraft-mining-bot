'use strict'

// Cooking where the Bot stands when the house is far (src/modes/field-kitchen.js).
// Live 2026-12-09 20:55-21:02 JST: six fish caught by the pond beside the gate were carried toward the house's
// furnace, 185 m away; the walk ended in a pond for an hour.
// Real: field-kitchen.js and the open-stand rule. Stand-in: the supplies' station (answers a furnace cell on the
// second look, as when the furnace is first made and then set down), the furnace window (smelt answers a count), a
// flat floor.
const test = require('node:test')
const assert = require('node:assert/strict')
const { away, open, cookHere, FAR_M, MISSES, REST_MS, WAIT_MS } = require('../src/modes/field-kitchen')

const HOUSE = { x: 15334, y: 79, z: 11505 }
function scene ({ feet = { x: 15407.5, y: 60, z: 11584.5 }, stationAfter = 1, smelt = () => 6 } = {}) {
  const clock = { t: 1e9 }, lines = [], calls = { station: 0, smelt: [] }, furnaces = new Set()
  const state = { feet: { ...feet } }
  const getBlock = (x, y, z) => furnaces.has(`${x},${y},${z}`) ? { known: true, name: 'minecraft:furnace', boundingBox: 'block' }
    : y < 60 ? { known: true, name: 'minecraft:stone', boundingBox: 'block' } : { known: true, name: 'minecraft:air', boundingBox: 'empty' }
  const ctx = {
    shared: { playerHouse: { origin: HOUSE } }, now: () => clock.t, log: line => lines.push(line), cancelled: () => false,
    getFeet: () => state.feet, getBlock,
    hands: { walk: async to => { state.feet = { x: to.x, y: to.y, z: to.z }; return true } },
    supplies: { station: async name => {
      assert.equal(name, 'furnace')
      if (++calls.station <= stationAfter) return null
      const at = { x: Math.floor(state.feet.x) + 1, y: Math.floor(state.feet.y), z: Math.floor(state.feet.z) }
      furnaces.add(`${at.x},${at.y},${at.z}`)
      return at
    } }
  }
  const house = { smelt: async (at, input, amount, fuel, fuelCount, output) => { calls.smelt.push({ at, input, amount, fuel, output }); return smelt(calls.smelt.length) }, why: () => '燃料がありません' }
  const cook = () => cookHere(ctx, { raw: { name: 'minecraft:cod', count: 6 }, amount: 6, fuel: { name: 'minecraft:coal', count: 1 }, house })
  return { ctx, clock, lines, calls, furnaces, state, cook }
}

test('only farther than FAR_M from the house', () => {
  assert.equal(away({ x: HOUSE.x + 8 + FAR_M + 1, y: 70, z: HOUSE.z + 8 }, HOUSE), true)
  assert.equal(away({ x: HOUSE.x + 8 + FAR_M - 1, y: 70, z: HOUSE.z + 8 }, HOUSE), false)
  assert.equal(away(null, HOUSE), false)
  assert.equal(away({ x: 0, y: 0, z: 0 }, null), false)
})

test('the batch is cooked in a furnace set down where the Bot stands, and the next batch uses the same furnace', async () => {
  const s = scene()
  assert.deepEqual(await s.cook(), { cooked: 0, moving: true, reason: null }, 'the furnace is being made')
  const out = await s.cook()
  assert.equal(out.cooked, 6)
  assert.deepEqual(s.calls.smelt[0].input, 'minecraft:cod')
  assert.equal(s.calls.smelt[0].output, 'minecraft:cooked_cod')
  assert.ok(s.ctx.shared.fieldKitchen?.at, 'the furnace is remembered')
  assert.equal(s.lines.filter(line => /ここのかまど .* で焼きます/.test(line)).length, 1, s.lines.join('\n'))
  // Twenty metres along the bank the same furnace is walked to; no second one is asked for.
  const asked = s.calls.station
  s.state.feet = { x: s.state.feet.x + 20, y: 60, z: s.state.feet.z }
  assert.equal((await s.cook()).cooked, 6)
  assert.equal(s.calls.station, asked, 'the supplies were not asked for another furnace')
  assert.deepEqual(s.calls.smelt[1].at, s.ctx.shared.fieldKitchen.at)
  // Received as gone: a new one is set down and remembered.
  s.furnaces.clear()
  assert.equal((await s.cook()).cooked, 6)
  assert.equal(s.calls.station, asked + 1)
})

test('the furnace of the batch that uses up the raw food comes back into the bag; with raw food left it stays', async () => {
  // Live 2026-12-10 10:49-10:55 JST: three furnaces in six minutes, eight cobblestone each, none taken back.
  const s = scene()
  const taken = []
  s.ctx.operations = { playerWorkstations: { recoverAt: async at => { taken.push(at); s.furnaces.delete(`${at.x},${at.y},${at.z}`); return { phase: 'completed' } } } }
  const more = () => cookHere(s.ctx, { raw: { name: 'minecraft:cod', count: 12 }, amount: 6, fuel: { name: 'minecraft:coal', count: 1 }, house: { smelt: async () => 6, why: () => '' } })
  await more()
  assert.equal((await more()).cooked, 6)
  assert.equal(taken.length, 0, 'six more to cook: the furnace stays')
  assert.ok(s.ctx.shared.fieldKitchen?.at)
  const at = s.ctx.shared.fieldKitchen.at
  assert.equal((await s.cook()).cooked, 6)
  assert.deepEqual(taken, [at])
  assert.equal(s.ctx.shared.fieldKitchen, undefined)
  assert.match(s.lines.at(-1), /焼き終えたため、かまど .* を持ち物に戻しました/)
  // Not taken (not empty, no pickaxe, not the Bot's own): it stays remembered for the next batch.
  const kept = scene()
  kept.ctx.operations = { playerWorkstations: { recoverAt: async () => ({ phase: 'deferred', code: 'STATION_FURNACE_NOT_EMPTY' }) } }
  await kept.cook()
  assert.equal((await kept.cook()).cooked, 6)
  assert.ok(kept.ctx.shared.fieldKitchen?.at)
})

test('three cooks that gain nothing, or three minutes with no furnace: the way home again for ten minutes', async () => {
  const cold = scene({ stationAfter: 0, smelt: () => 0 })
  for (let i = 0; i < MISSES - 1; i++) { assert.equal((await cold.cook()).reason, '燃料がありません'); assert.equal(open(cold.ctx.shared, cold.clock.t), true) }
  await cold.cook()
  assert.equal(open(cold.ctx.shared, cold.clock.t), false)
  assert.ok(cold.lines.some(line => /10 分は本拠点のかまどへ運びます/.test(line)), cold.lines.join('\n'))
  assert.equal(open(cold.ctx.shared, cold.clock.t + REST_MS + 1), true)
  // No furnace comes: other steps' hour between two looks is not charged, the step's own three minutes are.
  const none = scene({ stationAfter: Infinity })
  await none.cook()
  none.clock.t += 60 * 60000
  assert.equal((await none.cook()).moving, true)
  for (let ms = 0; ms <= WAIT_MS; ms += 30000) { none.clock.t += 30000; await none.cook() }
  assert.equal(open(none.ctx.shared, none.clock.t), false)
  assert.equal(none.calls.smelt.length, 0)
})
