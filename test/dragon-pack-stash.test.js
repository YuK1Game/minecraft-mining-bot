'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { activeSupplyKeep, stashableStacks, stashPackRoom } = require('../src/modes/dragon-pack-stash')

function makeInventory (entries) {
  return {
    known: true,
    items: entries.map(([name, count], slot) => ({
      slot,
      name: name.startsWith('minecraft:') ? name : `minecraft:${name}`,
      count,
      ...(/pickaxe|sword|helmet|chestplate|leggings|boots|shield|bow/.test(name) ? { maxDurability: 200, durabilityUsed: 10 } : {})
    }))
  }
}

test('keep the first diamond after a split withdrawal when food interrupts a sword refit', () => {
  const ctx = { memory: { stage: 'stronghold', stronghold: {}, recovery: { rearm: true, gather: { name: 'iron_sword' } } },
    shared: { expeditionStarterOnly: true, activeSupply: { name: 'food', target: 6, at: Date.now() } },
    runtime: { raw: () => ({ gameRules: { keepinventory: false } }) } }
  assert.equal(activeSupplyKeep(ctx).diamond, 2)
  assert.ok(!stashableStacks(ctx, makeInventory([['diamond', 1], ['andesite', 64]])).some(i => i.slot === 0))
})

test('packing the stronghold reserve protects the second pick, reusable iron gear and both bows through the last sort', () => {
  const inv = makeInventory([['diamond_pickaxe', 1], ['diamond_pickaxe', 1], ['iron_leggings', 1],
    ['iron_helmet', 1], ['iron_chestplate', 1], ['water_bucket', 1], ['bucket', 1], ['chest', 2],
    ['bow', 1], ['bow', 1], ['cooked_porkchop', 32], ['bread', 18], ['granite', 64], ['iron_helmet', 1]])
  const state = { gameRules: { keepinventory: false } }
  const ctx = { memory: { stage: 'stronghold', stronghold: {} }, shared: { expeditionStarterOnly: true },
    runtime: { raw: () => state, armor: () => ({ known: true, worn: makeInventory([
      ['diamond_leggings', 1], ['diamond_helmet', 1], ['diamond_chestplate', 1], ['diamond_boots', 1]
    ]).items }) } }
  const selected = () => stashableStacks(ctx, inv).map(i => i.slot).sort((a, b) => a - b)
  assert.deepEqual(selected(), [12, 13])
  const { capacityCargo } = require('../src/modes/mining/mine-carry')
  const { mergeKeep } = require('../src/modes/house/waterguard-carry')
  const carry = mergeKeep({ chest: 0 }, activeSupplyKeep(ctx))
  assert.equal(carry.chest, 2)
  assert.ok(!capacityCargo(inv, carry).some(item => item.name === 'minecraft:chest'))
  state.gameRules.keepinventory = true
  assert.equal(activeSupplyKeep(ctx).chest, undefined)
  assert.ok(selected().includes(1))
  state.gameRules.keepinventory = false
  ctx.memory.stronghold.reserve = true
  assert.ok(selected().includes(1))
})

test('a Nether tunnel keeps a spare stone sword beside a worn iron one when discarding or storing rubble', () => {
  const { offered } = require('../src/modes/dragon-pack-room')
  const inv = makeInventory([['iron_sword', 1], ['stone_sword', 1], ['netherrack', 64]])
  inv.items[0].durabilityRemaining = 29
  inv.items[1].durabilityRemaining = 131
  const ctx = { shared: { expeditionStarterOnly: true }, memory: { stage: 'nether', nether: { roundTrip: true } } }
  assert.equal(activeSupplyKeep(ctx).stone_sword, 1)
  assert.ok(!offered(inv, activeSupplyKeep(ctx)).items.some(i => i.name === 'minecraft:stone_sword'))
  assert.ok(!stashableStacks(ctx, inv, { goalKey: 'nether' }).some(i => i.name === 'minecraft:stone_sword'))
})

