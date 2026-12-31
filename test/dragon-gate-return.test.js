'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { buildGate } = require('../src/modes/dragon-nether-portal')
const { mineWorldScope } = require('../src/modes/mining/mine-state')

function scene () {
  const raw = { profile: 'test', realm: { id: 'test' }, dimension: 'overworld', connectionId: 'c',
    phase: 'spawned', startedAt: 'start', runtimeEntityId: '1', lifecycle: { deathId: 0 }, health: 20 }
  const edits = new Map(), walked = [], traveled = []
  const position = { x: 0.5, y: -53, z: 0.5 }
  const inventory = { known: true, items: [{ slot: 0, name: 'minecraft:obsidian', count: 10 }] }
  const room = { x: 14.5, y: -53, z: 0.5 }
  const plan = { id: 'mine', version: 1, segments: [], scope: mineWorldScope(raw), layers: [{ id: 'lower', y: -53 }],
    site: { anchor: { x: -2, z: 0 }, direction: 'south', width: 40, length: 40 },
    shaft: { topY: 70, bottomY: -53, columns: [], landings: [{ layer: 'lower', stand: room, clear: [] }] } }
  const branch = { plan, shaft: { landings: { lower: true } }, lobbyReady: { lower: true } }
  const nether = { site: { x: 12, y: 70, z: 5 }, missing: { name: 'minecraft:obsidian', count: 10 } }
  const ctx = { memory: { stage: 'nether', nether, early: { reserveReady: true, mine: { branch } } },
    shared: { expeditionStarterOnly: true }, runtime: { raw: () => raw, inventory: () => inventory, hostiles: () => [] },
    getFeet: () => ({ ...position }), cancelled: () => false,
    getBlock: (x, y, z) => {
      const name = edits.get([x, y, z].join()) ?? (z === 0 && x >= 0 && x <= 14 && (y === -53 || y === -52) ? 'air' : 'deepslate')
      return name === '?' ? { known: false } : { known: true, name: 'minecraft:' + name, extra: [], boundingBox: name === 'deepslate' ? 'block' : 'empty' }
    },
    travelTo: async p => { traveled.push(p); return {} },
    minePorts: { walk: async p => { walked.push(p); Object.assign(position, p); return { status: 'completed', serverConfirmed: true } } } }
  return { ctx, edits, walked, traveled, inventory, step: () => buildGate(ctx, nether) }
}

test('a complete frame load follows an existing dry route toward a commissioned landing before rising', async () => {
  const s = scene()
  const out = await s.step()
  assert.equal(s.traveled.length, 0)
  assert.ok(s.walked[0].x > 0.5 && s.walked[0].x <= 12.5)
  assert.equal(s.walked[0].y, -53)
  assert.equal(s.inventory.items[0].count, 10)
  assert.equal(out.done, false)
  assert.match(out.reason, /はしご/)
})

test('a nearby gate 39 blocks overhead calls the cave exit before a local walk', async () => {
  const s = scene(), calls = []
  s.ctx.getFeet = () => ({ x: 24.5, y: 31, z: 22.5 })
  for (let y = 31; y < 56; y++) s.edits.set([24, y, 22].join(), 'air')
  s.ctx.climbUp = async options => { calls.push(['up', options.force]); return { rose: true } }
  s.ctx.hands = { approach: async () => calls.push(['walk']) }
  await s.step()
  assert.deepEqual(calls, [['up', true]])
  s.ctx.getFeet = () => ({ x: 24.5, y: 69, z: 22.5 })
  await s.step()
  assert.deepEqual(calls.at(-1), ['walk'])
})

test('a cancelled route search does not start a new trip', async () => {
  const s = scene()
  s.ctx.cancelled = () => true
  s.ctx.aborted = s.ctx.cancelled
  await s.step()
  assert.deepEqual(s.walked, [])
  assert.deepEqual(s.traveled, [])
})

