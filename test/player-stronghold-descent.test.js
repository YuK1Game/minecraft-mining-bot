'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { createDragonStronghold } = require('../src/modes/dragon-stronghold')
const { createDragonSupplies } = require('../src/modes/dragon-supplies')

function fixture () {
  const raw = { phase: 'spawned', profile: 'test', realm: { id: 'r' }, dimension: 'overworld', health: 20,
    connectionId: 'c', runtimeEntityId: '51', startedAt: 'a', lifecycle: { deathId: 1 }, gameRules: { keepinventory: true } }
  const memory = { stage: 'stronghold', stronghold: { kitReady: true, departed: true, triangulated: true, destination: { x: 1000, z: 600 } },
    early: { waterguard: { carry: { keep: { cobblestone: 95 } } } } }
  const items = ['ender_eye', 'oak_planks', 'stick', 'iron_pickaxe', 'crafting_table', 'cobblestone', 'cobblestone', 'cooked_cod']
    .map((name, slot) => ({ name: 'minecraft:' + name, slot, count: [13, 2, 1, 1, 1, 64, 47, 16][slot] }))
  items[3].durabilityRemaining = 96
  const bag = { known: true, items }
  const feet = { x: 988.5, y: 65, z: 579.5 }
  const calls = []
  let time = 10000
  const ctx = { memory, shared: { dragonSurfaceTrip: true, playerHouse: { origin: { x: 0, y: 64, z: 0 } } },
    now: () => time, sleep: async ms => { time += ms }, cancelled: () => false, getFeet: () => feet,
    where: () => ({ ...feet, y: feet.y + 1.62 }),
    getBlock: (x, y, z) => {
      const name = y < 65 ? 'stone' : x === 989 && z === 579 && y === 65 ? 'crafting_table' : 'air'
      return { known: true, name: 'minecraft:' + name, boundingBox: name === 'air' ? 'empty' : 'block' }
    },
    runtime: { inventory: () => bag, mineState: () => raw, raw: () => raw, hostiles: () => [] },
    operations: {
      quarry: { travelStatus: () => ({ busy: false }) }, food: { snapshot: () => ({ hunger: 20 }) }, perception: { entities: () => [] },
      interactions: { openCraftingTable: async () => calls.push('open') },
      crafting: {
        openInventory: async () => calls.push('inventory'), closeContainer: () => {},
        craft: async name => {
          calls.push(name)
          if (name === 'minecraft:stick') { items[1].count -= 2; items[2].count += 4 }
          if (name === 'minecraft:stone_pickaxe') { items[2].count -= 2; items[5].count -= 3; items.push({ name, count: 1, slot: 8 }) }
        }
      }
    },
    hands: { walk: async () => false, approach: async () => false }, travelTo: async () => calls.push('trip') }
  ctx.supplies = createDragonSupplies(ctx)
  const dragon = createDragonStronghold(ctx)
  return { ctx, bag, calls, items, raw, feet, step: () => dragon.step(memory) }
}

test('before descending, the last worn iron pick is backed up with local sticks and a stone pick without taking another trip', async () => {
  const f = fixture()
  await f.step()
  await f.step()
  assert.deepEqual(f.calls, ['inventory', 'minecraft:stick', 'open', 'minecraft:stone_pickaxe'])
  assert.equal(f.items[2].count, 3)
  assert.equal(f.items[3].durabilityRemaining, 96)
  assert.equal(f.items[5].count + f.items[6].count, 108)
  assert.equal(f.items[0].count, 13)
  await f.step()
  assert.equal(f.calls.at(-1), 'trip')
})

