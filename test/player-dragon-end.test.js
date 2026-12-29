'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { runDragonEndStep } = require('../src/modes/dragon-end')
const { permittedTarget } = require('../src/combat/expedition-target')
const { observeSpikes, neighborhoods } = require('../src/modes/dragon-end-spikes')
const { interiorStairs } = require('../src/modes/dragon-end-stairs')
const { portalEntry } = require('../src/movement/end-portal-entry')
const block = name => ({ known: true, name: 'minecraft:' + name, extra: [] })

const mob = (type, dimension = 'end', id = type) => ({
  kind: type === 'ender_crystal' ? 'entity' : 'mob', alive: true, entityType: 'minecraft:' + type,
  dimension, runtimeId: id, uniqueId: id, positionKnown: true, position: { x: .5, y: 69, z: .5 }
})

function fixture () {
  let actors = [], opened = false, entries = 0, strikes = 0
  const raw = { dimension: 'end', connectionId: 'one', health: 20, position: { x: 3.5, y: 66.62, z: .5 } }
  const memory = { lastTransition: { sequence: 1 } }
  const ctx = { memory, runtime: { raw: () => raw, host: () => ({ getLife: () => ({ deathId: 0 }), entities: { snapshot: () => actors } }),
    enterEndPortal: () => { entries++ }, expeditionStrike: () => { strikes++; return { shotsRequested: 1 } } },
  getFeet: () => ({ ...raw.position, y: 65 }), hands: { walk: () => true },
  getBlock: (x,y,z) => y === 64 && Math.abs(z) === 0 && [0,3,-3].includes(x) ? block('bedrock') :
    y === 64 && Math.abs(x) === 2 && z === 0 && opened ? block('end_portal') : block(y < 64 ? 'end_stone' : 'air') }
  return { ctx, raw, memory, setActors: list => { actors = list }, opened: () => { opened = true }, entries: () => entries, strikes: () => strikes }
}

test('arena survey requests only announced missing sections of the active End without inferring any blocks', () => {
  const { observeArena } = require('../src/modes/dragon-end-survey')
  for (const issue of ['ok', 'overworld', 'abort', 'wrong_packet', 'large_offset', 'inflight']) {
    const f = fixture(), queued = [], host = f.ctx.runtime.host()
    f.ctx.runtime.host = () => host
    f.raw.phase = 'spawned'
    if (issue === 'overworld') f.raw.dimension = 'overworld'
    f.ctx.cancelled = () => issue === 'abort'
    host.client = { queue: (...args) => queued.push(args) }
    host.world = { dimension: () => 'end', buildSubchunkRequest: (at, options) => {
      assert.deepEqual(options, { horizontalRadius: 1, verticalRadius: 0 })
      if (issue === 'inflight') return null
      const origin = Object.fromEntries(Object.entries(at).map(([k, n]) => [k, Math.floor(n / 16)]))
      return { dimension: issue === 'wrong_packet' ? 0 : 2, origin, requests: [{ x: issue === 'large_offset' ? 2 : 0, y: 0, z: 1 }] }
    } }
    observeArena(f.ctx, f.ctx.getFeet())
    observeArena(f.ctx, f.ctx.getFeet())
    assert.equal(queued.length, issue === 'ok' ? 1 : 0, issue)
    if (queued.length) assert.equal(queued[0][0], 'subchunk_request')
    assert.equal(f.strikes(), 0)
  }
})

test('a single previously mined iron bar gives a firing position beyond the old tower, with the normal strike check still required', async () => {
  const { cageWindow } = require('../src/modes/dragon-end')
  const f = fixture(), target = { ...mob('ender_crystal'), position: { x: 12.5, y: 83, z: 39.5 } }
  f.setActors([target])
  f.raw.position = { x: 12.5, y: 65.62, z: 18.5 }
  const record = { climb: { x: 12, z: 35, baseY: null, id: target.uniqueId, life: 0, top: { x: 12, y: 83, z: 39 } } }
  let window = { known: false }, walked = null
  f.ctx.getBlock = (x, y, z) => {
    if (y === 82 && z === 39 && x === 12) return block('bedrock')
    if (y === 83 && z === 37 && x === 12) return window
    if (y >= 82 && y <= 85 && z === 37 && Math.abs(x - 12) <= 2) return block('iron_bars')
    return block(y < 65 ? 'end_stone' : 'air')
  }
  assert.equal(cageWindow(f.ctx.getBlock, target), null)
  window = block('air')
  f.ctx.hands.walk = at => { walked = at; return true }
  f.ctx.runtime.expeditionStrike = () => { throw Object.assign(new Error('protected'), { code: 'LOS_BLOCKED' }) }
  await runDragonEndStep(f.ctx, record)
  assert.deepEqual(record.openFace, { x: 12, z: 39, dx: 0, dz: -1 })
  assert.equal(record.climb, undefined)
  assert.ok(walked.z < f.ctx.getFeet().z && walked.x !== f.ctx.getFeet().x)
  assert.equal(record.victory, undefined)
})

