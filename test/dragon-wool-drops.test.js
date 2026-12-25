'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { collect } = require('../src/modes/dragon-supply-gather')
const { createDigWorld } = require('./helpers/dig-world')
const { bestWool } = require('../src/modes/house/house-needs')

function scene () {
  const w = createDigWorld({ x0: 0, z0: 0, feet: { x: 0.5, y: 64, z: 0.5 }, rows: {}, legend: {} },
    { outside: (x, y, z) => y < 64 ? 'stone' : 'air', items: [{ slot: 0, name: 'minecraft:white_wool', count: 2 }] })
  const drop = (name, x) => ({ name, kind: 'item', dimension: 'overworld', positionKnown: true, alive: true, position: { x, y: 64.125, z: 0.5 } })
  const actors = [drop('minecraft:black_wool', 2.5), drop('minecraft:white_wool', 4.5),
    { entityType: 'minecraft:sheep', alive: true, position: { x: 1, y: 65, z: 0.5 }, runtimeId: 'sheep' }]
  let hunted = false
  w.ctx.operations.perception.entities = () => actors
  w.ctx.operations.combat = { hunt: async () => { hunted = true } }
  w.ctx.sleep = async () => {}
  return { w, actors, hunted: () => hunted }
}

test('retrieve the third matching wool drop before hunting a different sheep', async () => {
  const { w, hunted } = scene()
  const walk = w.ctx.hands.walk, inventory = w.ctx.runtime.inventory
  let picked = false
  w.ctx.hands.walk = async to => {
    assert.equal(to.x, 4.5)
    picked = await walk(to)
    return picked
  }
  w.ctx.runtime.inventory = () => picked ? { known: true, items: [{ name: 'minecraft:white_wool', count: 3 }] } : inventory()
  await collect(w.ctx, 'wool')
  assert.equal(hunted(), false)
  assert.equal(bestWool(w.ctx.runtime.inventory().items), 3)
})

test('disappeared wool is no pickup and colours are never added together', async () => {
  const { w, actors } = scene()
  w.ctx.hands.walk = async () => { actors.length = 0; return true }
  const picked = await require('../src/modes/supply-drops').pickUpSupply(w.ctx, 'white_wool')
  assert.equal(picked, false)
  assert.equal(bestWool([...w.ctx.runtime.inventory().items, { name: 'minecraft:black_wool', count: 1 }]), 2)
})

test('the unbuilt bed takes nearby sheep only in daylight and only up to one matching set', async () => {
  const { w, actors, hunted } = scene()
  const { ctx } = w
  const gather = require('../src/modes/wool-stock').starterWool
  ctx.shared.expeditionStarterOnly = true
  ctx.memory.early.waterguard = { stage: 'B1', origin: { x: 0, y: 64, z: 0 }, starter: { ready: false } }
  actors.splice(0, 2)
  let time = 11000
  ctx.runtime.travel = () => ({ travelClock: () => ({ time, source: 'server_sync_world_clocks' }) })
  assert.equal(await gather(ctx), null)
  time = 4000
  actors[0].position.x = 100
  assert.equal(await gather(ctx), null)
  actors[0].position.x = 1
  assert.equal(hunted(), false)
  assert.equal((await gather(ctx)).phase, 'working')
  assert.equal(hunted(), true)
  ctx.runtime.inventory = () => ({ known: true, items: [{ name: 'minecraft:white_wool', count: 3 }] })
  assert.equal(await gather(ctx), null)
})