test('a quick pack sort between gravel and arrow crafting keeps the feathers and sticks for the current fortress run', () => {
  const ctx = { now: () => 100000, memory: { stage: 'nether', nether: { roundTrip: true, blazeSpawner: { x: 7, y: 63, z: 15 } } },
    shared: { activeSupply: { name: 'food', target: 16, at: 85000 }, netherTopUp: { 'fortress:flint': { seen: 90000 } } } }
  const inv = makeInventory([['bow', 1], ['arrow', 4], ['feather', 3], ['stick', 3], ['gravel', 1], ['granite', 40]])
  const toStore = () => stashableStacks(ctx, inv, { goalKey: 'nether' }).map(i => i.name)
  const now = toStore()
  assert.ok(now.includes('minecraft:granite'))
  for (const part of ['feather', 'stick', 'gravel']) assert.equal(now.includes('minecraft:' + part), false, part)
  ctx.now = () => 400000
  assert.ok(toStore().includes('minecraft:feather'))
})

test('activeSupplyKeep protects arrow ingredients, gravel for flint, and active mineFetch item', () => {
  const now = 100000
  const keep = activeSupplyKeep({
    now: () => now,
    shared: {
      activeSupply: { name: 'arrow', target: 32, at: now - 5000 },
      mineFetch: { name: 'feather', target: 1 }
    }
  })
  assert.equal(keep.arrow, 32)
  assert.ok(keep.feather >= 64)
  assert.ok(keep.flint >= 64)
  assert.ok(keep.gravel >= 64)
  assert.ok(keep.stick >= 64)
  assert.ok(keep.planks >= 64)
  assert.ok(keep.crafting_table >= 1)
})

test('the empty bucket for cooling lava stays with the first gate kit until it carries water', () => {
  const ctx = { shared: {}, memory: { stage: 'early', early: { reserveReady: true } }, runtime: { armor: () => ({ known: true, worn: [] }) } }
  const banked = (...extra) => stashableStacks(ctx, makeInventory([['bucket', 1], ...extra]), { goalKey: 'early.nether_kit' }).some(i => i.name === 'minecraft:bucket')
  assert.equal(banked(), false)
  assert.equal(banked(['water_bucket', 1]), true)
})

test('stashableStacks keeps nether kit and arrow materials while banking unneeded useful stacks', () => {
  const now = 100000
  const inv = makeInventory([
    ['diamond_sword', 1],
    ['diamond_pickaxe', 1],
    ['stone_pickaxe', 1],
    ['iron_pickaxe', 1],
    ['bow', 1],
    ['arrow', 28],
    ['flint_and_steel', 1],
    ['golden_boots', 1],
    ['diamond_boots', 1],
    ['water_bucket', 1],
    ['bucket', 2],
    ['cobblestone', 64],
    ['cobblestone', 64],
    ['cobblestone', 20],
    ['cobbled_deepslate', 48],
    ['cobblestone_slab', 64],
    ['cobbled_deepslate_slab', 32],
    ['ladder', 24],
    ['torch', 32],
    ['oak_planks', 16],
    ['birch_planks', 4],
    ['stick', 8],
    ['feather', 2],
    ['flint', 3],
    ['gravel', 12],
    ['cooked_beef', 32],
    ['cooked_chicken', 3],
    ['bread', 2],
    ['crafting_table', 1],
    ['iron_ingot', 18],
    ['raw_copper', 32],
    ['redstone', 24],
    ['oak_sapling', 6],
    ['bone_meal', 12],
    ['furnace', 1]
  ])
  assert.equal(inv.items.length, 35)
  const ctx = {
    now: () => now,
    shared: { activeSupply: { name: 'arrow', target: 32, at: now - 1000 } },
    memory: { stage: 'early', early: {} },
    runtime: {
      armor: () => ({
        known: true,
        worn: [
          { name: 'minecraft:diamond_helmet' },
          { name: 'minecraft:diamond_chestplate' },
          { name: 'minecraft:diamond_leggings' },
          { name: 'minecraft:golden_boots' }
        ],
        offhand: { name: 'minecraft:shield' }
      })
    }
  }
  const stashed = stashableStacks(ctx, inv, { goalKey: 'early.nether_kit' })
  const names = new Set(stashed.map(s => s.name.replace('minecraft:', '')))
  for (const kept of ['diamond_sword', 'diamond_pickaxe', 'stone_pickaxe', 'bow', 'arrow', 'flint_and_steel', 'diamond_boots', 'water_bucket', 'torch', 'stick', 'feather', 'flint', 'gravel', 'cooked_beef', 'crafting_table']) {
    assert.equal(names.has(kept), false, `${kept} should stay in the bag`)
  }
  for (const banked of ['iron_pickaxe', 'bucket', 'cobbled_deepslate', 'cobblestone_slab', 'cobbled_deepslate_slab', 'ladder', 'cooked_chicken', 'bread', 'iron_ingot', 'raw_copper', 'redstone', 'oak_sapling', 'bone_meal', 'furnace']) {
    assert.equal(names.has(banked), true, `${banked} should be stashed into chest`)
  }
  assert.ok(stashed.length >= 14, `expected at least 14 whole stacks to free, got ${stashed.length}`)
})

