'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { createNavigator } = require('../src/movement/navigation')
const { observedScope } = require('../src/movement/server-position-verifier')
const { createDragonStronghold } = require('../src/modes/dragon-stronghold')
const { launch, enterWater, swimStep } = require('../src/modes/stronghold/open-water')

const goal = { x: 605, z: 300 }
const id = (x, y, z) => [x, y, z].join(',')

test('a stalled seed route uses a reachable supported beach without assuming loose sand is safe', async () => {
  for (const issue of ['dry', 'missing', 'protected', 'drop']) {
    const f = scene()
    const s = f.ctx.memory.stronghold
    delete s.triangulated
    delete s.destination
    s.seedGuess = goal
    const get = f.ctx.getBlock
    f.ctx.getBlock = (x,y,z) => x <= 0 && y === 62
      ? { ...f.block('sand'), protected: issue === 'protected' }
      : x <= 0 && y === 61 ? issue === 'missing' ? { known: false } : f.block(issue === 'drop' ? 'air' : 'stone') : get(x,y,z)
    const entered = await enterWater(f.ctx, goal, f.scope)
    assert.equal(entered, issue === 'dry', issue + ' ' + f.logs.join(' '))
    assert.equal(f.moves.length, issue === 'dry' ? 1 : 0)
  }
})
function scene () {
  let feet = { x: 0.5, y: 63, z: 0.5 }, ticks = 0
  const edits = new Map(), moves = [], logs = []
  const block = name => ({ known: true, name: 'minecraft:' + name, boundingBox: /^(?:air|water)$/.test(name) ? 'empty' : 'block',
    properties: name === 'water' ? { liquid_depth: 0 } : {}, extra: [] })
  const getBlock = (x, y, z) => edits.get(id(x, y, z)) ?? block(y > 62 ? 'air' : y < 25 ? 'stone' : x <= 0 ? 'packed_ice' : 'water')
  const raw = { profile: 'p', realm: { id: 'r' }, connectionId: 'c', startedAt: 's', phase: 'spawned', version: '1.26.70',
    dimension: 'overworld', health: 20, breath: { current: 300, maximum: 300 }, runtimeEntityId: '12', lifecycle: { deathId: 1 } }
  const memory = { stage: 'stronghold', stronghold: { departed: true, kitReady: true, triangulated: true, destination: goal } }
  const ctx = {
    now: () => ticks, sleep: async ms => { ticks += ms }, log: line => logs.push(line),
    getBlock, getFeet: () => ({ ...feet }), where: () => ({ ...feet, y: feet.y + 1.62 }), cancelled: () => false,
    shared: { dragonSurfaceTrip: true }, memory,
    cells: () => new Map([['home', { x: 0, y: 63, z: 0 }]]),
    runtime: {
      raw: () => raw, mineState: () => raw, hostiles: () => [], motion: () => ({ phase: 'idle' }),
      inventory: () => ({ known: true, items: [{ name: 'minecraft:ender_eye', count: 13 }] }),
      mineConfirmPosition: async (p, options) => ({ serverConfirmed: true, kind: 'server_position_volume', scope: observedScope(raw),
        feet: p, requestId: 'volume', radius: options.radius, receivedAt: Date.now() })
    },
    hands: { bridge: async () => false, walk: async () => false, fill: () => 0 },
    operations: { quarry: { travelStatus: () => ({ busy: false }) }, food: { snapshot: () => ({ hunger: 19 }) }, movement: {} },
    travelTo: async () => ({ phase: 'stopped', ended: 'stalled' })
  }
  const nav = createNavigator({ world: { getBlock }, allowWater: true, version: '1.26.70' })
  function plan (target, options) {
    const initial = nav.physics.fromServer({ position: ctx.where(), gameMode: 'survival', rotation: { yaw: -90, pitch: 0 } },
      { onGround: feet.x < 1, velocity: { x: 0, y: 0, z: 0 } })
    if (feet.x > 1) initial.isInWater = true
    const route = nav.plan(initial, target, options)
    return { initial, route }
  }
  ctx.operations.movement.preview = (p, opts) => plan(p, opts).route
  ctx.operations.movement.start = (target, options) => {
    const { initial, route } = plan(target, options)
    assert.ok(route.ready, route.reason)
    const stepper = nav.createStepper(route, initial, options)
    let frame, total = 0
    do {
      frame = stepper.next()
      if (frame.phase === 'failed') throw Error(frame.reason)
      if (!options.verifyWaterFrame(frame)) throw Error('guard refused')
      feet = { ...frame.predictedState.position }
      total++
    } while (frame.phase === 'moving' && total < 180)
    assert.equal(frame.phase, 'awaiting_server_confirmation')
    moves.push({ target, total, frame, guard: options.verifyWaterFrame })
  }
  return { ctx, raw, moves, logs, edits, block, scope: observedScope(raw), set: at => { feet = at } }
}