test('a stranded survivor with a sword and no food or fishing tools can use a confirmed landing after all ten caps', async () => {
  const f = fixture(), record = { closed: true, spikes: {} }, calls = []
  f.raw.health = 7
  f.ctx.shared = {}
  f.ctx.runtime.inventory = () => ({ known: true, items: [{ name: 'minecraft:diamond_sword', count: 1 }] })
  f.ctx.operations = { food: { snapshot: () => ({ hunger: 15 }), preview: () => ({ ready: false, code: 'FOOD_NOT_IN_INVENTORY' }) } }
  f.ctx.runtime.expeditionStrike = async (actor, weapon, options) => {
    calls.push({ actor, weapon, options })
    return { hitsRequested: 1 }
  }
  f.setActors([mob('ender_dragon')])
  await runDragonEndStep(f.ctx, record)
  assert.equal(calls.length, 0)
  for (const [i, p] of neighborhoods.entries()) record.spikes[i] = { cap: { ...p, y: 82 }, cleared: 'nearby_received_empty_cap' }
  await runDragonEndStep(f.ctx, record)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].weapon, 'melee')
  assert.equal(calls[0].options.stranded, true)
  assert.equal(record.victory, undefined)
  f.ctx.operations.food.snapshot = () => ({ hunger: null })
  await runDragonEndStep(f.ctx, record)
  assert.equal(calls.length, 1)
  f.ctx.operations.food.snapshot = () => ({ hunger: 15 })
  f.ctx.runtime.inventory = () => ({ known: false, items: [] })
  await runDragonEndStep(f.ctx, record)
  assert.equal(calls.length, 1)
})

function healingIsland () {
  const f = fixture(), moves = []
  const feet = { x: 30.5, y: 62, z: 0.5 }
  f.raw.position = { ...feet, y: 63.62 }
  f.raw.health = 10
  f.ctx.getFeet = () => feet
  f.ctx.operations = { food: { snapshot: () => ({ hunger: 19 }), preview: () => ({ ready: false }) } }
  f.ctx.hands.walk = (p, opts) => { moves.push({ p, opts }); return true }
  const floor = (x, y, z) => block(y < 62 ? 'end_stone' : 'air')
  f.ctx.getBlock = floor
  const dragon = { ...mob('ender_dragon'), position: { x: 12, y: 83, z: 20 } }
  f.setActors([dragon])
  return { ...f, moves, feet, floor, dragon }
}

test('an exposed survivor walks across the flight line while healing, away from the breath and tower shaft', async () => {
  const f = healingIsland(), record = {}
  f.ctx.getBlock = (x, y, z) => (x === 30 && y === 64 && z === 0 || x === 31 && y === 63 && z === 0)
    ? block('obsidian') : f.floor(x, y, z)
  const cloud = { ...mob('area_effect_cloud'), position: { x: 30.5, y: 62, z: 8 } }
  f.setActors([f.dragon, cloud])
  const step = await runDragonEndStep(f.ctx, record)
  assert.equal(step.phase, 'working')
  assert.equal(f.moves.length, 1)
  assert.ok(f.moves[0].p.z < -2)
  assert.ok(Math.hypot(f.moves[0].p.x - 0.5, f.moves[0].p.z - 0.5) > 20)
  assert.equal(f.moves[0].opts?.sprint, false)
  assert.equal(f.strikes(), 0)
  assert.equal(record.healing, true)
})

test('a reachable End stone roof remains usable while an isolated or unreceived roof cannot pin the survivor', async () => {
  const { findShelter } = require('../src/modes/dragon-end-terrain')
  const f = healingIsland()
  for (const material of ['end_stone', 'obsidian', 'unknown', 'gap']) {
    f.ctx.getBlock = (x, y, z) => {
      if (material === 'gap' && x === 31) return { known: false }
      if (x === 33 && y === 64 && z === 0) return material === 'unknown' ? { known: false } : block(material === 'gap' ? 'end_stone' : material)
      if (x === 34 && y === 63 && z === 0) return block('end_stone')
      return f.floor(x, y, z)
    }
    const safe = findShelter(f.ctx.getBlock, f.feet, () => false)
    assert.deepEqual(safe, material === 'end_stone' ? { x: 33.5, y: 62, z: 0.5 } : null, material)
  }
})

