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

function searched () {
  const f = fixture()
  const { ctx, items } = f
  Object.assign(ctx.memory.nether, { gate: { x: 8, y: 96, z: 5 }, roundTrip: true, sheltered: true })
  ctx.memory.early.supplySearch = { 'string:roam': 4 }
  ctx.shared.worldTime = { source: 'server_set_time', ticks: 5600 }
  items[3].count = 17
  return f
}

test('after scouting, a well protected daylight expedition stops widening an empty string search', async () => {
  const { ctx } = searched(), lines = []
  ctx.log = line => lines.push(line)
  const result = await createDragonSupplies(ctx).prepare('nether')
  assert.equal(result.done, true, result.reason)
  assert.ok(lines.some(line => line.includes('糸')))
  assert.ok(ctx.shared.netherKitCommit)
})

test('the limit given by day holds at dusk and by night: no wide sweep begins then', () => {
  const { stopWidening } = require('../src/modes/nether/gate-supply'), none = () => 0
  for (const ticks of [5600, 11400, 14200]) {
    const f = searched()
    f.ctx.shared.worldTime.ticks = ticks
    assert.equal(stopWidening(f.ctx, none, none), true, String(ticks))
  }
})

test('the limit never turns away a source, unprotected player or End loadout', () => {
  const { stopWidening } = require('../src/modes/nether/gate-supply')
  const none = () => 0
  for (const change of [
    f => { delete f.ctx.shared.worldTime },
    f => { f.armor.offhand = null }, f => { f.armor.worn.pop() },
    f => { f.ctx.memory.early.supplySearch['string:roam'] = 3 },
    f => { f.ctx.memory.stage = 'end' },
    f => { f.ctx.operations.perception.entities = () => [{ entityType: 'minecraft:spider', position: { x: 3, y: 96, z: 5 }, runtimeId: '5' }] },
    f => { f.ctx.operations.perception.entities = () => [{ kind: 'item', name: 'minecraft:string', position: { x: 3, y: 96, z: 5 } }] },
    f => { f.ctx.getBlock = () => ({ known: true, name: 'minecraft:web' }) }
  ]) {
    const f = searched()
    assert.equal(stopWidening(f.ctx, none, none), true)
    change(f)
    assert.equal(stopWidening(f.ctx, none, none), false, change.toString())
  }
  assert.equal(stopWidening(searched().ctx, none, name => name === 'string' ? 3 : 0), false)
})