test('a seed candidate leads to a scan before throwing, and only a complete received ring confirms the portal', async () => {
  const f = scene(), s = f.ctx.memory.stronghold
  delete s.triangulated
  delete s.destination
  s.seedGuess = { x: 40, z: 0 }
  const center = { x: 40, y: 16, z: 8 }
  f.ctx.runtime.mineObserve = async () => {}
  const ring = require('../src/modes/dragon-stronghold-navigation').frames(center)
  for (const p of ring) f.edits.set(id(p.x,p.y,p.z), f.block('end_portal_frame'))
  const dragon = createDragonStronghold(f.ctx)
  for (let i = 0; i < 5 && !s.portal; i++) await dragon.step(f.ctx.memory)
  assert.deepEqual(s.portal, center)
  assert.equal(s.rays, undefined)
  assert.equal(s.triangulated, undefined)
  assert.equal(s.prepared, undefined)
})

test('near spawn two observed bearings can replace a distant grid guess without claiming a portal', async () => {
  const f = scene(), ctx = f.ctx
  const s = ctx.memory.stronghold = { departed: true, kitReady: true, seedGuess: { x: -4600, z: 400 } }
  let throws = 0, tick = -1
  ctx.runtime.inventory = () => ({ known: true, items: [{ name: 'minecraft:ender_eye', slot: 1, count: 14 - throws }] })
  ctx.operations.interactions = { useDragonItem: async () => { throws++; tick = 0 } }
  ctx.runtime.host = () => ({ entities: { snapshot: () => {
    if (tick < 0 || tick > 1) return []
    const p = ctx.where(), k = tick++ / 100
    return [{ entityType: 'minecraft:eye_of_ender_signal', runtimeId: throws, dimension: 'overworld',
      position: { x: p.x + (901 - p.x) * k, y: p.y, z: p.z + (1 - p.z) * k } }]
  } } })
  const dragon = createDragonStronghold(ctx)
  await dragon.step(ctx.memory)
  assert.equal(throws, 1)
  assert.equal(s.rays.length, 1)
  f.set({ ...s.destination, y: 63 })
  await dragon.step(ctx.memory)
  assert.equal(throws, 2)
  assert.equal(s.triangulated, true)
  assert.deepEqual(s.destination, { x: 901, z: 1 })
  assert.equal(s.portal, undefined)
})

test('a seed-directed journey can cross known surface water without pretending an eye was thrown', async () => {
  const f = scene()
  const s = f.ctx.memory.stronghold
  delete s.triangulated
  delete s.destination
  s.seedGuess = goal
  const messages = []
  f.ctx.activity = message => messages.push(message)
  f.ctx.hands.walk = async p => { f.set(p); return true }
  const dragon = createDragonStronghold(f.ctx)
  await dragon.step(f.ctx.memory)
  assert.equal(f.moves.length, 1)
  assert.ok(messages.some(line => line.includes('シード')))
  assert.ok(f.ctx.getFeet().x > 6)
  assert.equal(s.rays, undefined)
  assert.equal(s.triangulated, undefined)
  assert.equal(s.portal, undefined)
  assert.equal(s.destination, undefined)
  s.seedDone = 'given-up'
  assert.equal(await swimStep(f.ctx, goal, f.scope), false)
})