test('healing never starts a loop over unknown ground, during a tower climb or on unknown hunger', async () => {
  for (const reason of ['ground', 'climb', 'hunger', 'cancelled', 'no dragon', 'roof']) {
    const f = healingIsland(), record = {}
    if (reason === 'ground') f.ctx.getBlock = () => ({ known: false })
    if (reason === 'climb') record.climb = { life: 0 }
    if (reason === 'hunger') f.ctx.operations.food.snapshot = () => ({ hunger: null })
    if (reason === 'cancelled') f.ctx.cancelled = () => true
    if (reason === 'no dragon') f.setActors([])
    if (reason === 'roof') f.ctx.getBlock = (x, y, z) => (x === 30 && y === 64 && z === 0 || x === 31 && y === 63 && z === 0)
      ? block('end_stone') : f.floor(x, y, z)
    await runDragonEndStep(f.ctx, record)
    assert.equal(f.moves.length, 0, reason)
    assert.equal(f.strikes(), 0, reason)
  }
})

test('a healthy fighter flanks a perched dragon and never counts a blocked approach as a hit', async () => {
  const f = fixture(), record = {}, floor = f.ctx.getBlock, moved = []
  f.raw.position = { x: 0.5, y: 66.62, z: -23.5 }
  f.ctx.getFeet = () => ({ x: 0.5, y: 65, z: -23.5 })
  f.ctx.operations = { food: { snapshot: () => ({ hunger: 20 }) } }
  f.ctx.getBlock = (x,y,z) => neighborhoods.some(p => p.x === x && p.z === z) && [70, 79, 80].includes(y)
    ? block(y === 80 ? 'bedrock' : 'obsidian') : floor(x, y, z)
  record.spikes = {}
  for (const [i, p] of neighborhoods.entries()) record.spikes[i] = { cap: { ...p, y: 80 }, cleared: 'nearby_received_empty_cap' }
  f.setActors([mob('ender_dragon')])
  f.ctx.runtime.expeditionStrike = () => { throw Object.assign(Error('distant'), { code: 'OUT_OF_REACH' }) }
  f.ctx.hands.walk = (point, opts) => { moved.push({ point, opts }); return true }
  await runDragonEndStep(f.ctx, record)
  assert.equal(moved.length, 1)
  assert.ok(moved[0].point.z > -23.5)
  assert.ok(Math.abs(moved[0].point.x - 0.5) >= 3, 'avoid the line toward the dragon head')
  assert.equal(moved[0].opts.sprint, true)
  assert.equal(record.engagedDragon, undefined)
  f.ctx.runtime.expeditionStrike = () => { throw Object.assign(Error('no arrows'), { code: 'NO_AMMO' }) }
  f.setActors([{ ...mob('ender_dragon'), position: { x: 15, y: 80, z: 12 } }])
  await runDragonEndStep(f.ctx, record)
  assert.equal(moved.length, 2)
  assert.equal(record.engagedDragon, undefined)
})

test('a narrow escape can sidestep between two clouds before increasing the distance to both', async () => {
  const f = fixture(), steps = []
  f.ctx.getFeet = () => ({ x: 26.5, y: 63, z: 0.5 })
  f.ctx.getBlock = (x, y, z) => x === 26 && z >= 0 && z <= 8 ? block(y < 63 ? 'end_stone' : 'air') : { known: false }
  f.ctx.hands.walk = (point, opts) => { steps.push({ point, opts }); return true }
  f.setActors([25.5, 28.5].map((x, j) => ({ ...mob('area_effect_cloud', 'end', String(j)), position: { x, y: 63, z: 1.25 } })))
  await runDragonEndStep(f.ctx, {})
  assert.equal(steps.length, 1)
  assert.equal(steps[0].point.x, 26.5)
  assert.ok(steps[0].point.z > 7)
  assert.equal(steps[0].opts.throughDamage, true)
  f.ctx.getBlock = () => ({ known: false })
  await runDragonEndStep(f.ctx, {})
  assert.equal(steps.length, 1, 'unknown ground is never an escape route')
})

