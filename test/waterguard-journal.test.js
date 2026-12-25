'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { journal } = require('../src/modes/house/waterguard-journal')
const model = require('../src/modes/house/waterguard-blueprint')
const { waterguardWorld, received } = require('./helpers/waterguard-world')

function fixture () {
  const world = waterguardWorld(), prepared = model.plan(world.origin), state = {}, durable = []
  const step = prepared.placements.find(step => step.component === 'floor')
  world.set(step.position, received('air'))
  const inv = { known: true, items: [{ slot: 0, name: step.nativeItem, count: 6 }] }
  const raw = { profile: 'test', realm: { id: 'one' }, dimension: 'overworld', connectionId: 'one', runtimeEntityId: '1', lifecycle: { deathId: 0 } }
  const ctx = { shared: {}, getBlock: world.getBlock, getInventory: () => inv, runtime: { inventory: () => inv, raw: () => raw },
    cancelled: () => false, saveMine: async () => { durable.push(structuredClone(state)); return true } }
  return { ctx, state, world, prepared, step, inv, raw, durable, log: journal(ctx, state, prepared),
    info: { action: 'place', stepId: step.id, position: step.position, item: step.nativeItem } }
}

test('unknown guarded pack or one missing raw main slot cannot create a construction intent', async () => {
  const f = fixture()
  f.ctx.getInventory = () => null
  assert.equal(await f.log.beforeAction(f.info), false)
  assert.equal(f.state.pending, undefined)
  f.ctx.getInventory = () => f.inv
  f.ctx.runtime.mainSlot = () => null
  assert.equal(await f.log.beforeAction(f.info), false)
  assert.equal(f.durable.length, 0)
})

test('same-connection unknown outcome blocks resend until both actual block and consumption agree', async () => {
  const f = fixture()
  assert.equal(await f.log.beforeAction(f.info), true)
  assert.equal(f.durable.at(-1).pending.stepId, f.step.id)
  assert.equal(await f.log.reconcile(), false, 'received air does not reject an already queued transaction')
  assert.equal(await f.log.beforeAction(f.info), false)
  const cell = f.step.expectedCells[0]
  f.world.set(cell.position, received(cell.nativeItem, model.propertiesFor(cell)))
  assert.equal(await f.log.reconcile(), false, 'a matching block alone is not the missing item receipt')
  f.inv.items[0].count--
  assert.equal(await f.log.reconcile(), true)
  assert.equal(f.state.pending, undefined)
  assert.equal(f.state.lastReceipt.reconciled, true)
})

test('a timeout can release an observed footprint but cannot claim ownership without item consumption', async () => {
  const f = fixture()
  let clock = 10000
  f.ctx.now = () => clock
  assert.equal(await f.log.beforeAction(f.info), true)
  const cell = f.step.expectedCells[0]
  f.world.set(cell.position, received(cell.nativeItem, model.propertiesFor(cell)))
  clock += 21000
  assert.equal(await f.log.reconcile(), true)
  assert.equal(f.state.lastReceipt.revalidated, true)
  assert.equal(f.state.lastReceipt.placed, undefined)
  assert.equal(f.state.lastReceipt.serverConfirmed, undefined)
  assert.equal(f.inv.items[0].count, 6)
})

test('reconnect reobserves an unsent empty footprint without fabricating a placement receipt', async () => {
  const f = fixture()
  f.ctx.saveMine = async () => false
  assert.equal(await f.log.beforeAction(f.info), false)
  assert.ok(f.state.pending)
  f.ctx.saveMine = async () => true
  f.raw.connectionId = 'two'
  f.world.set(f.step.position, { known: false })
  assert.equal(await f.log.reconcile(), false)
  f.world.set(f.step.position, received('air'))
  assert.equal(await f.log.reconcile(), true)
  assert.equal(f.state.lastReceipt.revalidated, true)
  assert.equal(f.state.lastReceipt.serverConfirmed, undefined)
  assert.equal(f.inv.items[0].count, 6)
})

test('stopping during the durable intent save cannot authorize the interaction', async () => {
  const f = fixture()
  let stopped = false
  f.ctx.cancelled = () => stopped
  f.ctx.saveMine = async () => { stopped = true; return true }
  assert.equal(await f.log.beforeAction(f.info), false)
  assert.ok(f.state.pending)
})
