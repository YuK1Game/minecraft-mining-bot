'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { createDragonSupplies } = require('../src/modes/dragon-supplies')
const { createStoragePorts } = require('../src/modes/player-storage-ports')

function materials (stocks) {
  let at = 1e9
  const items = Object.entries(stocks).map(([name, count], slot) => ({ name: 'minecraft:' + name, slot, count }))
  const bag = () => ({ known: true, items: items.filter(i => i.count > 0) })
  const calls = []
  const ctx = {
    memory: { early: {} }, shared: {}, cancelled: () => false, now: () => at, sleep: async ms => { at += ms },
    getFeet: () => ({ x: 0.5, y: 65, z: 0.5 }),
    getBlock: (x, y, z) => ({ known: true, runtimeId: 2, name: y < 65 ? 'minecraft:stone'
      : x === 1 && z === 0 && y === 65 ? 'minecraft:crafting_table' : 'minecraft:air',
    boundingBox: y < 65 || x === 1 && z === 0 && y === 65 ? 'block' : 'empty' }),
    runtime: { inventory: bag, raw: () => ({ dimension: 'overworld' }) },
    hands: { approach: async () => true, walk: async () => true },
    operations: {
      perception: { entities: () => [] }, interactions: { openCraftingTable: async () => { calls.push('open') } },
      crafting: {
        closeContainer: () => {},
        craft: async (name, { times }) => {
          calls.push(times)
          for (const key of ['flint', 'stick', 'feather']) items.find(i => i.name === 'minecraft:' + key).count -= times
          const out = items.find(i => i.name === name)
          if (out) out.count += times * 4
          else items.push({ name, count: times * 4, slot: items.length })
          return { phase: 'completed', output: { name, count: times * 4 } }
        }
      }
    }
  }
  return { ctx, calls, items }
}

test('the End refit can collect a short supply of loose gravel before sifting the last piece', async () => {
  const { ctx, items } = materials({ diamond_sword: 1, arrow: 40, gravel: 1, feather: 1, stick: 6 })
  ctx.memory.stage = 'stronghold'
  ctx.memory.stronghold = {}
  ctx.shared.expeditionStarterOnly = true
  ctx.shared.worldClocks = { overworld: { name: 'minecraft:overworld', source: 'server_sync_world_clocks', time: 4800 } }
  ctx.runtime.raw = () => ({ dimension: 'overworld', health: 20 })
  ctx.runtime.hostiles = () => []
  const gravel = items.find(i => i.name === 'minecraft:gravel')
  const read = ctx.getBlock
  let taken = false, attempts = 0, unsafe = null, placements = 0
  ctx.getBlock = (x, y, z) => {
    if (x === -2 && y === 65 && z === 0 && unsafe) return unsafe
    if (x === -1 && y === 65 && z === 0 && !taken) return { known: true, name: 'minecraft:gravel', runtimeId: 8, boundingBox: 'block' }
    return read(x, y, z)
  }
  ctx.hands.canMine = () => true
  ctx.operations.interactions.placeBlock = async () => { placements++ }
  ctx.hands.mine = async p => {
    assert.deepEqual([p.x, p.y, p.z, p.expectedName, p.expectedRuntimeId], [-1, 65, 0, 'minecraft:gravel', 8])
    attempts++
    if (attempts === 1) { taken = true; gravel.count++ }
    return true
  }
  ctx.walk = ctx.hands.walk = async () => assert.fail('should not leave the gravel source')
  const api = createDragonSupplies(ctx)
  const before = await api.acquire('arrow', 96)
  assert.equal(before.done, false)
  assert.equal(attempts, 1)
  assert.equal(placements, 0, 'do not consume the last gravel while another dry source is in reach')
  assert.equal(gravel.count, 2)
  assert.equal(items.find(i => i.name === 'minecraft:arrow').count, 40)
  taken = false
  const held = name => items.find(i => i.name === 'minecraft:' + name)?.count ?? 0
  const pick = () => require('../src/modes/stronghold/arrow-feathers').nearbyGravel(ctx, held, 12)
  for (const b of [{ known: false }, { known: true, name: 'minecraft:water' }, { known: true, name: 'minecraft:lava' }]) {
    unsafe = b
    assert.equal(pick(), null)
  }
  unsafe = null
  assert.ok(pick())
  gravel.count = 4
  assert.equal(pick(), null)
  gravel.count = 2
  ctx.memory.stronghold.departed = true
  assert.equal(pick(), null)
  ctx.memory.stronghold.departed = false
  ctx.runtime.hostiles = () => null
  assert.equal(pick(), null)
  ctx.runtime.hostiles = () => []
  const after = await api.acquire('arrow', 96)
  assert.equal(after.done, false)
  assert.equal(attempts, 2)
  assert.equal(gravel.count, 2, 'a dig cannot add stock without an inventory receipt')
  assert.equal(pick(), null, 'a failed extra dig yields back to sifting')
})