test('a crowded underground obsidian trip defers the home sort to the local pack handler', async () => {
  const inventory = makeInventory(Array.from({ length: 35 }, () => ['cobbled_deepslate', 64]))
  const ctx = {
    getFeet: () => ({ x: 21.5, y: -55, z: -100.5 }),
    getBlock: () => ({ known: true, name: 'minecraft:deepslate', boundingBox: 'block' }),
    runtime: { inventory: () => inventory, raw: () => ({ dimension: 'overworld' }) },
    memory: { stage: 'early', early: { reserveReady: true } },
    shared: { playerHouse: { origin: { x: 14, y: 95, z: -20 } }, dragonStashPending: true, activeSupply: { name: 'obsidian', target: 10 } },
    minePorts: { storage: { depositHome: async () => assert.fail('do not climb to the surface for rubble') } }
  }
  assert.equal(await stashPackRoom(ctx, { goalKey: 'early.nether_kit' }), null)
  assert.equal(ctx.shared.dragonStashPending, undefined)
})

test('stashPackRoom banks unneeded items into home chests at 35/36 slots', async () => {
  const now = 100000
  let inv = makeInventory([
    ...Array.from({ length: 20 }, (_, i) => [i === 0 ? 'arrow' : i === 1 ? 'bow' : i === 2 ? 'diamond_sword' : i === 3 ? 'diamond_pickaxe' : i === 4 ? 'cooked_beef' : 'cobblestone', i === 0 ? 28 : 1]),
    ...Array.from({ length: 15 }, () => ['iron_ingot', 16])
  ])
  const logs = []
  let depositedCount = 0
  const ctx = {
    now: () => now,
    shared: {
      playerHouse: { origin: { x: 0, y: 64, z: 0 } },
      activeSupply: { name: 'arrow', target: 32, at: now - 1000 },
      dragonPackAt: now + 60000
    },
    memory: { stage: 'early', early: {} },
    runtime: { inventory: () => inv, armor: () => ({ known: true, worn: [] }) },
    log: line => logs.push(line),
    minePorts: {
      storage: {
        depositHome: async ({ select }) => {
          const picked = select(inv)
          depositedCount = picked.length
          const slots = new Set(picked.map(s => s.slot))
          inv = { ...inv, items: inv.items.filter(item => !slots.has(item.slot)) }
          return { status: 'completed', code: 'MINE_CAPACITY_FREED' }
        }
      }
    }
  }
  const out = await stashPackRoom(ctx, { goalKey: 'early.nether_kit', inMine: false })
  assert.equal(out?.phase, 'waiting')
  assert.equal(out?.where, 'home')
  assert.ok(depositedCount >= 15)
  assert.ok(inv.items.length <= 20)
  assert.equal(ctx.shared.dragonStashPending, undefined)
  assert.equal(ctx.shared.dragonPackAt, undefined)
  assert.ok(logs.some(line => line.includes('本拠点のチェストへ預けて持ち物を空けました')))
})