test('a failed local walk across a ravine hands off to the surface trip outside arrival range', async () => {
  const s = scene()
  s.ctx.getFeet = () => ({ x: 26.5, y: 70, z: 42.5 })
  s.ctx.hands = { approach: async () => false }
  await s.step()
  assert.deepEqual(s.traveled, [{ destination: s.ctx.memory.nether.site }])
})

test('an open ravine beneath the frame still needs an ascent after reaching sky', async () => {
  const s = scene()
  const w = require('./helpers/dig-world').createDigWorld({ rows: {}, feet: { x: 24.5, y: 31, z: 22.5 } }, {
    outside: (x, y, z) => y <= 30 || x < 22 && y < 37 ? 'stone' : 'air',
    items: [{ slot: 0, name: 'minecraft:iron_pickaxe', count: 1, durabilityKnown: true, durabilityRemaining: 200 },
      { slot: 1, name: 'minecraft:cobblestone', count: 49 }, { slot: 2, name: 'minecraft:obsidian', count: 11 }]
  })
  const { getFeet, getBlock, hands, log } = w.ctx
  Object.assign(s.ctx, { getFeet, getBlock, hands, log })
  s.ctx.runtime.inventory = w.ctx.runtime.inventory
  await s.step()
  assert.ok(getFeet().y > 31, JSON.stringify([getFeet(), w.lines.slice(-4)]))
  assert.equal(w.count('obsidian'), 11)
  assert.equal(s.traveled.length, 0)
})

test('a cut off, flooded, unreceived or threatened path is not used as a return tunnel', async () => {
  for (const [point, name] of [['4,-53,0','deepslate'], ['4,-53,0','water'], ['4,-54,0','?'], ['4,-54,1','lava']]) {
    const s = scene()
    s.edits.set(point, name)
    await s.step()
    assert.equal(s.walked.length, 0)
    assert.equal(s.traveled.length, 1)
  }
  const danger = scene()
  danger.ctx.runtime.hostiles = () => [{ entityType: 'minecraft:creeper', position: { x: 11, y: -53, z: 0 } }]
  await danger.step()
  assert.equal(danger.walked.length, 0)
})

// Live 2027-01-01 03:02-03:12 JST: the frame stood finished, and each step for flint started with the walk back to it.
test('the search for flint and steel is not walked back to the finished frame between its steps', async () => {
  const { framePlan } = require('../src/modes/dragon-nether-portal')
  const site = { x: 36, y: 110, z: -3 }, nether = { site }, feet = { x: 37.5, y: 110, z: -1.5 }
  const frame = new Map(framePlan(site).map(step => [[step.position.x, step.position.y, step.position.z].join(), step.item]))
  const items = [], asked = [], back = []
  const ctx = {
    memory: { stage: 'nether', nether }, shared: {}, cancelled: () => false, getFeet: () => ({ ...feet }), where: () => ({ ...feet, y: feet.y + 1.62 }),
    runtime: { raw: () => ({ dimension: 'overworld' }), inventory: () => ({ known: true, items }) },
    getBlock: (x, y, z) => { const name = frame.get([x, y, z].join()) ?? (y < 110 ? 'minecraft:stone' : 'minecraft:air'); return { known: true, name, extra: [], boundingBox: name === 'minecraft:air' ? 'empty' : 'block' } },
    supplies: { acquire: async (name, count) => { asked.push([String(name).replace('minecraft:', ''), count]); return { reason: 'flint' } } },
    travelTo: async () => { back.push('travel') }, hands: { walk: async () => { back.push('walk') }, approach: async () => { back.push('approach') } }
  }
  await buildGate(ctx, nether)
  Object.assign(feet, { x: 62.5, z: -13.5 })
  await buildGate(ctx, nether)
  assert.deepEqual(asked, [['flint_and_steel', 1], ['flint_and_steel', 1]])
  assert.deepEqual(back, [])
  items.push({ slot: 0, name: 'minecraft:flint_and_steel', count: 1 })
  const out = await buildGate(ctx, nether)
  assert.match(out.reason, /ゲート建築地点へ戻ります/)
  assert.equal(asked.length, 2)
})
