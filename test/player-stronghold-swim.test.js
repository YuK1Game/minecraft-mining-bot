'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { createDragonStronghold } = require('../src/modes/dragon-stronghold')
const { createPlayerWater } = require('../src/modes/player-water')
const { surfaceRoute } = require('../src/modes/stronghold/surface-route')
const { way } = require('../src/movement/water-swim')
const goal = { x: 400, z: 0 }

function waterScene () {
  let time = 2000, feet = { x: 6.5, y: 62.5, z: 0.5 }
  const raw = { profile: 'p', connectionId: 'c', realm: { id: 'r' }, startedAt: 'start', runtimeEntityId: '1', phase: 'spawned',
    health: 20, lifecycle: { deathId: 1 }, dimension: 'overworld', breath: { current: 300, maximum: 300 } }
  const getBlock = (x, y, z) => {
    if (Math.abs(z) > 4) return { known: false }
    const name = y > 62 ? 'air' : y === 62 && x > 0 && x < 26 ? 'water' : 'stone'
    return { known: true, name: 'minecraft:' + name, boundingBox: name === 'stone' ? 'block' : 'empty' }
  }
  const shared = { dragonSurfaceTrip: true, playerWanted: true }
  const memory = { stage: 'stronghold', stronghold: { departed: true, triangulated: true, kitReady: true, destination: goal } }
  const ctx = { getFeet: () => ({ ...feet }), getBlock, where: () => ({ ...feet, y: feet.y + 1.62 }), now: () => time,
    memory, shared, cancelled: () => false, operations: { quarry: { travelStatus: () => ({ busy: false }) } },
    hands: { bridge: async () => { throw Error('no placement while afloat') } },
    runtime: { raw: () => raw, mineState: () => raw, hostiles: () => [],
      inventory: () => ({ known: true, items: [{ name: 'minecraft:ender_eye', count: 13 }] }) } }
  const swims = []
  const water = createPlayerWater({ shared, getBlock, getMode: () => 'player', getPosition: ctx.getFeet,
    getConfirmedPosition: ctx.getFeet, getBreath: () => raw.breath, moving: () => false, agent: {},
    sleep: async ms => { time += ms }, now: () => time, start: (at, opts) => {
      assert.equal(opts.waterExit, true)
      swims.push(at)
      feet = { ...at, y: at.x < 1 || at.x >= 26 ? 63 : 62.5 }
    } })
  ctx.travelTo = async () => { await water.exit(); return { ended: 'cancelled' } }
  return { ctx, raw, swims, water, advance: ms => { time += ms }, move: x => { feet.x = x } }
}

test('only an active, healthy stronghold leg chooses a known forward shore from open water', async () => {
  for (const issue of ['none', 'hurt', 'breath', 'enemy', 'ordinary']) {
    const w = waterScene()
    if (issue === 'hurt') w.raw.health = 13
    if (issue === 'breath') w.raw.breath.current = 15
    if (issue === 'enemy') w.ctx.runtime.hostiles = () => [{ position: { x: 12, y: 62, z: 0 } }]
    if (issue === 'ordinary') await w.water.exit()
    else await createDragonStronghold(w.ctx).step(w.ctx.memory)
    assert.ok(w.swims.length, issue)
    assert.equal(w.ctx.getFeet().x, issue === 'none' ? 26.5 : 0.5, issue)
    assert.equal(w.ctx.memory.stronghold.surface, undefined)
  }
})

test('a water handoff requires a real stationary interval and is independent of bobbing', () => {
  const w = waterScene(), until = surfaceRoute(w.ctx, goal).until
  assert.equal(until(), false)
  w.advance(14000); w.move(8.5)
  assert.equal(until(), false)
  w.advance(12000)
  assert.equal(until(), false)
  w.advance(11000)
  assert.equal(until(), true)
})

test('filtering a shore never opens an unknown stretch of water or lets a step cross a dry island', () => {
  const { ctx } = waterScene()
  assert.equal(way(ctx.getBlock, ctx.getFeet()).shore.x, 0.5)
  const blocked = (x, y, z) => x === 15 ? { known: false } : ctx.getBlock(x, y, z)
  assert.equal(way(blocked, ctx.getFeet(), { acceptShore: p => p.x > 20 }), null)
  assert.equal(way(ctx.getBlock, ctx.getFeet(), { acceptShore: p => p.x > 20 }).shore.x, 26.5)
})
