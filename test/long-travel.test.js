'use strict'
// Long-distance travel, stage 1 (2026-11-14): repeated chunk-travel legs toward
// a far destination, turning aside when a leg cannot be walked, pausing after
// damage, saving progress and stopping with a reason when blocked.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createLongTravel } = require('../src/travel/long-travel')

function fixture ({ blocked = () => false, damagedOnce = false, stopWhenBlocked = false } = {}) {
  const state = { phase: 'spawned', health: 20, position: { x: 0.5, y: 65.62, z: 0.5 } }
  const legs = [], saves = []
  let busy = false, last = null, damaged = !damagedOnce
  const chunkTravel = {
    async start ({ area }) {
      legs.push(area)
      if (!damaged) { damaged = true; last = { phase: 'failed', busy: false, error: { code: 'CHUNK_TRAVEL_DAMAGED' } }; return last }
      if (blocked(area)) { last = { phase: 'failed', busy: false, error: { code: 'CHUNK_TRAVEL_NO_ROUTE', message: 'no route' } }; return last }
      busy = true
      // Walk to the middle of the requested chunk (the received position).
      state.position = { x: area.x1 * 16 + 8, y: 65.62, z: area.z1 * 16 + 8 }
      busy = false; last = { phase: 'arrived', serverConfirmed: true, busy: false }
      return last
    },
    status: () => last ?? { phase: 'idle', busy },
    cancel: async () => {}
  }
  const logs = []
  const travel = createLongTravel({ getState: () => state, chunkTravel, save: async doc => saves.push(doc), log: m => logs.push(m), sleep: () => new Promise(r => setImmediate(r)), damagePauseMs: 0, pollMs: 1, stopWhenBlocked })
  return { state, legs, saves, logs, travel }
}
async function finish (f, ms = 5000) {
  const until = Date.now() + ms
  while (f.travel.status().busy && Date.now() < until) await new Promise(r => setTimeout(r, 2))
  return f.travel.status()
}

test('a same-column relay uses the existing detour without counting a travel leg', async () => {
  const state = { phase: 'spawned', health: 20, position: { x: 0.5, y: 65.62, z: 0.5 } }
  let walks = 0, detours = 0
  const travel = createLongTravel({
    getState: () => state,
    findPoint: async () => ({ x: 0.5, y: 65, z: 0.5 }),
    walkTo: async () => { walks++; state.position.y += 1; return { ok: true } },
    chunkTravel: { start: async () => {}, status: () => ({ busy: false, phase: 'failed', error: { code: 'CHUNK_TRAVEL_NO_ROUTE' } }) },
    detour: async () => { detours++; state.position.x = 52.5; return { ok: true } },
    sleep: () => new Promise(resolve => setImmediate(resolve)), stopWhenBlocked: true
  })
  travel.start({ destination: { x: 60, z: 0 } })
  const result = await finish({ travel })
  assert.equal(result.phase, 'arrived', JSON.stringify(result))
  assert.equal(result.legs, 1)
  assert.equal(walks, 1)
  assert.equal(detours, 1)
})

test('walks leg by leg toward a far destination and arrives', async () => {
  const f = fixture()
  f.travel.start({ destination: { x: 300, z: -300 } })
  const s = await finish(f)
  assert.equal(s.phase, 'arrived', JSON.stringify(s))
  assert.ok(s.legs >= 8 && s.legs <= 20, `legs ${s.legs}`)
  assert.ok(f.saves.length >= s.legs, 'progress is saved after every leg')
  assert.ok(f.logs.some(m => /目的地に着きました/.test(m)))
})

test('a blocked direction is passed by turning aside', async () => {
  // Everything straight east (z chunk 0) is blocked; legs must leave that row.
  const f = fixture({ blocked: area => area.z1 === 0 && area.x1 > 0 })
  f.travel.start({ destination: { x: 200, z: 0 } })
  const s = await finish(f)
  assert.equal(s.phase, 'arrived', JSON.stringify(s))
  assert.ok(f.legs.some(a => a.z1 !== 0))
})