test('a mined spike remains identifiable only with a received bedrock cap and its surrounding tower and cage', () => {
  const { findCap } = require('../src/modes/dragon-end-spikes')
  const p = { x: 12, y: 82, z: -39 }
  for (const issue of ['none', 'exploded', 'roof', 'missing cap', 'missing support', 'missing shaft', 'fire', 'actor']) {
    const f = fixture(), record = {}
    f.raw.position = { x: p.x + 8, y: 65, z: p.z }
    f.ctx.getBlock = (x, y, z) => {
      const dx = x - p.x, dz = z - p.z, r = Math.max(Math.abs(dx), Math.abs(dz))
      if (r > 2) return block('air')
      if (issue === 'roof' && r === 0 && y === p.y + 3) return { known: false }
      if (issue === 'exploded' && y > p.y) return block('air')
      if (issue === 'missing support' && y === p.y - 1 && dx === 2 && dz === 0) return block('air')
      if (issue === 'missing shaft' && y === 70 && dx === -2 && dz === 0) return { known: false }
      if (r === 0 && y === p.y) return block(issue === 'missing cap' ? 'air' : 'bedrock')
      if (r === 0 && y === p.y + 1 && issue === 'fire') return block('fire')
      if (y === p.y + 3 || r === 2 && y >= p.y && y < p.y + 3 && !(dz === 2 && dx === 0 && y > p.y)) return block('iron_bars')
      return block(r === 2 && y < p.y ? 'obsidian' : 'air')
    }
    const cap = findCap(f.ctx.getBlock, p)
    if (['roof','missing cap','missing support','missing shaft'].includes(issue)) {
      assert.equal(cap, null, issue)
      continue
    }
    assert.ok(cap, issue)
    const actors = issue === 'actor' ? [{ ...mob('ender_crystal'), position: { x: p.x + 0.5, y: p.y + 1, z: p.z + 0.5 } }] : []
    assert.equal(observeSpikes(f.ctx, record, actors, 0).cleared, 0)
    assert.equal(observeSpikes(f.ctx, record, actors, 2000).cleared, ['none', 'exploded'].includes(issue) ? 1 : 0, issue)
  }
})

test('a buried stair bends under the bedrock cap, opens both bars and retraces every tread before a shot', async () => {
  const f = fixture(), top = { x: 12, y: 83, z: -39 }
  const target = { ...mob('ender_crystal'), position: center(top) }
  const below = { x: 11, y: 79, z: -39 }, under = { x: 12, y: 80, z: -39 }
  const column = { id: target.uniqueId, life: 0, top, dx: 0, dz: 1, baseY: null, interior: true, entry: below, path: [below, under] }
  const record = { climb: column }
  const holes = new Set(), dug = [], walks = []
  let at = center(under)
  function center (p) { return { x: p.x + 0.5, y: p.y, z: p.z + 0.5 } }
  const key = p => [p.x, p.y, p.z].join(',')
  for (const p of [below, under]) for (let h = 0; h <= 1; h++) holes.add(key({ ...p, y: p.y + h }))
  const get = (x, y, z) => {
    if (holes.has(key({ x, y, z }))) return block('air')
    const d = Math.max(Math.abs(x - top.x), Math.abs(z - top.z))
    if (y === 82 && d === 0) return block('bedrock')
    if (y === 83 && d === 0) return block('fire')
    if (y >= 82 && y <= 85 && d === 2) return block('iron_bars')
    return block(d <= 2 && y <= 81 ? 'obsidian' : 'air')
  }
  f.setActors([target])
  Object.assign(f.ctx, { getBlock: get, getFeet: () => at,
    hands: { pick: async () => true, walk: async q => {
      const x = Math.floor(q.x), z = Math.floor(q.z)
      assert.equal(get(x, q.y - 1, z).name, 'minecraft:obsidian')
      assert.equal(get(x, q.y, z).name, 'minecraft:air')
      assert.equal(get(x, q.y + 1, z).name, 'minecraft:air')
      if (q.y > at.y) assert.equal(get(Math.floor(at.x), at.y + 2, Math.floor(at.z)).name, 'minecraft:air')
      walks.push(q); at = q; return true
    } },
    operations: { inventory: { equip: async () => {} }, mining: { preview: () => ({ ready: true }),
      start: async ([q]) => {
        assert.ok(['minecraft:iron_bars', 'minecraft:obsidian'].includes(get(q.x, q.y, q.z).name))
        assert.notEqual(key(q), key({ ...under, y: under.y - 1 }))
        dug.push(q); holes.add(key(q))
      } } } })
  f.ctx.runtime.inventory = () => ({ known: true, items: [{ slot: 1, name: 'minecraft:diamond_pickaxe', count: 1, durabilityKnown: true, durabilityRemaining: 34 }] })
  for (let i = 0; i < 24 && record.climb; i++) await runDragonEndStep(f.ctx, record)
  assert.equal(dug.filter(p => p.expectedName === 'minecraft:iron_bars').length, 2)
  assert.equal(record.climb, undefined)
  assert.deepEqual(at, center(below))
  assert.ok(walks.length >= 5)
  assert.equal(f.strikes(), 0)
  assert.equal(get(top.x, top.y - 1, top.z).name, 'minecraft:bedrock')
})

