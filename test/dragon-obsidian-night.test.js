'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { undergroundGate, leaveTunnelPit } = require('../src/modes/nether/gate-excavation')

test('a player already underground digs a short stair toward a known deep pool without surfacing', async () => {
  const { createDigWorld } = require('./helpers/dig-world')
  const w = createDigWorld({ rows: {}, feet: { x: 10.5, y: -30, z: 0.5 } }, {
    outside: (x, y, z) => x === 10 && z === 0 && (y === -30 || y === -29) ? 'air' : 'stone'
  })
  const { searchMine } = require('../src/modes/dragon-early-quarry')
  const target = { x: 28, y: -60, z: -46 }
  assert.equal(await searchMine(w.ctx, 'obsidian', { toward: target }), true)
  assert.equal(w.trips.length, 0)
  assert.ok(w.cell().z < 0 && w.cell().y < -30, JSON.stringify([w.cell(), w.lines.slice(-3)]))
})

test('a long refit does not lead the obsidian search straight back under the last fatal cave', async () => {
  const { createDigWorld } = require('./helpers/dig-world')
  const w = createDigWorld({ rows: {}, feet: { x: 22.5, y: -55, z: -71.5 } }, {
    outside: (x, y, z) => x === 22 && z === -72 && (y === -55 || y === -54) ? 'air' : 'stone'
  })
  const { searchMine } = require('../src/modes/dragon-early-quarry')
  const { coolingSurvey } = require('../src/modes/dragon-obsidian')
  w.ctx.shared.expeditionStarterOnly = true
  w.ctx.memory.stage = 'early'
  const death = w.ctx.memory.lastDeath = { stage: 'early', dimension: 'overworld', at: Date.now() - 90 * 60000,
    position: { x: 22, y: -36, z: -98 } }
  const cooling = coolingSurvey(w.ctx)
  assert.equal(cooling.safe({ x: 14, y: -55, z: -98 }), false, 'the pool under the cave is still too close')
  assert.equal(cooling.safe({ x: 28, y: -60, z: -46 }), true)
  assert.equal(await searchMine(w.ctx, 'obsidian', { toward: { x: 22, y: -55, z: -140 }, cooling }), true)
  assert.equal(w.trips.length, 0)
  assert.ok(w.cell().x !== 22 || w.cell().z !== -72)
  assert.equal(cooling.safe(w.cell()), true, 'choose a different heading before digging toward the death site')
  assert.equal(cooling.canApproach({ x: 22, y: -55, z: -81 }, { x: 22, y: -55, z: -78 }), true, 'a way out stays open')
  w.ctx.memory.stage = 'nether'
  w.ctx.memory.nether = { site: { x: 12, y: 90, z: 14 }, missing: { name: 'minecraft:obsidian', count: 10 } }
  assert.equal(coolingSurvey(w.ctx).safe({ x: 14, y: -55, z: -98 }), false, 'same first gate after the scout kit was accepted')
  death.dimension = 'nether'
  assert.equal(coolingSurvey(w.ctx).safe({ x: 14, y: -55, z: -98 }), true)
})

test('advancing a real dry cut toward the shore renews the idle clock without crediting obsidian', async () => {
  const { createDigWorld } = require('./helpers/dig-world')
  const { coolLava } = require('../src/modes/dragon-early-quarry')
  const w = createDigWorld({ rows: {}, feet: { x: 0.5, y: -53, z: 0.5 } }, {
    outside: (x, y, z) => x === 0 && z === 0 && (y === -53 || y === -52) ? 'air' : 'stone'
  })
  const ctx = w.ctx, stand = { x: 28, y: -53, z: 0 }
  const inventory = ctx.runtime.inventory
  ctx.runtime.inventory = () => ({ known: true, items: [...(inventory?.()?.items ?? []), { name: 'minecraft:water_bucket', count: 1 }] })
  ctx.memory.early.mine = { pond: { stand, lava: { x: 30, y: -55, z: 0 }, water: { x: 29, y: -54, z: 0 }, carve: true, since: 1 } }
  let now = 160000
  ctx.now = () => now
  assert.equal(await coolLava(ctx, []), true)
  assert.ok(w.cell().x > 4)
  now += 30000
  assert.equal(await coolLava(ctx, []), true, 'a working tunnel has not stalled for three minutes')
  assert.ok(w.cell().x > 12)
  assert.equal(ctx.memory.early.mine.pond.placed, undefined)
})

