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