test('during the End refit a nearby flock is used before walking off to find gravel for a single arrow recipe', async () => {
  const f = materials({ diamond_sword: 1, arrow: 37, flint: 0, feather: 2, stick: 5 })
  const { ctx } = f
  ctx.memory.stage = 'stronghold'
  ctx.memory.stronghold = {}
  ctx.shared.expeditionStarterOnly = true
  ctx.shared.worldClocks = { overworld: { name: 'minecraft:overworld', source: 'server_sync_world_clocks', time: 4100 } }
  ctx.runtime.raw = () => ({ dimension: 'overworld', health: 20 })
  ctx.runtime.hostiles = () => []
  const bird = { kind: 'animal', dimension: 'overworld', entityType: 'minecraft:chicken',
    positionKnown: true, position: { x: 0.5, y: 65, z: 1.5 }, alive: true, runtimeId: 'a' }
  ctx.operations.perception.entities = () => [{ ...bird, baby: true, runtimeId: 'b' }, bird]
  const hunts = []
  ctx.operations.combat = { hunt: async id => { hunts.push(id) } }
  const result = await createDragonSupplies(ctx).acquire('arrow', 128)
  assert.deepEqual(hunts, ['a'])
  assert.equal(result.done, false)
  assert.equal(f.items.find(i => i.name === 'minecraft:feather').count, 2, 'a hunt alone is not a pickup')
  assert.equal(f.items.find(i => i.name === 'minecraft:arrow').count, 37)
})

test('an arrow order with a feather already held still collects a second drop before leaving for flint', async () => {
  const { ctx, items } = materials({ arrow: 37, feather: 1, stick: 3 })
  ctx.memory.stage = 'stronghold'
  ctx.memory.stronghold = {}
  ctx.shared.expeditionStarterOnly = true
  ctx.runtime.hostiles = () => []
  const drop = { kind: 'item', name: 'minecraft:feather', dimension: 'overworld', positionKnown: true,
    position: { x: 0.5, y: 65.12, z: 3.5 }, alive: true, count: 2 }
  ctx.operations.perception.entities = () => [drop]
  ctx.hands.walk = async p => {
    assert.equal(p.z, 3.5)
    items[1].count += 2
    return true
  }
  const out = await createDragonSupplies(ctx).acquire('arrow', 128)
  assert.equal(out.done, false)
  assert.equal(items[0].count, 37)
  assert.equal(items[1].count, 3)
})

test('arrow preparation reports the material in use without claiming a crafted batch', () => {
  const { arrowActivity } = require('../src/modes/stronghold/arrow-feathers')
  const bag = { arrow: 51, stick: 1 }
  const line = () => arrowActivity(name => bag[name] ?? 0)
  assert.match(line(), /ニワトリ.*矢51本/)
  bag.feather = 1
  assert.match(line(), /砂利を探して/)
  bag.gravel = 1
  assert.match(line(), /掘り直して/)
  bag.flint = 1
  assert.match(line(), /作業台.*矢51本/)
})