test('an ongoing End cut shows its target without another equip, dig, shot or invented completion', async () => {
  const f = fixture()
  const record = {}
  f.setActors([mob('ender_dragon'), mob('ender_crystal')])
  const job = { phase: 'mining', activeTarget: { x: 11, y: 69, z: -8, expectedName: 'minecraft:obsidian', accessPreparation: 'end_expedition' } }
  f.ctx.operations = { inventory: { equip: () => assert.fail('already equipped') },
    mining: { snapshot: () => job, start: () => assert.fail('already mining') } }
  const result = await runDragonEndStep(f.ctx, record)
  assert.equal(result.phase, 'working')
  assert.match(result.reason, /黒曜石.*Y69/)
  assert.equal(f.strikes(), 0)
  assert.equal(record.victory, undefined)
  job.phase = 'completed'
  await runDragonEndStep(f.ctx, record)
  assert.equal(f.strikes(), 1)
})

test('the approach to an elevated spike allows the trajectory to clear its lip and stays away from the centre', () => {
  const { firingSite } = require('../src/modes/dragon-end')
  const { solveBowAim, trajectoryPoints } = require('../src/combat/bow-ballistics')
  const crystal = { x: 33.5, y: 104, z: 24.5 }
  for (let i = 0; i < 6; i++) {
    const p = firingSite({ x: 1.6, y: 64, z: 14 }, crystal, i)
    assert.ok(Math.hypot(p.x, p.z) > 12 && Math.hypot(p.x, p.z) < 53)
    const horizontal = Math.hypot(crystal.x - p.x, crystal.z - p.z)
    const aim = solveBowAim({ eye: { ...p, y: 65.62 }, point: { ...crystal, y: 104.9 }, elevatedTarget: true })
    assert.ok(aim && Math.hypot(horizontal, 104.9 - 65.62) < 84)
    for (const q of trajectoryPoints({ ...aim, horizontal })) {
      if (Math.hypot(q.x - crystal.x, q.z - crystal.z) < 5.5) assert.ok(q.y > 103)
    }
  }
})

test('newly received open exit commits fight before a separate return attempt and requires a newer live dimension receipt', async () => {
  const f = fixture(), record = {}
  f.setActors([mob('ender_dragon')]); await runDragonEndStep(f.ctx, record)
  assert.equal(f.strikes(), 0, 'unreceived spike caps never unlock the fight')
  f.opened(); f.setActors([])
  await runDragonEndStep(f.ctx,record)
  assert.ok(record.victory); assert.equal(f.entries(), 0)
  await runDragonEndStep(f.ctx,record)
  assert.ok(record.returnAttempt); assert.equal(f.entries(), 0)
  await runDragonEndStep(f.ctx,record)
  assert.equal(f.entries(), 1)
  f.raw.dimension = 'overworld'
  assert.notEqual((await runDragonEndStep(f.ctx,record)).phase, 'complete')
  f.memory.lastTransition = { from:'end', to:'overworld', connectionId:'one', deathId:0, respawn:true, sequence:2 }
  assert.notEqual((await runDragonEndStep(f.ctx,record)).phase, 'complete')
  f.memory.lastTransition.respawn = false
  assert.equal((await runDragonEndStep(f.ctx,record)).phase, 'complete')
})

test('breath escape uses the damage-tolerant walk only to leave the observed cloud on supported ground', async () => {
  const f = fixture(), walks = []
  f.raw.position = { x: 26.5, y: 65.62, z: 0.5 }
  f.ctx.getFeet = () => ({ x: f.raw.position.x, y: 64, z: f.raw.position.z })
  f.ctx.operations = { food: { snapshot: () => ({ hunger: 18 }) } }
  f.ctx.hands.walk = (target, opts) => { walks.push({ target, opts }); return true }
  f.setActors([{ ...mob('area_effect_cloud'), position: { x: 25.5, y: 64, z: 0.5 } }])
  await runDragonEndStep(f.ctx, {})
  assert.equal(walks.length, 1)
  assert.ok(walks[0].target.x > 27 && walks[0].target.y === 64)
  assert.deepEqual(walks[0].opts, { throughDamage: true, sprint: true })
  f.setActors([])
  f.raw.position.x = 58.5
  await runDragonEndStep(f.ctx, {})
  assert.equal(walks.at(-1).opts?.throughDamage, undefined)
})