test('stopWhenBlocked may be asked each time: a trip in player play ends with the reason, the same trip by hand keeps trying (user 2026-11-18)', async () => {
  let playing = true
  const f = fixture({ blocked: () => true, stopWhenBlocked: () => playing })
  f.travel.start({ destination: { x: 500, z: 500 } })
  const s = await finish(f)
  assert.equal(s.phase, 'stopped'); assert.equal(s.reason, 'LONG_TRAVEL_BLOCKED')
  assert.ok(!f.logs.some(m => /もう一度試します/.test(m)), 'no second round of the same directions')
  playing = false
  const g = fixture({ blocked: () => true, stopWhenBlocked: () => playing })
  g.travel.start({ destination: { x: 500, z: 500 } })
  const until = Date.now() + 5000
  while (Date.now() < until && !g.logs.some(m => /もう一度試します/.test(m))) await new Promise(r => setTimeout(r, 5))
  assert.ok(g.logs.some(m => /もう一度試します/.test(m)))
  await g.travel.cancel?.()
})

test('with stopWhenBlocked, no walkable direction stops with the reason', async () => {
  const f = fixture({ blocked: () => true, stopWhenBlocked: true })
  f.travel.start({ destination: { x: 500, z: 500 } })
  const s = await finish(f)
  assert.equal(s.phase, 'stopped'); assert.equal(s.reason, 'LONG_TRAVEL_BLOCKED')
  assert.ok(f.logs.some(m => /停止/.test(m) && /CHUNK_TRAVEL_NO_ROUTE/.test(m)))
})

test('damage ends a leg and the trip continues after a pause', async () => {
  const f = fixture({ damagedOnce: true })
  f.travel.start({ destination: { x: 100, z: 0 } })
  const s = await finish(f)
  assert.equal(s.phase, 'arrived', JSON.stringify(s))
  assert.ok(f.logs.some(m => /被弾/.test(m)))
})

test('a saved trip continues its leg count', async () => {
  const f = fixture()
  f.travel.start({ destination: { x: 100, z: 0 }, resume: { legs: 7, startedAt: '2026-11-14T00:00:00Z' } })
  const s = await finish(f)
  assert.ok(s.legs > 7)
})

// Decision 2026-11-14 (C): deaths during one trip continue after the normal
// respawn up to five; the sixth stops with the reason.
test('a trip continues through five deaths and stops at the sixth', async () => {
  const state = { phase: 'spawned', health: 20, position: { x: 0.5, y: 65.62, z: 0.5 }, lifecycle: { deathId: 0 } }
  let legs = 0
  const chunkTravel = { async start () { legs++; state.lifecycle.deathId++; return {} }, status: () => ({ phase: 'failed', busy: false, error: { code: 'CHUNK_TRAVEL_DAMAGED' } }), cancel: async () => {} }
  const logs = []
  const travel = createLongTravel({ getState: () => state, chunkTravel, log: m => logs.push(m), sleep: () => new Promise(r => setImmediate(r)), damagePauseMs: 0, pollMs: 1 })
  travel.start({ destination: { x: 500, z: 0 } })
  const until = Date.now() + 5000
  while (travel.status().busy && Date.now() < until) await new Promise(r => setTimeout(r, 2))
  const s = travel.status()
  assert.equal(s.reason, 'LONG_TRAVEL_DEATH_LIMIT', JSON.stringify(s))
  assert.ok(logs.some(m => /死亡しました（5回目）/.test(m)))
})

// Sprinting stays empty-handed only; shooters (witches included) are avoided on
// every long trip and a witch is never chosen as a target while travelling
// (coordinator 2026-11-14, after a witch killed the bot at 15:23).
test('sprinting applies only while empty-handed and travelling retains the witch combat rule', () => {
  const source = require('./helpers/runtime-source').runtimeSource()
  assert.match(source, /const sprint = working\(\)\.emptyHandedPrep === true && Number\.isFinite\(hunger\) && hunger > 6/)
  // Shooter relay selection is exercised through real movement planning in
  // review-long-travel-planning.test.js, including an armed traveller.
  // The witch rule is travel-shooters.js tripKeepsCombatOffWitch since 2026-11-18 (an armed player in play fights it; test/travel-shooters.test.js).
  assert.match(source, /tripKeepsCombatOffWitch\(\{ travelBusy: [^,]*longTravel\?\.status\?\.\(\)\.busy === true, target, armedInPlay: playerArmed\(state\) \}\)\) return \{ allowed: false, reason: 'TRAVEL_AVOID_WITCH' \}/)
})