test('a backup never spends the reserved stone or leaves the expedition to fetch parts', async () => {
  for (const issue of ['reserve', 'wood', 'missing', 'already', 'threat', 'away', 'fresh', 'full']) {
    const f = fixture()
    if (issue === 'reserve') f.items[6].count = 32
    if (issue === 'wood') f.ctx.memory.early.waterguard.carry.keep.oak_planks = 1
    if (issue === 'missing') f.items[1].count = 1
    if (issue === 'already') f.items.push({ name: 'minecraft:stone_pickaxe', count: 1, slot: 8 })
    if (issue === 'threat') f.ctx.runtime.hostiles = () => [{ position: f.feet }]
    if (issue === 'away') f.feet.x -= 500
    if (issue === 'fresh') f.items[3].durabilityRemaining = 250
    if (issue === 'full') { f.items[2].count = 4; while (f.items.length < 36) f.items.push({ name: 'minecraft:potion', count: 1, slot: f.items.length }) }
    await f.step()
    assert.deepEqual(f.calls, ['trip'], issue)
  }
})

test('a seed-only approach also replaces a worn pick locally before descent', async () => {
  const f = fixture(), s = f.ctx.memory.stronghold
  s.seedGuess = s.destination
  delete s.destination
  delete s.triangulated
  await f.step()
  await f.step()
  assert.deepEqual(f.calls, ['inventory', 'minecraft:stick', 'open', 'minecraft:stone_pickaxe'])
  assert.equal(s.portal, undefined)
})

test('a failed local craft cannot hold the journey in place or mark a spare as obtained', async () => {
  const f = fixture()
  f.items[2].count = 3
  f.ctx.operations.crafting.craft = async () => { f.calls.push('refused'); throw Error('no room') }
  for (let i = 0; i < 4; i++) await f.step()
  assert.equal(f.calls.filter(s => s === 'refused').length, 2)
  assert.equal(f.calls.filter(s => s === 'trip').length, 4)
  assert.equal(f.items.some(i => i.name === 'minecraft:stone_pickaxe'), false)
})

test('a deep confirmed portal can use the last pair of surplus sticks for one more pick, with no home trip', async () => {
  const f = fixture(), s = f.ctx.memory.stronghold
  s.portal = { x: 989, y: -37, z: 580 }
  f.items[2].count = 3
  f.items.push({ slot: 12, name: 'minecraft:stone_pickaxe', count: 1, durabilityRemaining: 81 })
  assert.ok(require('../src/modes/stronghold/trip-room').atSite(f.ctx.memory, f.feet, f.ctx.shared.playerHouse.origin))
  await f.step()
  assert.deepEqual(f.calls, ['open', 'minecraft:stone_pickaxe'])
  assert.equal(f.items.filter(i => i.name === 'minecraft:stone_pickaxe').length, 2)
  assert.equal(f.items[2].count, 1)
  assert.equal(f.items[0].count, 13)
  assert.equal(await require('../src/modes/stronghold/descent-pick').descentPick(f.ctx, s, f.bag), null)
})

test('a long ice detour can exhaust the iron pick early: prepare the spare on a dry work site en route', async () => {
  for (const issue of ['ok', 'ice', 'unknown', 'healthy']) {
    const f = fixture()
    f.feet.x -= 500
    f.items[3].durabilityKnown = issue !== 'unknown'
    f.items[3].durabilityRemaining = issue === 'healthy' ? 130 : 78
    if (issue === 'ice') f.ctx.getBlock = (x, y, z) => ({ known: true, name: y < 65 ? 'minecraft:ice' : 'minecraft:air',
      boundingBox: y < 65 ? 'block' : 'empty' })
    await f.step()
    assert.deepEqual(f.calls, issue === 'ok' ? ['inventory', 'minecraft:stick'] : ['trip'], issue)
  }
})

test('a new life or uncertain inventory during the table approach prevents the craft', async () => {
  for (const issue of ['life', 'inventory']) {
    const f = fixture()
    f.items[2].count = 3
    f.ctx.supplies.station = async () => {
      if (issue === 'life') f.raw.lifecycle.deathId++
      else f.bag.uncertain = true
      return { x: 989, y: 65, z: 579 }
    }
    await f.step()
    assert.equal(f.calls.includes('minecraft:stone_pickaxe'), false)
    assert.equal(f.calls.includes('open'), false)
    assert.equal(f.calls.includes('trip'), false)
  }
})