test('an actual engagement and a newly open fountain precede the living return, never a low health bar alone', async () => {
  const f = fixture(), record = {}, terrain = f.ctx.getBlock
  f.ctx.getBlock = (x, y, z) => neighborhoods.some(p => p.x === x && p.z === z) && [70, 79, 80].includes(y)
    ? block(y === 80 ? 'bedrock' : 'obsidian') : terrain(x, y, z)
  for (const [n, p] of neighborhoods.entries()) {
    f.raw.position = { x: p.x + 2, y: 65, z: p.z }
    observeSpikes(f.ctx, record, [], n * 2000)
    observeSpikes(f.ctx, record, [], n * 2000 + 1800)
  }
  assert.equal(observeSpikes(f.ctx, record, [], 22000).cleared, 10)
  f.raw.position = { x: 3.5, y: 66.62, z: .5 }
  const dragon = mob('ender_dragon')
  f.setActors([dragon])
  f.ctx.runtime.dragonHealth = () => ({ progress: 0, observedAt: 88 })
  await runDragonEndStep(f.ctx, record)
  assert.equal(f.strikes(), 1)
  assert.equal(record.engagedDragon, dragon.uniqueId)
  assert.equal(record.victory, undefined)
  dragon.alive = false
  dragon.lastEvent = { event: 'death_animation' }
  await runDragonEndStep(f.ctx, record)
  assert.equal(record.deathSeen, true)
  assert.equal(record.victory, undefined)
  f.opened()
  await runDragonEndStep(f.ctx, record)
  assert.equal(record.victory.participated, true)
  assert.equal(record.victory.finalBlow, 'unknown')
  await runDragonEndStep(f.ctx, record)
  await runDragonEndStep(f.ctx, record)
  assert.equal(f.entries(), 1)
  f.raw.dimension = 'overworld'
  f.memory.lastTransition = { from: 'end', to: 'overworld', connectionId: 'one', deathId: 0, respawn: false, sequence: 2 }
  assert.equal((await runDragonEndStep(f.ctx, record)).phase, 'complete')
  assert.equal(record.returned, true)
})

test('already open world never claims a boss kill', async () => {
  const f = fixture(), record = {}; f.opened()
  await runDragonEndStep(f.ctx,record)
  assert.equal(record.preexisting,true); assert.equal(record.victory, undefined)
})

test('expedition grants bow only to a living observed crystal in the End; neutral pearl hunt is melee-only', () => {
  const a = mob('ender_crystal')
  assert.ok(permittedTarget(a, 'end', 'bow')); assert.equal(permittedTarget(a, 'end', 'melee'), false)
  assert.equal(permittedTarget({ ...a, kind:'player' },'end','bow'), false)
  assert.equal(permittedTarget(mob('enderman','overworld'), 'overworld', 'bow'), false)
  assert.equal(permittedTarget(mob('enderman','overworld'), 'overworld', 'melee'), true)
})

test('ten actual spike caps and nearby air required; distant missing entities and unknown terrain prove nothing', () => {
  const f = fixture(), record = {}, get = f.ctx.getBlock
  const p = neighborhoods[0], key = (x,z) => x === p.x && z === p.z
  f.ctx.getBlock = (x,y,z) => key(x,z) && [70,79,80].includes(y) ? block(y === 80 ? 'bedrock' : 'obsidian') : get(x,y,z)
  const seen = () => record.spikes[0]
  observeSpikes(f.ctx,record,[],0); assert.ok(seen().cap); assert.equal(seen().cleared,undefined)
  f.raw.position = { x:p.x+2,y:70,z:p.z }
  observeSpikes(f.ctx,record,[],0)
  assert.equal(observeSpikes(f.ctx,record,[],1500).cleared,0)
  assert.equal(observeSpikes(f.ctx,record,[],1800).cleared,1)
  const a = { ...mob('ender_crystal'), position: { x:p.x+.5,y:81,z:p.z+.5 } }
  assert.equal(observeSpikes(f.ctx,record,[a],2000).cleared,0)
})