// Live 2026-12-09 05:32-05:53 JST: the furnace for golden_boots ← gold_ingot ← raw_gold was banked, then made again.
test('activeSupplyKeep keeps the furnace for a supply smelted on the way', () => {
  const keep = activeSupplyKeep({ shared: { activeSupply: { name: 'golden_boots', target: 1, at: 1000 } }, now: () => 2000 })
  assert.ok(keep.furnace >= 1, JSON.stringify(keep))
  assert.ok(keep.raw_gold >= 4)
  const inv = makeInventory([['furnace', 1], ['dirt', 64]])
  const names = stashableStacks({ shared: { activeSupply: { name: 'golden_boots', target: 1, at: 1000 } }, now: () => 2000, memory: { stage: 'nether' } }, inv).map(s => s.name)
  assert.ok(!names.includes('minecraft:furnace'), names.join(','))
})

test('the home visit for a pick keeps its charcoal, plus one stack of floors and the chests for the unfinished landing', () => {
  const inv = makeInventory([['raw_iron', 3], ['charcoal', 1], ['chest', 4], ['cobblestone_slab', 34], ['dirt', 64],
    ['stone_pickaxe', 1], ['stone_pickaxe', 1], ['stone_pickaxe', 1], ['stone_pickaxe', 1]])
  const branch = { request: { resource: 'raw_iron', layer: 'lower', targetHeld: 3 }, shaft: { landings: { lower: true } } }
  const ctx = { shared: { activeSupply: { name: 'iron_pickaxe', target: 1, at: 1000 } }, now: () => 2000, memory: { stage: 'early', early: { mine: { branch } } } }
  const bank = () => stashableStacks(ctx, inv, { goalKey: 'early.diamond_kit' }).map(s => s.name)
  assert.deepEqual(bank(), ['minecraft:dirt'])
  assert.equal(activeSupplyKeep(ctx).stone_pickaxe, 4, 'the full pack fallback protects the same mine picks')
  branch.lobbyReady = { lower: 'received' }
  assert.ok(bank().includes('minecraft:chest'))
  assert.ok(activeSupplyKeep(ctx).charcoal >= 1)
})

test('the fishing rod is never stashed: it was walked back for before every fishing session', () => {
  const inv = makeInventory([['fishing_rod', 1], ['dirt', 64], ['andesite', 64]])
  const names = stashableStacks({ shared: {}, now: () => 2000, memory: { stage: 'nether' } }, inv).map(s => s.name)
  assert.ok(!names.includes('minecraft:fishing_rod'), names.join(','))
  assert.ok(names.includes('minecraft:andesite'), names.join(','))
})

