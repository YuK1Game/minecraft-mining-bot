'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { createNavigator } = require('../src/movement/navigation')
const { observedScope } = require('../src/movement/server-position-verifier')
const { createDragonStronghold } = require('../src/modes/dragon-stronghold')
const { enterWater, swimStep } = require('../src/modes/stronghold/open-water')

const goal = { x: 605, z: 300 }
const id = (x, y, z) => [x, y, z].join(',')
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

test('a stalled island trip takes a physics-checked step from ice onto known surface water and continues beyond the starting bank', async () => {
  const f = scene()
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
