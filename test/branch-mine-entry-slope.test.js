'use strict'

// Open-sky mountain slope below a mine entrance (src/modes/mining/mine-route.js `enterMine`).
// Live 2026-12-06 15:37-15:58 JST: feet (15311..15312, 78..80, 11384) under open sky, 22 blocks below the mine
// entrance (15319, 101, 11382). `enterMine` called `climbUp` unconditionally (logging 「縦坑の外として地上へ出ます」)
// and refused `createBuildWalk` due to the 12-block vertical cap.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { enterMine } = require('../src/modes/mining/mine-route')
const { createDragonExpedition } = require('../src/modes/dragon-expedition')
const { createDragonContinuation } = require('../src/modes/dragon-continuation')
const { LOOK_AGAIN_MS } = require('../src/modes/dragon-retry')
const results = require('../src/modes/return/return-result')
const { createDigWorld } = require('./helpers/dig-world')

const FEET = { x: 15312.5, y: 79, z: 11384.5 }
const TO = { x: 15319.5, y: 101, z: 11382.5 }

function slopeScene ({ bedrockWall = false, carriedCobble = 64, travel = null, overhang = false } = {}) {
  const outside = (x, y, z) => {
    if (overhang && x >= 15313 && y === 106) return 'stone'
    if (bedrockWall) {
      if (x >= 15313 && x <= 15318 && y <= 102) return 'bedrock'
      if (x >= 15319) return y <= 99 ? 'stone' : y === 100 ? 'grass_block' : 'air'
      return y <= 77 ? 'stone' : y === 78 ? 'grass_block' : 'air'
    }
    const rise = x <= 15312 ? 0 : x >= 15319 ? 22 : Math.min(21, (x - 15312) * 3)
    const top = 78 + rise
    return y < top ? 'stone' : y === top ? 'grass_block' : 'air'
  }
  const items = [{ slot: 0, name: 'minecraft:stone_pickaxe', count: 1, durabilityKnown: true, durabilityRemaining: 120 }]
  if (carriedCobble > 0) items.push({ slot: 1, name: 'minecraft:cobblestone', count: carriedCobble })
  const w = createDigWorld({ x0: 0, z0: 0, feet: FEET, legend: {}, rows: {} }, { outside, items })
  const state = { profile: 'test', realm: { id: 'one' }, dimension: 'overworld', connectionId: 'a', startedAt: 'start',
    runtimeEntityId: '1', lifecycle: { deathId: 0 }, phase: 'spawned', health: 20 }
  const raw = w.ctx.runtime.raw
  w.ctx.runtime.raw = () => ({ ...raw(), ...state })
  const near = (a, b) => Math.abs(a.x - b.x) < 0.3 && Math.abs(a.y - b.y) < 0.12 && Math.abs(a.z - b.z) < 0.3
  const arrive = async target => {
    if (!near(w.ctx.getFeet(), target)) {
      const ok = await w.ctx.hands.walk(target)
      if (!ok) return results.blocked('MINE_WALK_REFUSED', { kind: 'position_changed' })
    }
    return { status: 'completed', serverConfirmed: near(w.ctx.getFeet(), target) }
  }
  w.ctx.saveMine = async () => true
  w.ctx.shared = {}
  w.ctx.minePorts = { walk: arrive, confirmPosition: arrive }
  w.climbs = 0
  w.ctx.climbUp = async () => { w.climbs++; return { rose: false, code: 'OPEN_SKY' } }
  if (travel) w.ctx.travelTo = travel
  w.branch = { plan: { id: 'slope-mine', shaft: { topY: 101, approach: TO, columns: [{ x: 15319, z: 11383 }, { x: 15319, z: 11384 }, { x: 15320, z: 11383 }, { x: 15320, z: 11384 }] } } }
  return w
}

test('on an open-sky mountain slope 22 blocks below the entrance, enterMine skips climbUp and climbs to the entrance', async () => {
  const w = slopeScene()
  const out = await enterMine(w.ctx, w.branch)
  assert.equal(w.climbs, 0, 'open sky does not call climbUp')
  assert.equal(out?.serverConfirmed, true, `${JSON.stringify(out)}\n${w.lines.join('\n')}`)
  const feet = w.ctx.getFeet()
  assert.ok(Math.abs(feet.x - TO.x) < 0.3 && Math.abs(feet.z - TO.z) < 0.3 && Math.abs(feet.y - TO.y) < 0.12, JSON.stringify(feet))
})