test('a sealed, empty cage counts only at close range after observing the entire interior and the obsidian below', () => {
  for (const issue of ['none', 'partial', 'unknown', 'air_below', 'fire', 'actor', 'distant']) {
    const f = fixture(), record = {}, p = { x: -33, y: 79, z: -24 }
    f.raw.position = { x: p.x + (issue === 'distant' ? 20 : 8), y: 65, z: p.z }
    f.ctx.getBlock = (x, y, z) => {
      const outer = Math.max(Math.abs(x - p.x), Math.abs(z - p.z))
      if (issue === 'unknown' && x === p.x && z === p.z + 1 && y === 81) return { known: false }
      if (issue === 'air_below' && !outer && y === 78) return block('air')
      if (issue === 'fire' && !outer && y === 80) return block('fire')
      if (issue === 'partial' && x === p.x + 2 && z === p.z && y === 81) return block('air')
      if (outer <= 2 && y >= 79 && y <= 82 && (y === 82 || outer === 2)) return block('iron_bars')
      return block(outer < 2 && y < 79 ? 'obsidian' : 'air')
    }
    const actors = issue === 'actor' ? [{ ...mob('ender_crystal'), position: { ...p, y: 80 } }] : []
    assert.equal(observeSpikes(f.ctx, record, actors, 1).cleared, 0)
    const seen = observeSpikes(f.ctx, record, actors, 2000)
    assert.equal(seen.cleared, issue === 'none' ? 1 : 0, issue)
    if (issue === 'none') {
      assert.equal(record.spikes[6].cleared, 'nearby_received_empty_cage')
      assert.equal(record.spikes[6].actor, undefined)
      const crystal = { ...mob('ender_crystal'), position: { ...p, y: 80 } }
      assert.equal(observeSpikes(f.ctx, record, [crystal], 3000).cleared, 0)
    }
  }
})

test('daylight route advances on a supported interior floor only', async () => {
  const f = fixture(), at = {x:2,y:65,z:0}, top={x:0,y:78,z:0}
  const column = { top, dx:1,dz:0, path:[{...at}], entry:{...at} }, record={climb:column}
  let mined = null
  f.ctx.getFeet=()=>({x:at.x+.5,y:at.y,z:at.z+.5})
  f.ctx.getBlock=()=>block('obsidian')
  const dig = async (ctx,pos,name) => { mined={pos,name}; return true }
  await interiorStairs(f.ctx,record,column,dig,async()=>false)
  assert.deepEqual(mined,{pos:{x:1,y:66,z:0},name:'minecraft:obsidian'})
  mined = null
  f.ctx.getBlock=(x,y,z)=>y===64?{known:false}:block('obsidian')
  assert.equal((await interiorStairs(f.ctx,record,column,dig,async()=>false)).phase,'waiting')
  assert.equal(mined,null)
})

test('ordinary physics enters both observed portal rims, and refuses removed portal or a gap', () => {
  for (const dim of ['end','overworld']) {
    let open=true
    const world={getBlock(x,y,z){
      const name=y<63?'stone':y===63?(x===1&&dim==='overworld'?'lava':'stone'):y===64&&x<=0?(dim==='end'?'bedrock':'end_portal_frame'):y===64&&x===1&&open?'end_portal':'air'
      const properties=name==='bedrock'?{infiniburn_bit:0}:name==='end_portal_frame'?{end_portal_eye_bit:1, 'minecraft:cardinal_direction':'south'}:name==='lava'?{liquid_depth:0}:{}
      return {...block(name),properties,position:{x,y,z},boundingBox:['air','end_portal'].includes(name)?'empty':'block'}
    }}
    const state={phase:'spawned',health:20,gameMode:'survival',dimension:dim,position:{x:.5,y:66.62,z:.5},positionSource:'server_post_move',rotation:{yaw:0,pitch:0}}
    const start=()=>portalEntry(world,state,{x:1,y:64,z:0},'1.26.60')
    let step=start().stepper, frame
    do { frame=step.next() } while(!frame.settled)
    assert.equal(frame.phase,'awaiting_server_confirmation')
    step=start().stepper; open=false
    assert.throws(()=>step.next())
    open=true; state.position.x=-2.5
    assert.throws(start)
  }
})

test('End mining preview accepts only the exact received expedition material and an adequate pickaxe', () => {
  const { createMining } = require('../src/actions/mining')
  const state = { phase: 'spawned', dimension: 'end', gameMode:'survival', health:20, position: {x:.5,y:66.62,z:.5}, inventory:{known:true,items:[]}, selectedSlot:0,heldItem:{name:'minecraft:diamond_pickaxe'} }
  const p={x:1,y:65,z:0}; let material='obsidian'
  const world={getBlock:(x,y,z)=>({...block(x===p.x&&y===p.y&&z===p.z?material:y===64?'end_stone':'air'), runtimeId:2})}
  const mining=createMining({getState:()=>state,world,getInput:()=>({})})
  const can=()=>mining.preview([{...p,accessPreparation:'end_expedition',expectedName:'minecraft:'+material}]).ready
  for(material of ['obsidian','iron_bars','end_stone']) assert.ok(can(),material)
  material='obsidian'; state.heldItem.name='minecraft:iron_pickaxe'
  assert.equal(can(),false)
  state.heldItem.name='minecraft:diamond_pickaxe'; state.dimension='overworld'
  assert.equal(can(),false)
  material='chest'; assert.throws(can)
})

