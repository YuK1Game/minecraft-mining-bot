'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { createDragonSupplies } = require('../src/modes/dragon-supplies')

function fixture () {
  const gate = { x: 3, y: 95, z: 12 }
  const items = [['diamond_pickaxe', 1], ['diamond_sword', 1], ['flint_and_steel', 1], ['cooked_beef', 12], ['cobblestone', 64]]
    .map(([name, count], slot) => ({ name: 'minecraft:' + name, slot, count, durabilityKnown: true, durabilityRemaining: slot === 0 ? 1337 : 60 }))
  const armor = { known: true, offhand: { name: 'minecraft:shield' },
    worn: ['diamond_helmet', 'diamond_chestplate', 'diamond_leggings', 'golden_boots'].map(name => ({ name: 'minecraft:' + name })) }
  const raw = { dimension: 'overworld', health: 19 }
  const ctx = {
    shared: { expeditionStarterOnly: true }, memory: { stage: 'nether', early: { reserveReady: true, outfitted: true }, nether: { homeGate: gate } },
    getBlock: (x, y, z) => x === gate.x && y === gate.y && z === gate.z ? { known: true, name: 'minecraft:portal' } : { known: false },
    getFeet: () => ({ x: 4.5, y: 95, z: 14.5 }), cancelled: () => false, operations: { perception: { entities: () => [] } }, log: () => {}, judge: { need: () => {} },
    runtime: { raw: () => raw, inventory: () => ({ known: true, items }), armor: () => armor }
  }
  return { ctx, items, raw, armor }
}

test('a fully armoured first scout can secure the landing before seeking a bow, without committing a hunting kit', async () => {
  const { ctx } = fixture()
  const out = await createDragonSupplies(ctx).prepare('nether')
  assert.equal(out.done, true, out.reason)
  assert.match(out.reason, /偵察/)
  assert.equal(ctx.shared.netherKitCommit, undefined)
})

test('the scout exception ends after crossing and requires a received portal and the defensive kit', () => {
  const probeKit = require('../src/modes/nether/probe-kit').probeKit
  for (const change of [
    f => { f.ctx.memory.nether.roundTrip = true }, f => { f.ctx.memory.nether.gate = { x: 1, y: 51, z: 5 } },
    f => { f.ctx.getBlock = () => ({ known: false }) }, f => { f.ctx.getBlock = () => ({ known: true, name: 'minecraft:air' }) },
    f => { f.raw.health = 12 }, f => { f.raw.dimension = 'nether' }, f => { f.armor.known = false },
    f => { f.armor.worn.pop() }, f => { f.armor.offhand = null }, f => { f.items[2].count = 0 },
    f => { f.items[3].count = 11 }, f => { f.items[4].count = 63 }, f => { f.ctx.shared.inventoryUncertain = true }
  ]) {
    const f = fixture()
    assert.equal(probeKit(f.ctx)?.ready, true)
    change(f)
    assert.notEqual(probeKit(f.ctx)?.ready, true, change.toString())
  }
})

test('a scout short of meals has a food order before leaving', () => {
  const f = fixture()
  f.items[3].count = 11
  assert.deepEqual(require('../src/modes/nether/probe-kit').probeKit(f.ctx), { ready: false, meals: 16 })
})

test('the hunting trip after the probe still seeks string and keeps the ordinary bow deadline', async () => {
  const { ctx } = fixture()
  const supplies = createDragonSupplies(ctx)
  assert.equal((await supplies.prepare('nether')).done, true)
  ctx.memory.nether.gate = { x: 1, y: 51, z: 5 }
  ctx.memory.nether.roundTrip = true
  const hunt = await supplies.prepare('nether')
  assert.equal(hunt.done, false)
  assert.match(hunt.reason, /bow/)
  assert.ok(ctx.shared.netherTopUp['optional:bow'])
})
