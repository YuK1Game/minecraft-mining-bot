'use strict'

// The early arm step and its supply/placement/crafting ports are production
// code. The peer provides explicit recipes and stack/block receipts; this is
// not a live-Realm result or a stub of acquire('wooden_sword').
const test = require('node:test')
const assert = require('node:assert/strict')
const { createDragonSupplies } = require('../src/modes/dragon-supplies')
const { createMineWorld } = require('./helpers/branch-mine-world')
const { attachBootstrapRecipes } = require('./helpers/branch-mine-bootstrap-recipes')

test('the starter arm step makes a received wooden sword from two logs on the surface while a saved mine segment waits', async t => {
  const w = createMineWorld(t)
  w.setFeet({ x: 20.5, y: 70, z: 0.5 })
  w.items.splice(0, w.items.length, { slot: 0, name: 'minecraft:oak_log', count: 2 })
  Object.assign(w.ctx.shared, { waterguardAutoBuild: true, mineArmedEntry: true })
  w.branch.segmentTask = { layer: 'upper', stepId: 'upper:lobby:0', cursor: 0, lobbyOnly: true }
  const before = structuredClone(w.branch), asked = []
  w.ctx.judge = { need: name => { asked.push(name); return () => {} } }
  w.ctx.operations.interactions.placeBlock = request => w.ctx.operations.interactions.placeHouseBlock(request)
  const peer = attachBootstrapRecipes(w)
  const supplies = createDragonSupplies(w.ctx)
  w.ctx.supplies = supplies
  const sword = () => w.items.find(item => item.name === 'minecraft:wooden_sword' && item.count === 1)

  assert.ok(supplies.weapon(), 'the actual early runtime has work before base construction')
  assert.equal(sword(), undefined)
  for (let look = 0; look < 6 && !sword(); look++) {
    await supplies.arm()
    assert.equal(w.feet().y, 70, 'a weapon is made before descending into the unfinished mine')
  }

  assert.ok(sword(), JSON.stringify({ asked, crafted: peer.made, items: w.items }))
  assert.deepEqual(peer.made.map(item => item.name), ['oak_planks', 'crafting_table', 'oak_planks', 'stick', 'wooden_sword'])
  assert.ok(peer.made.every(item => item.feet.y === 70))
  assert.equal(peer.crafting.inventorySnapshot().inventory.find(item => item.name === 'minecraft:wooden_sword')?.count, 1, 'the sword is in the crafting module after its stack response')
  assert.equal(supplies.weapon(), null, 'the received weapon releases the early arm priority')
  assert.equal(w.places.filter(item => item.name === 'minecraft:crafting_table').length, 1)
  assert.deepEqual(w.digs, [], 'the wooden route does not require any cobblestone or iron')
  assert.deepEqual(w.climbs, [])
  assert.deepEqual(w.branch, before, 'the saved mine request, plan and incomplete segment are retained')
  assert.ok(asked.every(name => ['wooden_sword', 'planks', 'stick'].includes(name)), JSON.stringify(asked))
})