test('raw chicken is food below hunger 18 when nothing else edible is held', () => {
  const { isSupportedFood } = require('../src/actions/food')
  const st = { phase: 'spawned', health: 20, threatPolicy: 'balanced_mining' }
  assert.equal(isSupportedFood('minecraft:chicken', st), false)
  assert.equal(isSupportedFood('minecraft:chicken', { ...st, rawChickenAllowed: true }), true)
})

test('chunk fallbacks are capped per pass', async () => {
  const { createLongTravel } = require('../src/travel/long-travel')
  const state = { phase: 'spawned', health: 20, position: { x: 0, y: 65.62, z: 0 } }
  let starts = 0
  const lt = createLongTravel({ getState: () => state, chunkTravel: { start: async () => { starts++ }, status: () => ({ busy: false, phase: 'failed', error: { code: 'CHUNK_TRAVEL_NO_ROUTE' } }) }, findPoint: async () => null, walkTo: async () => ({ ok: false }), log: () => {}, save: async () => {}, pollMs: 2, maxFailuresInRow: 1, stopWhenBlocked: true })
  lt.start({ destination: { x: 500, z: 0 } })
  const until = Date.now() + 3000
  while (Date.now() < until && lt.status().busy) await new Promise(r => setTimeout(r, 5))
  assert.equal(starts, 3, 'three chunk tries, then the pass ends')
})

// Coordinator 2026-11-14: by default the trip never stops by itself; a blocked
// pass backs off and tries again.
test('by default a blocked trip backs off and keeps trying', async () => {
  const f = fixture({ blocked: () => true })
  f.travel.start({ destination: { x: 500, z: 500 } })
  const until = Date.now() + 1500
  while (Date.now() < until && !f.logs.some(m => /もう一度試します/.test(m))) await new Promise(r => setTimeout(r, 5))
  assert.ok(f.logs.some(m => /もう一度試します/.test(m)))
  assert.equal(f.travel.status().busy, true)
  await f.travel.cancel()
})

// Live 2026-12-09 09:55-09:57 JST: the trip home ended 14 m off on a mountain 51 m above the house's approach, and the
// home walk asked it again 191 times. A destination with a height is reached near that height only.
test('a destination with a height is not reached high above it; the trip goes on down', async () => {
  const state = { phase: 'spawned', health: 20, position: { x: 0.5, y: 131 + 1.62, z: 0.5 } }
  let detours = 0
  const travel = createLongTravel({
    getState: () => state,
    findPoint: async () => null,
    chunkTravel: { start: async () => {}, status: () => ({ busy: false, phase: 'failed', error: { code: 'CHUNK_TRAVEL_NO_ROUTE' } }) },
    detour: async () => { detours++; state.position = { x: 5.5, y: 80 + 1.62, z: 0.5 }; return { ok: true } },
    sleep: () => new Promise(resolve => setImmediate(resolve)), stopWhenBlocked: true
  })
  travel.start({ destination: { x: 14, y: 80, z: 0 } })
  const result = await finish({ travel })
  assert.equal(result.phase, 'arrived', JSON.stringify(result))
  assert.equal(detours, 1, 'the way down was taken before the arrival')
  const flat = createLongTravel({ getState: () => ({ phase: 'spawned', health: 20, position: { x: 0.5, y: 132.62, z: 0.5 } }), chunkTravel: { start: async () => {}, status: () => ({ busy: false }) }, sleep: () => new Promise(resolve => setImmediate(resolve)) })
  flat.start({ destination: { x: 14, z: 0 } })
  assert.equal((await finish({ travel: flat })).phase, 'arrived', 'without a height the column is enough, as before')
})