test('a stalled island trip takes a physics-checked step from ice onto known surface water and continues beyond the starting bank', async () => {
  const f = scene()
  f.set({ x: -2.5, y: 63, z: 0.5 })
  f.ctx.hands.walk = async p => { f.set(p); return true }
  const dragon = createDragonStronghold(f.ctx)
  await dragon.step(f.ctx.memory)
  assert.equal(f.moves.length, 1, f.logs.join('\n'))
  assert.ok(f.ctx.getFeet().x > 6)
  await dragon.step(f.ctx.memory)
  assert.equal(f.moves.length, 2, f.logs.join('\n'))
  assert.ok(f.ctx.getFeet().x > 11, JSON.stringify(f.ctx.getFeet()))
  assert.equal(f.ctx.memory.stronghold.surface, undefined)
  assert.equal(f.ctx.memory.stronghold.portal, undefined)
  assert.deepEqual(f.ctx.memory.stronghold.destination, goal)
})

test('the shore shortcut leaves a viable forward land route and an unverified small floe to ordinary travel', async () => {
  for (const issue of ['land', 'stale']) {
    const f = scene()
    f.set({ x: -2.5, y: 63, z: 0.5 })
    if (issue === 'stale') f.ctx.runtime.mineConfirmPosition = async () => null
    if (issue === 'land') f.ctx.cells = () => new Map([['start', { x: 0, y: 63, z: 0 }], ['land', { x: 11, y: 64, z: 1 }]])
    let calls = 0
    f.ctx.hands.walk = async () => { calls++; return true }
    assert.equal(await enterWater(f.ctx, goal, f.scope, { beside: true }), false)
    assert.equal(calls, 0)
  }
})

test('do not enter unobserved water or take a shortcut past a missing movement or position confirmation', async () => {
  for (const issue of ['unknown', 'roof', 'hazard', 'wrongWorld', 'breath', 'drowned', 'noProof', 'busy', 'cancelled', 'preview', 'oldLife']) {
    const f = scene(), { ctx, raw, block } = f
    if (issue === 'unknown') for (let z = -18; z <= 18; z++) f.edits.set(id(3, 62, z), { known: false })
    if (issue === 'roof') for (let z = -18; z <= 18; z++) f.edits.set(id(3, 64, z), block('stone'))
    if (issue === 'hazard') for (let z = -18; z <= 18; z++) f.edits.set(id(2, 62, z), block('lava'))
    if (issue === 'wrongWorld') raw.dimension = 'nether'
    if (issue === 'breath') raw.breath.current = 185
    if (issue === 'drowned') ctx.runtime.hostiles = () => [{ position: { x: 8, y: 62, z: 0 } }]
    if (issue === 'noProof') ctx.runtime.mineConfirmPosition = async () => null
    if (issue === 'busy') ctx.operations.quarry.travelStatus = () => ({ busy: true })
    if (issue === 'cancelled') ctx.cancelled = () => true
    if (issue === 'preview') ctx.operations.movement.preview = () => ({ ready: false })
    if (issue === 'oldLife') raw.lifecycle.deathId++
    assert.equal(await enterWater(ctx, goal, f.scope), false, issue)
    assert.equal(f.moves.length, 0, issue)
  }
})