test('a valley below a distant entrance first tries a nearer uphill ledge and still needs an entrance receipt', async () => {
  let wide = 0
  const w = slopeScene({ travel: async () => { wide++ } })
  w.branch.plan.shaft.approach = { ...TO, x: TO.x + 40 }
  const out = await enterMine(w.ctx, w.branch)
  assert.equal(wide, 0)
  assert.ok(w.ctx.getFeet().x > FEET.x && w.ctx.getFeet().y > FEET.y)
  assert.equal(out.status, 'partial')
  assert.equal(out.code, 'MINE_ENTRY_APPROACHING')
  assert.notEqual(out.serverConfirmed, true)
})

// Live 2027-01-01 01:16-01:26 JST: climbed out to (-28,67,106), the leg went back under the overhang to (-33,68,104).
test('from the open sky the uphill leg does not go under an overhang: the wide trip is taken', async () => {
  let wide = 0
  const w = slopeScene({ overhang: true, travel: async () => { wide++ } })
  w.branch.plan.shaft.approach = { ...TO, x: TO.x + 40 }
  await enterMine(w.ctx, w.branch)
  assert.equal(wide >= 1, true, w.lines.join('\n'))
  assert.ok(w.ctx.getFeet().x < 15313, JSON.stringify(w.ctx.getFeet()))
})

test('a distant trip can hand a dry open slope to local climbing, never as an entrance receipt', async () => {
  const w = slopeScene()
  const getFeet = w.ctx.getFeet
  let far = true, checked = false
  w.ctx.getFeet = () => far ? { ...FEET, x: FEET.x - 70 } : getFeet()
  w.ctx.travelTo = async (input, { until }) => {
    assert.equal(until(), false)
    far = false
    assert.equal(until(), true)
    checked = true
    return { phase: 'cancelled', ended: 'found' }
  }
  const out = await enterMine(w.ctx, w.branch)
  assert.equal(checked, true)
  assert.equal(out.serverConfirmed, true)
  assert.equal(Math.round(getFeet().y), TO.y)
})

test('surface lighting can use the dry travel handoff before the next hop leaves the dark area', async () => {
  const w = slopeScene()
  let feet = { ...TO, x: TO.x + 45 }
  const lit = []
  w.ctx.getFeet = () => feet
  w.ctx.cancelled = () => lit.length > 0
  w.ctx.travelTo = async (input, { until }) => {
    feet = { ...TO, x: TO.x + 13 }
    assert.equal(until(), true)
    assert.deepEqual(lit, [], 'no placement from inside the travel callback')
    return { phase: 'cancelled', ended: 'found' }
  }
  w.ctx.lightOnWay = async () => { lit.push(feet) }
  w.ctx.hands.approach = async () => { feet = TO }
  const out = await enterMine(w.ctx, w.branch)
  assert.deepEqual(lit, [{ ...TO, x: TO.x + 13 }])
  assert.equal(out.status, 'interrupted', 'recheck the life after the placement')
  assert.notEqual(out.serverConfirmed, true)
})

test('when an open-sky cliff cannot be climbed directly, enterMine flanks around boundedly instead of looping forever', async () => {
  const flanks = []
  let w
  w = slopeScene({
    bedrockWall: true,
    carriedCobble: 0,
    travel: async input => {
      flanks.push(input.destination)
      return { phase: 'arrived' }
    }
  })
  for (let i = 0; i < 5; i++) {
    const out = await enterMine(w.ctx, w.branch)
    assert.equal(out.code, 'MINE_ENTRY_UNREACHABLE')
  }
  assert.equal(flanks.length, 3, 'flank attempts are bounded to 3 within the cooldown window')
  assert.equal(w.climbs, 0, 'open sky does not call climbUp')
})

