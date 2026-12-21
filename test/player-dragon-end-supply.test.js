'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { runDragonEndStep } = require('../src/modes/dragon-end')
const { spareSword } = require('../src/modes/dragon-end-sword')
const { dragonItemPlan } = require('../src/actions/dragon-item-use')
const { observedScope } = require('../src/movement/server-position-verifier')

function camp () {
  const state = { phase: 'spawned', dimension: 'end', profile: 'player', realm: { id: 5 }, lifecycle: { deathId: 1 },
    connectionId: 'a', startedAt: 'live', health: 7, runtimeEntityId: '1', inventory: { known: true } }
  const items = [
    { slot: 0, name: 'minecraft:water_bucket', count: 1 }, { slot: 1, name: 'minecraft:fishing_rod', count: 1, durabilityRemaining: 32 },
    { slot: 2, name: 'minecraft:iron_pickaxe', count: 1, durabilityRemaining: 12 }
  ]
  const actor = { alive: true, dimension: 'end', entityType: 'minecraft:ender_dragon', position: { x: -30, y: 94, z: 0 }, positionKnown: true, uniqueId: 'boss', runtimeId: '24', kind: 'mob' }
  const actors = [actor], calls = [], record = {}
  let spot = 'end_stone', hunger = 16
  const getBlock = (x, y, z) => {
    const name = x === 31 && y === 63 && z === 0 ? spot : y < 64 ? 'end_stone' : 'air'
    return { name: 'minecraft:' + name, boundingBox: name === 'end_stone' ? 'block' : 'empty', known: true, extra: [], properties: { liquid_depth: 0 } }
  }
  const ctx = {
    getBlock, getFeet: () => ({ x: 30.5, y: 64, z: 0.5 }), shared: {}, memory: {}, cancelled: () => false,
    runtime: {
      mineState: () => state, raw: () => state, inventory: () => ({ known: true, items }),
      host: () => ({ entities: { snapshot: () => actors } }),
      mineConfirmPosition: async (feet, opts) => ({ kind: 'server_position_volume', radius: opts.radius, scope: observedScope(state),
        feet, serverConfirmed: true, requestId: 'ok', receivedAt: Date.now() })
    },
    operations: {
      mining: { preview: () => ({ ready: true }), start: async ([p]) => {
        assert.equal(p.expectedName, 'minecraft:end_stone')
        assert.equal(p.accessPreparation, 'end_expedition')
        assert.deepEqual([p.x, p.y, p.z], [31, 63, 0])
        spot = 'air'; calls.push('dig')
      } },
      food: {
        snapshot: () => ({ hunger }), preview: () => items.some(i => i.name === 'minecraft:cod') ? { ready: true } : { ready: false, code: 'FOOD_NOT_IN_INVENTORY' },
        eat: async () => { items.pop(); hunger = 18; calls.push('eat') }
      },
      inventory: { equip: async slot => ({ slot }) },
      interactions: { useDragonItem: async ({ position, beforeUse }) => {
        if (position) {
          assert.ok(beforeUse())
          calls.push('cast')
          actors.push({ runtimeId: '33', uniqueId: 'hook', alive: true, entityType: 'minecraft:fishing_hook', dimension: 'end',
            position: { x: 31.5, y: 63.9, z: 0.5 }, positionKnown: true, lastEvent: { event: 'fish_hook_hook' } })
        } else {
          calls.push('reel'); actors.pop()
          items.push({ name: 'minecraft:cod', slot: 4, count: 1 })
        }
      } }
    },
    supplies: { waterAt: async (p, opts) => {
      assert.deepEqual(p, { x: 31, y: 62, z: 0 })
      assert.ok(opts.stay); spot = 'water'; items[0].name = 'minecraft:bucket'; calls.push('pour')
      return { done: true }
    } },
    hands: { pick: () => true, walk: async () => false }
  }
  return { ctx, state, items, record, actor, calls, step: () => runDragonEndStep(ctx, record) }
}