test('a player at the ice wall can realign from behind the entry cell before starting the water leg', async () => {
  const f = scene()
  f.set({ x: 0.58, y: 63, z: 0.30 })
  const walks = []
  f.ctx.hands.walk = async p => { walks.push(p); f.set(p); return true }
  assert.equal(await enterWater(f.ctx, goal, f.scope), true, f.logs.join('\n'))
  assert.deepEqual(walks, [{ x: -0.5, y: 63, z: 0.5 }, { x: 0.5, y: 63, z: 0.5 }])
  assert.equal(f.moves.length, 1)
})

test('a tiny floe can approach local water through received packed ice and snow before considering an unreachable islet', () => {
  const f = scene(), { ctx } = f
  ctx.cells = () => new Map([['bank', { x: -3, y: 63, z: 0 }]])
  f.set({ x: -2.5, y: 63, z: 0.5 })
  const base = ctx.getBlock
  ctx.getBlock = (x, y, z) => {
    if (x === 0 && y > 62 && y <= 64) return { ...f.block(y === 64 ? 'snow' : 'packed_ice'), runtimeId: 1 }
    if (x === 8 && z === 6 && y === 62) return f.block('packed_ice')
    return base(x, y, z)
  }
  const selected = launch(ctx, goal)
  assert.equal(selected.start.x, 0)
  assert.equal(selected.start.y, 63)
  assert.ok(Math.abs(selected.start.z) <= 1)
  assert.equal(selected.cut, true)
  assert.equal(selected.target.x, 7.5)
  const allowed = ctx.getBlock
  for (const issue of ['ice', 'unknown', 'protected']) {
    ctx.getBlock = (x, y, z) => x === 0 && y === 63 ? { ...f.block(issue === 'ice' ? 'ice' : 'packed_ice'),
      runtimeId: 1, protected: issue === 'protected', known: issue !== 'unknown' } : allowed(x, y, z)
    assert.notEqual(launch(ctx, goal)?.start.x, 0, issue)
  }
})

test('an ice corner can open a two-cell recess behind the entry, without breaking the floor, melting ice or protected blocks', async () => {
  for (const issue of ['ok', 'melts', 'protected', 'unknown', 'noReceipt']) {
    const f = scene(), removed = []
    f.set({ x: 0.7, y: 63, z: 0.45 })
    for (const y of [63, 64]) f.edits.set(id(-1, y, 0), { ...f.block(issue === 'melts' ? 'ice' : 'packed_ice'),
      runtimeId: 3, protected: issue === 'protected', known: issue !== 'unknown' })
    f.ctx.hands.walk = async p => { f.set(p); return true }
    const { createMining } = require('../src/actions/mining')
    const mining = createMining({
      getState: () => ({ ...f.raw, gameMode: 'survival', position: f.ctx.where(), inventory: { known: true, items: [] },
        selectedSlot: 1, heldItem: { name: 'minecraft:stone_pickaxe' } }),
      world: { getBlock: f.ctx.getBlock },
      getInput: () => ({ stats: () => ({ running: false }), lookAt () {}, start () {}, stop () {}, sendAction () {} })
    })
    f.ctx.hands.canMine = p => mining.preview([p]).ready
    f.ctx.hands.mine = async p => {
      removed.push(id(p.x, p.y, p.z))
      if (issue !== 'noReceipt') f.edits.set(id(p.x, p.y, p.z), f.block('air'))
      return true
    }
    assert.equal(await enterWater(f.ctx, goal, f.scope), issue === 'ok', issue)
    assert.equal(f.moves.length, issue === 'ok' ? 1 : 0)
    assert.deepEqual(removed, issue === 'ok' ? ['-1,64,0', '-1,63,0'] : issue === 'noReceipt' ? ['-1,64,0'] : [])
  }
})