test('one extra dry bank cell allows a pour from the next raised ledge, never across a gap or an obstruction', async () => {
  const { coolLava } = require('../src/modes/dragon-early-quarry')
  for (const middle of ['air', 'stone', 'water', '?']) {
    const lava = { x: 5, y: -55, z: 0 }, pours = []
    const getBlock = (x, y, z) => {
      const name = x === 5 && y === -55 && z === 0 ? 'lava' : y < -55 || z === 0 && ((x === 4 || x === 3 || x === 2) && y === -55 || x === 2 && y === -54)
        ? 'deepslate' : x === 3 && z === 0 && y === -53 ? middle : 'air'
      return { known: name !== '?', name: 'minecraft:' + name,
        boundingBox: ['air', 'water', 'lava'].includes(name) ? 'empty' : 'block', properties: { liquid_depth: 0 }, extra: [] }
    }
    const ctx = { memory: { early: { mine: {} } }, shared: {}, getBlock, getFeet: () => ({ x: 2.5, y: -53, z: 0.5 }),
      cancelled: () => false, runtime: { inventory: () => ({ known: true, items: [{ name: 'minecraft:water_bucket', count: 1 }] }) },
      supplies: { waterAt: async p => pours.push(p) } }
    await coolLava(ctx, [lava])
    assert.deepEqual(pours, middle === 'air' ? [{ x: 4, y: -55, z: 0 }] : [])
    assert.ok(!ctx.memory.early.mine.pond?.placed)
  }
})

function tunnel () {
  const lid = { x: 24, y: -56, z: -16 }
  let feet = { x: 24.5, y: -58, z: -15.5 }, closed = true
  const calls = [], fills = new Set()
  const ctx = {
    shared: { travelNight: { cover: lid, owner: 'dragon', reason: 'night' } },
    memory: { stage: 'early', early: { reserveReady: true, mine: { pond: { lava: { x: 24, y: -55, z: -12 } } } } },
    runtime: { raw: () => ({ dimension: 'overworld', health: 18 }), hostiles: () => [], inventory: () => ({ known: true, items: [] }) },
    getBlock: (x, y, z) => {
      const stone = (closed && y === lid.y) || fills.has(y)
      return { known: true, name: stone ? 'minecraft:cobblestone' : y >= -53 ? 'minecraft:deepslate' : 'minecraft:air', extra: [], boundingBox: stone || y >= -53 ? 'block' : 'empty' }
    },
    getFeet: () => feet, cancelled: () => false,
    operations: { mining: { start: ([p]) => { calls.push(['mine', p.y]); closed = false } } },
    hands: {
      pillar: async (p, y) => { calls.push(['rise', y]); fills.add(y); feet = { ...feet, y: y + 1 }; return { ok: true } }
    }
  }
  return { ctx, lid, calls }
}

test('resume the underground gate approach at night without mining through its roof', async () => {
  const { ctx, calls } = tunnel()
  assert.equal(undergroundGate(ctx), true)
  for (let i = 0; i < 5 && ctx.shared.travelNight.cover; i++) await leaveTunnelPit(ctx)
  assert.deepEqual(calls, [['mine', -56], ['rise', -58], ['rise', -57], ['rise', -56]])
  assert.equal(ctx.getFeet().y, -55)
  assert.equal(ctx.shared.travelNight.cover, null)
  assert.equal(undergroundGate(ctx), true)
  ctx.getBlock = () => ({ known: false })
  assert.equal(undergroundGate(ctx), false)
})

test('the initial frame material order keeps deep pack relief active after the kit handoff', () => {
  const { ctx } = tunnel()
  ctx.memory.stage = 'nether'
  ctx.memory.early.outfitted = true
  delete ctx.memory.early.mine.pond
  ctx.memory.nether = { site: { x: 12, y: 90, z: 14 }, missing: { name: 'minecraft:obsidian', count: 10 } }
  assert.equal(undergroundGate(ctx), true)
  ctx.memory.nether.homeGate = { x: 13, y: 91, z: 14 }
  assert.equal(undergroundGate(ctx), false, 'a completed portal is not a material search')
  delete ctx.memory.nether.homeGate
  ctx.memory.nether.missing = { name: 'minecraft:cobblestone', count: 10 }
  assert.equal(undergroundGate(ctx), false)
})

test('a creeper above the lid, unknown terrain or a surface pit never authorizes a tunnel exit', async () => {
  const { ctx, lid, calls } = tunnel()
  ctx.runtime.hostiles = () => [{ position: { ...lid, y: -55 }, entityType: 'minecraft:creeper' }]
  await leaveTunnelPit(ctx)
  assert.equal(ctx.shared.travelNight.cover, lid)
  ctx.runtime.hostiles = () => []
  ctx.getBlock = () => ({ known: false })
  await leaveTunnelPit(ctx)
  assert.deepEqual(calls, [])
  ctx.getFeet = () => ({ x: 24, y: 70, z: -16 })
  assert.equal(undergroundGate(ctx), false)
})