// Live 2026-12-09 JST: six stone pickaxes were carried for the fortress tunnel at 15:33, the stash of 15:37 banked
// five of them, and at 15:38 the kit asked 「stone_pickaxe 1/2」 again.
test('the stone pickaxes made for the fortress tunnel are not stashed', () => {
  const inv = makeInventory([
    ['iron_sword', 1], ['stone_pickaxe', 1], ['stone_pickaxe', 1], ['stone_pickaxe', 1], ['stone_pickaxe', 1], ['stone_pickaxe', 1], ['stone_pickaxe', 1],
    ['cooked_cod', 16], ['raw_copper', 32], ['redstone', 24], ['oak_sapling', 6]
  ])
  const tunnel = { gate: { x: 1932, y: 73, z: 1456 }, fortressTunnel: { v: 2, goal: { x: 1960, z: 2104 }, dug: ['1933,72,1454'], refused: [], stuck: 0 } }
  const ctx = record => ({ now: () => 100000, shared: {}, memory: record, runtime: { armor: () => ({ known: true, worn: [] }) } })
  const names = record => stashableStacks(ctx(record), inv, { goalKey: 'nether' }).map(item => item.name)
  const kept = names({ stage: 'nether', early: {}, nether: tunnel })
  assert.equal(kept.filter(name => name === 'minecraft:stone_pickaxe').length, 0)
  assert.ok(kept.includes('minecraft:raw_copper'))
  // The fortress seen from afar leaves the tunnel to it to be dug (nether/tunnel-pick-budget.js `cellsLeft`).
  const seen = names({ stage: 'nether', early: {}, nether: { ...tunnel, fortress: { x: 1960, y: 70, z: 2100 } } })
  assert.equal(seen.filter(name => name === 'minecraft:stone_pickaxe').length, 0)
  const found = names({ stage: 'nether', early: {}, nether: { ...tunnel, fortress: { x: 1960, y: 70, z: 2100 }, fortressTunnel: { ...tunnel.fortressTunnel, done: true } } })
  assert.equal(found.filter(name => name === 'minecraft:stone_pickaxe').length, 5, 'with the tunnel at the fortress only the best pickaxe stays')
})

// Live 2026-12-09 20:53:53 JST: a full bag threw two of the tunnel's stone pickaxes while the third was being made.
test('activeSupplyKeep keeps the tunnel\'s stone pickaxes while the tunnel has cells left', () => {
  const nether = { gate: { x: 1932, y: 73, z: 1456 }, fortressTunnel: { v: 2, goal: { x: 1960, z: 2104 }, dug: ['1933,72,1454'], refused: [], stuck: 0 } }
  assert.equal(activeSupplyKeep({ shared: {}, memory: { nether }, now: () => 1 }).stone_pickaxe, 10)
  assert.equal(activeSupplyKeep({ shared: {}, memory: { nether: { ...nether, fortress: { x: 1960, y: 70, z: 2100 }, fortressTunnel: { ...nether.fortressTunnel, done: true } } }, now: () => 1 }).stone_pickaxe, undefined)
  assert.equal(activeSupplyKeep({ shared: {}, memory: {}, now: () => 1 }).stone_pickaxe, undefined)
})

test('wool of any colour stays in the bag while the supply being made asks for wool (a bed)', () => {
  const { stashableStacks } = require('../src/modes/dragon-pack-stash')
  const items = [['white_wool', 3], ['gunpowder', 2], ['oak_planks', 8], ['cobblestone', 64]].map(([name, count], slot) => ({ slot, name: 'minecraft:' + name, count }))
  const ctx = { shared: {}, now: () => 1e9, memory: { stage: 'nether', nether: {}, early: {} }, runtime: { armor: () => ({ known: true, worn: [] }) } }
  const names = () => stashableStacks(ctx, { known: true, items }, {}).map(stack => stack.name)
  assert.ok(names().includes('minecraft:white_wool'), 'with nothing asking for it, wool is banked')
  ctx.shared.activeSupply = { name: 'bed', target: 1, at: 1e9 }
  assert.equal(names().includes('minecraft:white_wool'), false)
  assert.ok(names().includes('minecraft:gunpowder'))
})

// Live 2026-12-10 04:30/04:41 JST: 26 empty large chests in the house's rows were passed over as unpaired.
test('the home deposit uses a 54-slot chest whose other half is not named', () => {
  const text = require('node:fs').readFileSync(require('node:path').join(__dirname, '../src/modes/mining/mine-storage.js'), 'utf8')
  const body = text.slice(text.indexOf('async function depositHome'), text.indexOf('async function withdraw'))
  assert.ok(!/if \(!mate\) continue/.test(body), 'an unnamed half does not skip the chest')
  assert.match(body, /if \(read\.evidence\?\.slotCount !== 54\) continue/)
})