test('a bird one block below is judged at the combat aim point, and a successful short walk alone never counts as in range', async () => {
  const { collect } = require('../src/modes/dragon-supply-gather')
  const { ctx } = materials({ diamond_sword: 1, arrow: 37, stick: 2 })
  const bird = { entityType: 'minecraft:chicken', runtimeId: 'lower', positionKnown: true, alive: true,
    dimension: 'overworld', position: { x: 1.9, y: 64, z: 0.5 } }
  ctx.operations.perception.entities = () => [bird]
  const hunts = []
  ctx.operations.combat = { hunt: async id => { hunts.push(id) } }
  await collect(ctx, 'feather', { localOnly: true })
  assert.deepEqual(hunts, ['lower'])
  bird.runtimeId = 'deeper'
  bird.position.y = 63
  for (let i = 0; i < 4; i++) await collect(ctx, 'feather', { localOnly: true })
  assert.deepEqual(hunts, ['lower'])
  assert.ok(require('../src/modes/supply-mob-rest').mobRest(ctx.shared, { now: ctx.now }).resting('deeper'))
})

test('a failed short walk can make one daylight trip to the flock, ending on loss of its observed target', async () => {
  const { collect } = require('../src/modes/dragon-supply-gather')
  const { ctx } = materials({ diamond_sword: 1, arrow: 37, stick: 2 })
  ctx.shared.expeditionStarterOnly = true
  ctx.shared.playerHouse = { origin: { x: -30, y: 64, z: 10 } }
  ctx.memory.stage = 'stronghold'
  ctx.memory.stronghold = {}
  ctx.runtime.raw = () => ({ dimension: 'overworld', health: 20 })
  ctx.runtime.hostiles = () => []
  const chicken = { entityType: 'minecraft:chicken', runtimeId: 'bird', positionKnown: true,
    alive: true, dimension: 'overworld', position: { x: 30.5, y: 65, z: 1.5 } }
  ctx.shared.worldClocks = { overworld: { name: 'minecraft:overworld', source: 'server_sync_world_clocks', time: 6000 } }
  ctx.operations.perception.entities = () => [chicken]
  ctx.operations.quarry = { travelStatus: () => ({ busy: false }) }
  ctx.hands.approach = async () => false
  const trips = []
  ctx.travelTo = async ({ destination }, { until }) => {
    trips.push(destination)
    assert.equal(until(), false)
    chicken.alive = false
    assert.equal(until(), true)
    chicken.alive = true
  }
  await collect(ctx, 'feather')
  await collect(ctx, 'feather')
  assert.deepEqual(trips, [{ x: 30, z: 1 }])
  chicken.runtimeId = 'new'
  ctx.shared.worldClocks.overworld.time = 13800
  await collect(ctx, 'feather')
  assert.equal(trips.length, 1)
})

test('a local feather hunt yields to a held recipe, inventory uncertainty, dusk and repeated misses', () => {
  const { nearbyChicken } = require('../src/modes/stronghold/arrow-feathers')
  const f = materials({ diamond_sword: 1, arrow: 25, flint: 0, feather: 3, stick: 4 })
  const { ctx, items } = f
  ctx.memory.stage = 'stronghold'
  ctx.shared.expeditionStarterOnly = true
  ctx.runtime.raw = () => ({ health: 20, dimension: 'overworld' })
  ctx.runtime.hostiles = () => []
  const bird = { dimension: 'overworld', entityType: 'minecraft:chicken', runtimeId: 'bird', alive: true,
    positionKnown: true, position: { x: 17, y: 65, z: 4 } }
  ctx.operations.perception.entities = () => [bird]
  const pick = () => nearbyChicken(ctx, name => items.find(i => i.name === 'minecraft:' + name)?.count ?? 0, 15)
  assert.equal(pick(), null)
  ctx.shared.worldClocks = { overworld: { name: 'minecraft:overworld', source: 'server_sync_world_clocks', time: 11000 } }
  assert.equal(pick(), null)
  ctx.shared.worldClocks.overworld.time = 3500
  const inv = ctx.runtime.inventory
  ctx.runtime.inventory = () => ({ ...inv(), uncertain: true })
  assert.equal(pick(), null)
  ctx.runtime.inventory = inv
  bird.owned = true
  assert.equal(pick(), null)
  bird.owned = false
  items[2].count = 1
  assert.equal(pick(), null)
  items[2].count = 0
  assert.equal(pick(), 'bird')
  ctx.sleep(31000)
  assert.equal(pick(), null)
  items[3].count++
  assert.equal(pick(), 'bird')
})