test('steep trajectory for an elevated crystal is available without changing ordinary bow range', () => {
  const {solveBowAim}=require('../src/combat/bow-ballistics')
  const normal={eye:{x:0,y:60,z:0},point:{x:44,y:109,z:0}}
  assert.equal(solveBowAim(normal), null)
  assert.ok(solveBowAim({...normal,elevatedTarget:true}).pitch < -45)
})

// The End kit under keepInventory carries an iron pickaxe and no Slow Falling (dragon-supply-kit.js endLight): the first
// cage asked for a drink it had not and waited for good.
test("with no Slow Falling and no diamond pickaxe a cage is climbed to outside on the Bot's own pillar", async () => {
  const { openCage, cageWay } = require('../src/modes/dragon-end')
  const f = fixture()
  const calls = []
  let items = [{ slot: 0, name: 'minecraft:iron_pickaxe', count: 1 }]
  f.ctx.runtime.inventory = () => ({ known: true, items })
  f.ctx.supplies = { remainingEffect: () => 0, countPotion: () => 0, drink: async () => { calls.push('drink') } }
  assert.equal(cageWay(f.ctx), 'outside')
  items = [{ slot: 0, name: 'minecraft:diamond_pickaxe', count: 1, durabilityKnown: true, durabilityRemaining: 900 }]
  assert.equal(cageWay(f.ctx), 'interior')
  items = [{ slot: 0, name: 'minecraft:iron_pickaxe', count: 1 }]
  const top = { x: 40, y: 80, z: 0 }
  const record = {}
  f.ctx.getFeet = () => ({ x: 44.5, y: 65, z: 0.5 })
  f.ctx.getBlock = (x, y, z) => x === 42 && z === 0 && (y === 80 || y === 81) ? block('iron_bars') : block(y < 65 ? 'end_stone' : 'air')
  f.ctx.hands.pillar = async () => { calls.push('pillar'); return { ok: true } }
  const crystalAt = { uniqueId: 'c1', position: { x: 40.5, y: 80, z: 0.5 } }
  await openCage(f.ctx, record, crystalAt)
  assert.equal(record.climb.interior, false)
  assert.deepEqual([record.climb.x, record.climb.z], [44, 0])
  const out = await openCage(f.ctx, record, crystalAt)
  assert.deepEqual(calls, ['pillar'], JSON.stringify(out))
})

test('an enclosed End arrival climbs out of the island one received step at a time, preserving every tread', async () => {
  const f = fixture(), edits = new Set(), cuts = [], walked = []
  let feet = { x: 81.5, y: 50, z: 0.5 }
  const key = (x, y, z) => [x, y, z].join(',')
  const get = (x, y, z) => block(y > 56 || z === 0 && x >= 81 && y >= 50 && y <= 51 || edits.has(key(x, y, z)) ? 'air' : 'end_stone')
  const record = {}
  Object.assign(f.ctx, { getBlock: get, getFeet: () => feet, cancelled: () => false,
    hands: { pick: async () => true, walk: async p => {
      // The last request can walk several open steps onto the surface.
      // Check all the intervening treads and jump clearances in this corridor.
      assert.ok(p.x < feet.x && p.z === 0.5)
      for (let x = Math.floor(feet.x) - 1; x >= Math.floor(p.x); x--) {
        const y = Math.min(57, feet.y + 1)
        if (y > feet.y) assert.equal(get(x + 1, feet.y + 2, 0).name, 'minecraft:air')
        assert.equal(get(x, y - 1, 0).name, 'minecraft:end_stone')
        assert.equal(get(x, y, 0).name, 'minecraft:air')
        assert.equal(get(x, y + 1, 0).name, 'minecraft:air')
        if (y > feet.y) walked.push({ x, y, z: 0 })
        feet = { x: x + 0.5, y, z: 0.5 }
      }
      assert.deepEqual(feet, p)
      return true
    } },
    operations: { mining: { preview: () => ({ ready: true }), start: async ([p]) => {
      assert.equal(p.accessPreparation, 'end_expedition')
      assert.equal(p.expectedName, 'minecraft:end_stone')
      assert.ok(p.y > feet.y, 'do not tunnel straight through the island beneath the towers')
      cuts.push(p)
      edits.add(key(p.x, p.y, p.z))
    } } } })
  for (let i = 0; i < 45 && feet.y < 57; i++) await runDragonEndStep(f.ctx, record)
  assert.equal(feet.y, 57)
  assert.equal(walked.length, 7)
  assert.ok(cuts.length >= 14)
  assert.ok(walked.every(p => get(Math.floor(p.x), p.y - 1, Math.floor(p.z)).name === 'minecraft:end_stone'))
  assert.equal(record.victory, undefined)
})