test('a position_changed block after a nudged walk does not re-trigger immediately or schedule a 400ms spin', async () => {
  const raw = { phase: 'spawned', health: 20, dimension: 'overworld', position: { x: 15312.5, y: 79, z: 11384.5 }, inventory: { known: true, items: [] } }
  const record = { stage: 'early' }, timers = new Map()
  let at = 1000, runs = 0, id = 0, job
  const continuation = createDragonContinuation({
    active: () => true,
    tick: () => job.tick(),
    schedule: (fn, ms) => { const k = ++id; timers.set(k, { fn, at: at + ms }); return k },
    unschedule: k => timers.delete(k)
  })
  job = createDragonExpedition({
    state: { observe: async () => {}, record: () => record, save: async () => true },
    raw: () => raw,
    active: () => true,
    legacyNeeded: () => false,
    legacyBusy: () => false,
    legacyIdle: () => true,
    lifeKey: () => 'life-1',
    stopLegacy: () => {},
    retryState: () => ({ position: raw.position, inventoryRevision: 1, terrainRevision: 1, priority: 'day' }),
    now: () => at,
    onStepDone: continuation.onStepDone,
    run: async () => {
      runs++
      // Simulate a failed walk nudging the Bot 1 block on the slope before returning blocked.
      raw.position = { x: 15311.5, y: 78, z: 11384.5 }
      return { reason: '採掘場の入口へ安全な地上路が見つかりません。', result: results.blocked('MINE_ENTRY_UNREACHABLE', { kind: 'position_changed' }) }
    }
  })
  job.tick()
  await job.settled()
  assert.equal(runs, 1)
  assert.equal(timers.size, 0, 'blocked outcome must not schedule a fast continuation')
  at += 2000
  job.tick()
  await job.settled()
  assert.equal(runs, 1, 'post-run position is armed so a nudge during the failed step does not immediately re-run')
  at += LOOK_AGAIN_MS
  job.tick()
  await job.settled()
  assert.equal(runs, 2, 'rechecks after LOOK_AGAIN_MS')
})

test('far (>24m) on a mountain slope, partial travel progress returns partial instead of MINE_ENTRY_UNREACHABLE', async () => {
  const w = slopeScene()
  let currentFeet = { x: 15297.5, y: 82, z: 11307.5 }
  w.ctx.getFeet = () => ({ ...currentFeet })
  let seenDest = null
  w.ctx.travelTo = async input => {
    seenDest = input.destination
    // Simulate climbing 5m closer before travelTo ends early.
    currentFeet = { x: 15299.5, y: 85, z: 11312.5 }
    return { phase: 'stopped', reason: 'LONG_TRAVEL_BLOCKED', ended: 'finished' }
  }
  const out = await enterMine(w.ctx, w.branch)
  assert.equal(seenDest.y, 101, 'passes destination.y to travelTo')
  assert.equal(out.status, 'partial', JSON.stringify(out))
  assert.equal(out.code, 'MINE_ENTRY_APPROACHING')
})

test('far (>24m) on a mountain slope, spent travelTo falls back to a bounded build-walk leg instead of stalling', async () => {
  const outside = (x, y, z) => {
    const rise = z <= 11307 ? 0 : Math.min(20, Math.floor((z - 11307) * 0.5))
    const top = 81 + rise
    return y < top ? 'stone' : y === top ? 'grass_block' : 'air'
  }
  const items = [
    { slot: 0, name: 'minecraft:stone_pickaxe', count: 1, durabilityKnown: true, durabilityRemaining: 120 },
    { slot: 1, name: 'minecraft:cobblestone', count: 64 }
  ]
  const w = createDigWorld({ x0: 0, z0: 0, feet: { x: 15297.5, y: 82, z: 11307.5 }, legend: {}, rows: {} }, { outside, items })
  const state = { profile: 'test', realm: { id: 'one' }, dimension: 'overworld', connectionId: 'a', startedAt: 'start',
    runtimeEntityId: '1', lifecycle: { deathId: 0 }, phase: 'spawned', health: 20 }
  const raw = w.ctx.runtime.raw
  w.ctx.runtime.raw = () => ({ ...raw(), ...state })
  w.ctx.shared = {}
  w.ctx.saveMine = async () => true
  w.ctx.minePorts = { walk: async () => results.blocked('MINE_WALK_REFUSED', { kind: 'position_changed' }), confirmPosition: async () => ({ status: 'completed', serverConfirmed: true }) }
  w.ctx.travelTo = async () => ({ phase: 'stopped', reason: 'LONG_TRAVEL_NO_PROGRESS', ended: 'spent' })
  const branch = { plan: { id: 'far-slope', shaft: { topY: 101, approach: TO, columns: [{ x: 15319, z: 11383 }] } } }
  const out = await enterMine(w.ctx, branch)
  assert.equal(out.status, 'partial', `${JSON.stringify(out)}\n${w.lines.join('\n')}`)
  assert.equal(out.code, 'MINE_ENTRY_APPROACHING')
  assert.ok(w.ctx.getFeet().z > 11310, `expected build-walk leg to advance toward z=11382, got ${JSON.stringify(w.ctx.getFeet())}`)
})