test('acquire arrows crafts the available complete recipes in one table visit, capped at the requested amount and one stack', async () => {
  for (const [held, target, flint, expected] of [[0, 16, 6, 4], [0, 128, 22, 16], [13, 128, 3, 3], [59, 128, 9, 1], [5, 10, 9, 2]]) {
    const { ctx, calls, items } = materials({ arrow: held, flint, stick: 32, feather: 19 })
    const out = await createDragonSupplies(ctx).acquire('arrow', target)
    assert.deepEqual(calls, ['open', expected])
    assert.equal(out.done, held + 4 * expected >= target)
    assert.equal(items[0].count, held + 4 * expected)
    assert.equal(items[1].count, flint - expected)
  }
})

test('a partial arrow update cannot confirm the whole reported table output', async () => {
  const w = materials({ arrow: 1, flint: 3, stick: 3, feather: 3 })
  w.ctx.operations.crafting.craft = async name => {
    w.items[0].count += 4
    return { phase: 'completed', output: { name, count: 12 } }
  }
  const ports = createStoragePorts({ ...w.ctx, getInventory: w.ctx.runtime.inventory })
  assert.equal(await ports.craftAtTable({ x: 1, y: 65, z: 0 }, 'minecraft:arrow', 3), false)
})

test('a crowded supply run stacks the needed sticks before looking for flint, without spending protected wood', async () => {
  for (const issue of ['none', 'reserved', 'noOutputStack', 'unknown', 'alreadyEnough']) {
    const w = materials({ arrow: 20, stick: issue === 'alreadyEnough' ? 32 : 4, feather: 20, oak_planks: 2, oak_log: 1, crafting_table: 1 })
    const { ctx, calls, items } = w
    while (items.length < 36) items.push({ name: 'minecraft:potion', count: 1, slot: items.length })
    if (issue === 'reserved') ctx.memory.early.waterguard = { carry: { keep: { oak_planks: 2 } } }
    const crafting = ctx.operations.crafting
    crafting.openInventory = async () => { calls.push('open') }
    crafting.preview = (name, options) => ({ ready: issue !== 'unknown', destination: issue === 'noOutputStack' ? 3 : 1,
      output: { name, count: 4 * options.times }, materials: [{ slot: 3, name: 'minecraft:oak_planks', count: 2 }] })
    crafting.craft = async (name, { times }) => { calls.push([name, times]); items[3].count -= 2; items[1].count += 4 }
    const { stickBatch } = require('../src/modes/dragon-supply-recipes')
    const batch = stickBatch(ctx, ctx.runtime.inventory(), 128)
    assert.equal(batch, issue === 'none' ? 1 : 0, issue)
    if (issue !== 'none') continue
    const out = await createDragonSupplies(ctx).acquire('arrow', 128)
    assert.equal(out.done, false)
    assert.deepEqual(calls, ['open', ['minecraft:stick', 1]])
    assert.equal(ctx.runtime.inventory().items.length, 35)
    assert.equal(items[1].count, 8)
    assert.equal(items[0].count, 20)
  }
})