test('a fresh authoritative position can confirm swimming while bobbing, but prediction, stale and divergent poses cannot', async () => {
  for (const issue of ['received', 'predicted', 'old', 'apart', 'life']) {
    const f = scene()
    f.set({ x: 7.5, y: 62.55, z: 0.5 })
    f.ctx.runtime.mineConfirmPosition = async () => null
    const receive = () => Object.assign(f.raw, {
      positionSource: issue === 'predicted' ? 'client_prediction' : 'correct_player_move_prediction',
      positionUpdatedAt: new Date(Date.now() - (issue === 'old' ? 5000 : 0)).toISOString(),
      position: { ...f.ctx.where(), x: f.ctx.where().x + (issue === 'apart' ? 2 : 0) }
    })
    receive()
    const move = f.ctx.operations.movement.start
    f.ctx.operations.movement.start = async (...args) => {
      await move(...args)
      if (issue === 'life') f.raw.lifecycle.deathId++
      receive()
    }
    assert.equal(await swimStep(f.ctx, goal, f.scope), issue === 'received', issue)
    assert.equal(f.moves.length, ['life', 'received'].includes(issue) ? 1 : 0)
  }
})

test('a swim rechecks danger and scope for every input and returns the controls to the normal exit near a forward landing', async () => {
  const f = scene()
  f.set({ x: 7.5, y: 62.55, z: 0.5 })
  assert.equal(await swimStep(f.ctx, goal, f.scope), true, f.logs.join('\n'))
  const { guard, frame } = f.moves[0]
  f.ctx.runtime.hostiles = () => [{ position: { x: 16, y: 63, z: 1 } }]
  assert.equal(guard(frame), false)
  f.ctx.runtime.hostiles = () => []
  f.raw.lifecycle.deathId++
  assert.equal(guard(frame), false)
  const b = scene()
  b.set({ x: 7.5, y: 62.55, z: 0.5 })
  b.edits.set(id(10, 62, 0), b.block('ice'))
  assert.equal(await swimStep(b.ctx, goal, b.scope), false)
  assert.equal(b.moves.length, 0)
})

test('the last water leg can reach the frame survey distance without throwing an eye or passing the destination', async () => {
  const f = scene()
  f.set({ x: 8.5, y: 62.55, z: 0.5 })
  const near = f.ctx.memory.stronghold.destination = { x: 34, z: 0 }
  assert.equal(await swimStep(f.ctx, near, f.scope), true, f.logs.join('\n'))
  assert.ok(Math.hypot(f.ctx.getFeet().x - near.x, f.ctx.getFeet().z - near.z) <= 20)
  assert.equal(await swimStep(f.ctx, near, f.scope), false)
  assert.equal(f.moves.length, 1)
})

test('the single dry step alongside an ice wall requires a fresh position receipt and rechecks the destination', async () => {
  const { alongBank } = require('../src/modes/shore-stand')
  for (const issue of ['none', 'expired', 'changed', 'threat', 'wet']) {
    let x = 0.70, starts = 0, drowned = false
    const position = () => ({ x, y: 63, z: 0.20 })
    const block = name => ({ name: 'minecraft:' + name, known: true, boundingBox: name === 'air' ? 'empty' : 'block' })
    const getBlock = (a, y, b) => a > 0 || y < 63 ? block('packed_ice') : drowned && b < 0 ? block('water') : block('air')
    const out = await alongBank({
      at: position(), getPosition: position, getBlock, current: () => true, sameLife: () => true,
      moving: () => false, now: () => 10000, blocked: () => issue === 'threat',
      prove: async (feet, { radius }) => {
        if (issue === 'changed') x -= 0.2
        if (issue === 'wet') drowned = true
        return { feet, radius, serverConfirmed: true, kind: 'server_position_volume', receivedAt: issue === 'expired' ? 2000 : 10000 }
      },
      start: async (at, options) => {
        starts++
        assert.equal(options.allowWater, false)
        assert.equal(options.beforeInput({ predictedState: { onGround: true, isInWater: true } }), false)
        assert.deepEqual(at, { x: 0.5, y: 63, z: -0.5 })
      }
    })
    assert.equal(starts, issue === 'none' ? 1 : 0)
    assert.equal(out, issue === 'none')
  }
})
