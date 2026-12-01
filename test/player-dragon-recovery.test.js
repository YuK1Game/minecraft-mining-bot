'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { recoverDragon } = require('../src/modes/dragon-recovery')

function setup (dimension = 'overworld') {
  const position = { x: 0.5, y: 66.62, z: 0.5 }
  const raw = { dimension, position, health: 20, inventory: { known: true, items: [] } }
  const pos = { x: 1, y: 65, z: 0 }, calls = [], actors = []
  const record = { stage: 'end', early: { reserveReady: true }, stronghold: { outpostChest: pos }, recovery: { dimension: 'end', position: { ...position }, at: Date.now(), repeated: false } }
  const ctx = {
    runtime: { raw: () => raw, host: () => ({ entities: { snapshot: () => actors } }) },
    getBlock: (x, y, z) => Math.abs(x) > 4 || Math.abs(z) > 4 ? { known: false } : { known: true, name: y < 65 ? 'minecraft:end_stone' : 'minecraft:air', boundingBox: y < 65 ? 'block' : 'empty' },
    getFeet: () => ({ ...position, y: 65 }), hands: { walk: async p => calls.push(['walk', p]) },
    supplies: { reserve: async (p, options) => { calls.push(['reserve', options]); return { done: true } } },
    shared: {}, cancelled: () => false
  }
  return { ctx, record, raw, calls, actors }
}

test('withdraw at respawn outpost, never walk to same XYZ in the wrong world; skip last reserve on repeated death', async () => {
  const { ctx, record, calls } = setup()
  await recoverDragon(ctx, record)
  assert.equal(calls[0][0], 'reserve')
  assert.equal(calls[0][1].kit, 'end')
  assert.equal(record.recovery, null)
  assert.equal(record.lootRecovery.dimension, 'end')
  assert.equal((await recoverDragon(ctx, record)).done, true)
  assert.equal(calls.length, 1)
  record.recovery = { repeated: true, dimension: 'end', at: Date.now() }
  await recoverDragon(ctx, record)
  assert.equal(calls.at(-1)[1].keepReserve, true)
})

test('near a safe death drop, normal pickup requires an actual inventory increase; skip hazardous ground and nearby enemies', async () => {
  const { ctx, record, calls, raw, actors } = setup('end')
  const drop = { kind: 'item', dimension: 'end', name: 'minecraft:diamond_sword', count: 1, uniqueId: '12', alive: true, positionKnown: true, position: { x: 2.2, y: 65, z: 0.5 } }
  actors.push(drop)
  await recoverDragon(ctx, record)
  assert.equal(calls[0][0], 'walk')
  assert.equal(record.lootRecovery.pending.before, 0)
  actors.pop()
  assert.match((await recoverDragon(ctx, record)).reason, /待っています/)
  raw.inventory.items.push({ name: drop.name, count: 1 })
  assert.match((await recoverDragon(ctx, record)).reason, /確認しました/)
  assert.equal(calls.length, 1)
  record.lootRecovery = { dimension: 'end', position: raw.position, at: Date.now() }
  actors.push(drop, { dimension: 'end', hostile: true, alive: true, positionKnown: true, position: raw.position })
  await recoverDragon(ctx, record)
  assert.equal(record.lootRecovery, null)
  assert.equal(calls.length, 1)
  actors.pop()
  record.lootRecovery = { dimension: 'end', position: raw.position, at: Date.now(), cause: 'death.attack.outOfWorld' }
  await recoverDragon(ctx, record)
  assert.equal(calls.length, 1)
})

// Live 2026-11-30 17:01-17:05 JST: 17.7 m from the drops the long trip "arrived" where the Bot stood, 30 times a
// minute, and the drops were gone after five minutes.
test('inside the long trip\'s arrival distance the last metres to the death site are walked, not travelled', async () => {
  const { ctx, record, raw, calls } = setup('overworld')
  record.recovery = null
  record.lootRecovery = { position: { x: 15.5, y: 66.62, z: 9.5 }, dimension: 'overworld', at: Date.now(), cause: 'mob' }
  let trips = 0
  ctx.travelTo = async () => { trips++ }
  ctx.hands.walk = async p => { calls.push(['walk', p]); raw.position.x = p.x; raw.position.z = p.z; return true }
  const out = await recoverDragon(ctx, record)
  assert.equal(trips, 0, '17.5 m away: the trip would arrive at once')
  assert.deepEqual(calls[0], ['walk', { x: 15.5, y: 65, z: 9.5 }])
  assert.match(out.reason, /落とし物を拾いに/)
})

// Live 2026-12-01 18:40:18-18:40:24 JST: respawned at the bed 19 m from the drops, three looks two seconds apart used
// the three tries from indoors, and a full set of iron armour was left to vanish.
test('a death site that cannot be closed in on is given up after three tries, twenty seconds apart; the way begins by leaving the home', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1e12 })
  const { ctx, record } = setup('overworld')
  record.recovery = null
  record.lootRecovery = { position: { x: 15.5, y: 66.62, z: 9.5 }, dimension: 'overworld', at: Date.now(), cause: 'mob' }
  ctx.travelTo = async () => {}
  const order = []
  ctx.leaveHome = async () => { order.push('leave'); return true }
  ctx.hands.walk = async () => { order.push('walk'); return false }
  for (let look = 0; look < 5; look++) { assert.equal((await recoverDragon(ctx, record)).done, false, `look ${look}`); t.mock.timers.tick(2000) }
  assert.equal(record.lootRecovery.closeMisses, 1, 'five looks in ten seconds are one try')
  assert.deepEqual(order.slice(0, 2), ['leave', 'walk'])
  t.mock.timers.tick(20000)
  assert.equal((await recoverDragon(ctx, record)).done, false)
  t.mock.timers.tick(20000)
  assert.equal((await recoverDragon(ctx, record)).done, true)
  assert.equal(record.lootRecovery, null)
})

test('while the home cannot be left the walk to the death site is not tried from indoors', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1e12 })
  const { ctx, record } = setup('overworld')
  record.recovery = null
  record.lootRecovery = { position: { x: 15.5, y: 66.62, z: 9.5 }, dimension: 'overworld', at: Date.now(), cause: 'mob' }
  ctx.travelTo = async () => {}
  let walks = 0
  ctx.leaveHome = async () => false
  ctx.hands.walk = async () => { walks++; return true }
  assert.equal((await recoverDragon(ctx, record)).done, false)
  assert.equal(walks, 0)
})