test('in the End a player lacking food can create one enclosed water source, confirm a catch, and eat', async () => {
  const f = camp()
  for (let n = 0; n < 4; n++) await f.step()
  assert.deepEqual(f.calls, ['dig', 'pour', 'cast', 'reel', 'eat'])
  assert.equal(f.ctx.operations.food.snapshot().hunger, 18)
  assert.equal(f.record.victory, undefined)
})

test('island recovery cannot break an unknown bank, fish through a threat, or use a stale position', async () => {
  for (const issue of ['unknown', 'enemy', 'life', 'noBucket']) {
    const f = camp(), get = f.ctx.getBlock
    if (issue === 'unknown') f.ctx.getBlock = (x, y, z) => y === 62 ? { known: false } : get(x, y, z)
    if (issue === 'enemy') f.actor.position = { x: 28, y: 70, z: 3 }
    if (issue === 'life') f.ctx.runtime.mineConfirmPosition = async () => { f.state.lifecycle.deathId++; return null }
    if (issue === 'noBucket') f.items.shift()
    await f.step()
    assert.deepEqual(f.calls, [], issue)
  }
})

test('a rod in the End must aim at a confirmed, close water source or reel with no position', () => {
  const f = camp(), position = { x: 31, y: 63, z: 0 }, item = 'minecraft:fishing_rod'
  const plan = p => dragonItemPlan({ item, position: p, slot: 1 }, {
    state: { ...f.state, position: { x: 30.5, y: 65.62, z: 0.5 } },
    inventory: { inventoryKnown: true, inventory: [{ slot: 1, count: 1, stackId: 4, name: item }] },
    raw: { count: 1, stack_id: 4 }, world: { getBlock: (...args) => f.ctx.getBlock(...args) }
  })
  assert.throws(() => plan(position))
  f.ctx.getBlock = () => ({ known: true, name: 'minecraft:water', properties: { liquid_depth: 0 } })
  assert.equal(plan(position).airUse, true)
  assert.equal(plan(null).airUse, true)
  assert.throws(() => plan({ ...position, x: 80 }))
  assert.throws(() => plan({ ...position, x: 30.5 }))
  f.state.dimension = 'nether'
  assert.throws(() => plan(position))
})

test('a worn travelling sword is backed up from carried cobble and a stick only after a real table and inventory change', async () => {
  for (const issue of ['ok', 'enemy', 'noStick', 'healthy', 'interrupted']) {
    const f = camp()
    f.state.health = 20
    f.items.push({ name: 'minecraft:iron_sword', slot: 6, count: 1, durabilityRemaining: issue === 'healthy' ? 44 : 4 },
      { name: 'minecraft:crafting_table', slot: 7, count: 1 }, { name: 'minecraft:cobblestone', slot: 8, count: 64 })
    if (issue === 'enemy') f.actor.position = { x: 28, y: 68, z: 0 }
    if (issue !== 'noStick') f.items.push({ name: 'minecraft:stick', slot: 9, count: 1 })
    f.ctx.supplies.station = async () => { if (issue === 'interrupted') f.state.lifecycle.deathId++; return { x: 31, y: 64, z: 0 } }
    f.ctx.operations.interactions.openCraftingTable = async () => f.calls.push('open')
    f.ctx.operations.crafting = { closeContainer: () => {}, craft: async name => {
      f.calls.push(name)
      f.items.pop()
      f.items.find(i => i.name === 'minecraft:cobblestone').count -= 2
      f.items.push({ name, count: 1, slot: 9, durabilityRemaining: 131 })
    } }
    const answer = await spareSword(f.ctx)
    assert.equal(!!answer, issue === 'ok', issue)
    assert.deepEqual(f.calls, issue === 'ok' ? ['open', 'minecraft:stone_sword'] : [], issue)
  }
})
