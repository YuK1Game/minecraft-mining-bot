'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { stepNether } = require('../src/modes/dragon-nether')
const { screen, step } = require('../src/modes/nether/gate-screen')
const { COBBLE_KEEP } = require('../src/modes/nether/tunnel-picks')
const { key } = require('../src/modes/nether/tunnel-cells')

const rock = { known: true, boundingBox: 'block', name: 'minecraft:netherrack', extra: [] }
const air = { known: true, boundingBox: 'empty', name: 'minecraft:air', extra: [] }
const portal = { ...air, name: 'minecraft:portal' }
const obsidian = { ...rock, name: 'minecraft:obsidian' }

function scene ({ dx = 1, dz = 0, side = 1, enough = true, debit = true } = {}) {
  const c = (d, s, h = 0) => ({ x: dx * d + side * dz * s, y: 60 + h, z: dz * d - side * dx * s })
  const at = c(0, 0), placed = [], actors = [], terrain = new Map()
  const gate = c(2, 1), tunnel = c(0, -1, 1)
  for (let d = 0; d <= 3; d++) {
    terrain.set(key(c(d, 1, -1)), obsidian)
    for (let h = 0; h <= 2; h++) terrain.set(key(c(d, 1, h)), d === 0 || d === 3 ? obsidian : portal)
    terrain.set(key(c(d, 2, -1)), air)
    terrain.set(key(c(d, 2, -2)), air)
  }
  terrain.set(key(c(0, -1)), rock)
  const item = { name: 'minecraft:cobblestone', count: COBBLE_KEEP + (enough ? 6 : 5), slot: 1 }
  const n = { gate, gateMouth: tunnel, roundTrip: true, sheltered: true, shelter: { entrance: at },
    arrival: { key: 'a:1', leftAt: Date.now() - 2000 }, fortressTunnel: { dug: [key(tunnel)] } }
  const getBlock = (x, y, z) => terrain.get([x, y, z].join()) ?? (y < 60 ? rock : air)
  const ctx = {
    shared: { expeditionStarterOnly: true }, memory: { nether: n, lastTransition: { connectionId: 'a', to: 'nether', sequence: 1 } },
    getBlock, getFeet: () => ({ x: 0.5, y: 60, z: 0.5 }), cancelled: () => false,
    runtime: { raw: () => ({ dimension: 'nether', health: 20, connectionId: 'a' }), inventory: () => ({ known: true, items: [item] }),
      host: () => ({ world: {}, entities: { snapshot: () => actors } }) },
    hands: { walk: async () => assert.fail('never walk out to place a screen') },
    operations: { interactions: { previewPlaceAgainst: () => ({ ready: true }),
      placeAgainst: async ({ position, clicked, face }) => {
        assert.equal(face, 1)
        assert.equal(getBlock(clicked.x, clicked.y, clicked.z).boundingBox, 'block')
        assert.equal(getBlock(position.x, position.y, position.z), air)
        placed.push(key(position))
        terrain.set(key(position), { ...rock, name: item.name })
        if (debit) item.count--
        return { confirmedBy: 'server_block_and_inventory' }
      } } }
  }
  return { at, ctx, n, c, terrain, placed, actors, item }
}

test('the outbound gate step extends the sheltered corridor without covering the gate, path or stair', async () => {
  for (const [dx, dz, side] of [[0, 1, 1], [0, -1, 1], [1, 0, -1], [-1, 0, 1]]) {
    const f = scene({ dx, dz, side })
    const plan = screen(f.ctx.getBlock, f.n)
    assert.equal(plan.wall.length, 6)
    for (let i = 1; i <= 6; i++) {
      const out = await stepNether(f.ctx)
      assert.ok(out.reason.includes(i + '/6'), out.reason)
    }
    assert.equal(await step(f.ctx, f.n, f.at), null)
    assert.equal(f.item.count, COBBLE_KEEP)
    assert.deepEqual(f.placed, plan.wall.map(key))
    for (const p of [...plan.path, f.n.gateMouth]) assert.equal(f.ctx.getBlock(p.x, p.y, p.z), air)
    assert.equal(f.terrain.get(key(f.n.gate)), portal)
  }
})

test('the optional screen yields to threats, unknown cells, a health retreat, low stock and the recorded tunnel', async () => {
  for (const alter of [
    f => { f.n.returning = 'supplies' },
    f => { f.ctx.shared.inventoryUncertain = true },
    f => { f.actors.push({ dimension: 'nether', hostile: true, positionKnown: true, position: f.c(3, 2) }) },
    f => { f.terrain.set(key(f.c(2, -1)), { known: false }) },
    f => { f.terrain.set(key(f.c(2, -1)), { ...air, protected: true }) },
    f => { f.n.fortressTunnel.dug.push(key(f.c(2, -1, 1))) },
    f => { f.item.count-- },
    f => { f.n.arrival.leftAt -= 16000 },
    f => { for (const i of [1, 2]) f.terrain.set(key(f.c(i, 2, -1)), rock) }
  ]) {
    const f = scene()
    alter(f)
    assert.equal(await step(f.ctx, f.n, f.at), null)
    assert.deepEqual(f.placed, [])
  }
})

test('a return with cargo repairs an observed hole from the tunnel before extending the screen', async () => {
  const f = scene()
  const gap = f.c(0, 0, -1)
  f.n.returning = 'secure_pearls'
  f.n.arrival.leftAt -= 60000
  f.ctx.getFeet = () => ({ x: f.n.gateMouth.x + 0.5, y: f.n.gateMouth.y, z: f.n.gateMouth.z + 0.5 })
  f.terrain.set(key(gap), { known: false })
  assert.equal(await step(f.ctx, f.n, f.n.gateMouth), null)
  f.terrain.set(key(gap), air)
  assert.match((await stepNether(f.ctx)).reason, /床の復旧/)
  assert.deepEqual(f.placed, [key(gap)])
  assert.equal(f.n.returning, 'secure_pearls')
})

test('a visible wall without its material debit cannot count as a confirmed placement', async () => {
  const f = scene({ debit: false })
  assert.match((await step(f.ctx, f.n, f.at)).reason, /再確認/)
  assert.equal(await step(f.ctx, f.n, f.at), null)
  assert.equal(f.placed.length, 1)
  assert.equal(f.item.count, COBBLE_KEEP + 6)
})
