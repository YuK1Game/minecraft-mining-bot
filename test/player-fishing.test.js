'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { hasFishingMaterials, ensureFishingRod, ROD } = require('../src/modes/fishing/fishing-ready')
const { findFishingSpots } = require('../src/modes/fishing/fishing-spot')
const { findOwnHook, createBiteTracker, inventoryCounts, diffCatch } = require('../src/modes/fishing/fishing-hook')
const { tryFishing, MAX_FAILS, BITE_WAIT_MS } = require('../src/modes/fishing/fishing-step')
const { dragonItemPlan } = require('../src/actions/dragon-item-use')
const { provisionFood } = require('../src/modes/dragon-early-food')

const air = () => ({ known: true, name: 'minecraft:air', boundingBox: 'empty' })
const grass = () => ({ known: true, name: 'minecraft:grass_block', boundingBox: 'block' })
const water = () => ({ known: true, name: 'minecraft:water', boundingBox: 'empty', properties: { liquid_depth: 0 } })
const lava = () => ({ known: true, name: 'minecraft:lava', boundingBox: 'empty' })
const chestBlock = () => ({ known: true, name: 'minecraft:chest', boundingBox: 'block' })

function makePondWorld ({ pondCenter = { x: 4, y: 63, z: 0 }, extra = () => null } = {}) {
  return (x, y, z) => {
    const custom = extra(x, y, z)
    if (custom) return custom
    if (y === pondCenter.y && Math.abs(x - pondCenter.x) <= 1 && Math.abs(z - pondCenter.z) <= 1) return water()
    if (y <= pondCenter.y) return grass()
    return air()
  }
}

test('hasFishingMaterials prioritizes fishing when rod or >=2 string and >=3 sticks can be assembled', () => {
  assert.equal(hasFishingMaterials([{ name: ROD, count: 1, slot: 0 }]).ready, true)

  const chestWithRod = { playerChestMemory: { seen: new Map([['1,64,1', [{ slot: 0, name: ROD, count: 1 }]]]) } }
  assert.equal(hasFishingMaterials([], chestWithRod).reason, 'rod_in_chest')

  assert.equal(hasFishingMaterials([
    { name: 'minecraft:string', count: 2, slot: 0 },
    { name: 'minecraft:stick', count: 3, slot: 1 }
  ]).ready, true)

  assert.equal(hasFishingMaterials([
    { name: 'minecraft:string', count: 2, slot: 0 },
    { name: 'minecraft:oak_planks', count: 2, slot: 1 }
  ]).ready, true)

  assert.equal(hasFishingMaterials([
    { name: 'minecraft:string', count: 2, slot: 0 },
    { name: 'minecraft:birch_log', count: 1, slot: 1 }
  ]).ready, true)

  const splitChest = {
    playerChestMemory: {
      seen: new Map([['2,64,2', [
        { slot: 0, name: 'minecraft:string', count: 1 },
        { slot: 1, name: 'minecraft:stick', count: 2 }
      ]]])
    }
  }
  assert.equal(hasFishingMaterials([
    { name: 'minecraft:string', count: 1, slot: 0 },
    { name: 'minecraft:stick', count: 1, slot: 1 }
  ], splitChest).ready, true)

  assert.equal(hasFishingMaterials([
    { name: 'minecraft:string', count: 1, slot: 0 },
    { name: 'minecraft:stick', count: 8, slot: 1 }
  ]).ready, false)

  assert.equal(hasFishingMaterials([
    { name: 'minecraft:string', count: 2, slot: 0 },
    { name: 'minecraft:stick', count: 2, slot: 1 },
    { name: 'minecraft:oak_planks', count: 1, slot: 2 }
  ]).ready, false)
})

test('ensureFishingRod checks uninspected chests before crafting and reuses a rod found in chest', async () => {
  const origin = { x: 0, y: 64, z: 0 }
  const chestPos = { x: 2, y: 64, z: 0 }
  const getBlock = (x, y, z) => {
    if (x === chestPos.x && y === chestPos.y && z === chestPos.z) return chestBlock()
    return y <= 63 ? grass() : air()
  }
  let items = [
    { name: 'minecraft:string', count: 2, slot: 0 },
    { name: 'minecraft:stick', count: 3, slot: 1 }
  ]
  const chestSlots = Array.from({ length: 27 }, (_, slot) =>
    slot === 0 ? { slot: 0, known: true, name: ROD, count: 1 } : { slot, known: true, name: null, count: 0 }
  )
  const calls = []
  let clock = 1000
  let view = {}
  let epoch = 0
  const ctx = {
    shared: { playerChestMemory: { seen: new Map() } },
    cancelled: () => false,
    now: () => clock,
    sleep: async ms => { clock += ms },
    log: () => {},
    getBlock,
    getFeet: () => ({ x: 1.5, y: 64, z: 0.5 }),
    hands: { approach: async () => true },
    runtime: { inventory: () => ({ known: true, items }), raw: () => ({ dimension: 'overworld' }) },
    supplies: { acquire: async (name, count) => { calls.push(['craft', name, count]); return { done: false, reason: 'craft' } } },
    operations: {
      interactions: {},
      crafting: { closeContainer () { view = {} } },
      chest: {
        open: async pos => {
          calls.push(['open', pos.x, pos.y, pos.z])
          view = { window: { id: 1, epoch: ++epoch, scope: 'test', position: pos, slotCount: 27 }, contentsKnown: true, slots: chestSlots }
          return { windowId: 1 }
        },
        snapshot: () => view,
        withdrawItem: async ({ chestSlot, count, expectedName }) => {
          calls.push(['withdraw', chestSlot, count, expectedName])
          assert.equal(expectedName, ROD)
          assert.equal(chestSlot, 0)
          assert.equal(count, 1)
          chestSlots[0] = { slot: 0, known: true, name: null, count: 0 }
          items = [...items, { name: ROD, count: 1, slot: 2 }]
          return { serverConfirmed: true, inventoryConfirmed: true, containerConfirmed: true, count: 1 }
        }
      }
    }
  }

  const out = await ensureFishingRod(ctx, { origin, items, now: () => clock })
  assert.equal(out.ok, true)
  assert.equal(out.rod.name, ROD)
  assert.equal(calls.some(c => c[0] === 'craft'), false, 'must not craft when a chest holds a rod')
  assert.equal(calls.some(c => c[0] === 'open'), true)
  assert.equal(calls.some(c => c[0] === 'withdraw'), true)
})

test('ensureFishingRod crafts exactly 1 rod only after all chests are checked and have none', async () => {
  const origin = { x: 0, y: 64, z: 0 }
  const chestPos = { x: 2, y: 64, z: 0 }
  const getBlock = (x, y, z) => {
    if (x === chestPos.x && y === chestPos.y && z === chestPos.z) return chestBlock()
    return y <= 63 ? grass() : air()
  }
  let items = [
    { name: 'minecraft:string', count: 4, slot: 0 },
    { name: 'minecraft:stick', count: 6, slot: 1 }
  ]
  const emptySlots = Array.from({ length: 27 }, (_, slot) => ({ slot, known: true, name: null, count: 0 }))
  const crafted = []
  const opened = []
  let clock = 1000
  let view = {}
  let epoch = 0
  const ctx = {
    shared: { playerChestMemory: { seen: new Map() } },
    cancelled: () => false,
    now: () => clock,
    sleep: async ms => { clock += ms },
    log: () => {},
    getBlock,
    getFeet: () => ({ x: 1.5, y: 64, z: 0.5 }),
    hands: { approach: async () => true },
    runtime: { inventory: () => ({ known: true, items }), raw: () => ({ dimension: 'overworld' }) },
    supplies: {
      acquire: async (name, count) => {
        crafted.push([name, count])
        if (name === 'fishing_rod') items = [...items, { name: ROD, count: 1, slot: 2 }]
        return { done: true, reason: 'crafted' }
      }
    },
    operations: {
      interactions: {},
      crafting: { closeContainer () { view = {} } },
      chest: {
        open: async pos => {
          opened.push([pos.x, pos.y, pos.z])
          view = { window: { id: 1, epoch: ++epoch, scope: 'test', position: pos, slotCount: 27 }, contentsKnown: true, slots: emptySlots }
          return { windowId: 1 }
        },
        snapshot: () => view
      }
    }
  }

  const first = await ensureFishingRod(ctx, { origin, items, now: () => clock })
  assert.equal(first.ok, false, 'first pass inspects the unrecorded chest before crafting')
  assert.deepEqual(opened, [[2, 64, 0]])
  assert.equal(ctx.shared.playerChestMemory.seen.has('2,64,0'), true)
  assert.deepEqual(crafted, [])

  const second = await ensureFishingRod(ctx, { origin, items, now: () => clock })
  assert.equal(second.ok, true)
  assert.deepEqual(crafted, [['fishing_rod', 1]])

  const third = await ensureFishingRod(ctx, { origin, items, now: () => clock })
  assert.equal(third.ok, true)
  assert.equal(crafted.length, 1, 'never crafts a second rod while one is held')
})

test('findFishingSpots prefers safe water near the base and excludes lava or hostile stands', () => {
  const origin = { x: 0, y: 64, z: 0 }
  const getBlock = (x, y, z) => {
    // Pond near base at x=4..5, z=0..1, y=63
    if (y === 63 && x >= 4 && x <= 5 && z >= 0 && z <= 1) return water()
    // Farther pond at x=30..31, z=0..1, y=63
    if (y === 63 && x >= 30 && x <= 31 && z >= 0 && z <= 1) return water()
    // Lava right beside (2, 64, 0)
    if (x === 2 && y === 63 && z === 1) return lava()
    return y <= 63 ? grass() : air()
  }
  const spots = findFishingSpots(getBlock, {
    origin,
    feet: { x: 28.5, y: 64, z: 0.5 },
    entities: [{ runtimeId: '99', hostile: true, alive: true, position: { x: 30, y: 64, z: 0 } }]
  })
  assert.ok(spots.length > 0)
  assert.equal(spots[0].nearBase, true)
  assert.ok(spots.every(s => !(s.stand.x === 2 && s.stand.y === 64 && s.stand.z === 0)), 'lava-adjacent stand excluded')
  assert.ok(spots.every(s => Math.hypot(s.stand.x + 0.5 - 30, s.stand.z + 0.5 - 0) > 8), 'hostile-adjacent stand excluded')
})

test('bite tracker detects entity_event bites and bobber dip, and diffCatch requires confirmed inventory change', () => {
  const tracker = createBiteTracker()
  const hook = { runtimeId: '42', entityType: 'minecraft:fishing_hook', alive: true, position: { x: 4.5, y: 63.9, z: 0.5 }, lastEvent: { event: 'fish_hook_position', data: 0, time: 't1' } }
  assert.equal(tracker.observe(hook, 1000).bite, false)
  assert.equal(tracker.observe({ ...hook, lastEvent: { event: 'fish_hook_hook', data: 0, time: 't2' } }, 1100).bite, true)

  const dipTracker = createBiteTracker()
  assert.equal(dipTracker.observe({ runtimeId: '43', position: { x: 4.5, y: 63.9, z: 0.5 } }, 1000).bite, false)
  assert.equal(dipTracker.observe({ runtimeId: '43', position: { x: 4.5, y: 63.9, z: 0.5 } }, 1400).bite, false)
  assert.equal(dipTracker.observe({ runtimeId: '43', position: { x: 4.5, y: 63.62, z: 0.5 } }, 1500).bite, false, 'the settling of a bobber is not a bite')
  assert.equal(dipTracker.observe({ runtimeId: '43', position: { x: 4.5, y: 63.45, z: 0.5 } }, 1600).bite, true)

  // A fish that comes and goes (fish_hook_tease) is not the bite, and once the server has sent an event for the hook
  // only fish_hook_hook is (live 2026-12-09 14:46-14:48 JST: reeled in on the tease, nothing came).
  const teased = createBiteTracker()
  const float = { runtimeId: '44', position: { x: 4.5, y: 63.9, z: 0.5 } }
  assert.equal(teased.observe(float, 1000).bite, false)
  assert.equal(teased.observe(float, 1400).bite, false)
  assert.equal(teased.observe({ ...float, lastEvent: { event: 'fish_hook_tease', data: 0, time: 'a' } }, 4300).bite, false)
  assert.equal(teased.observe({ ...float, position: { ...float.position, y: 63.4 }, lastEvent: { event: 'fish_hook_tease', data: 0, time: 'a' } }, 4400).bite, false)
  assert.equal(teased.observe({ ...float, lastEvent: { event: 'fish_hook_hook', data: 0, time: 'b' } }, 9000).bite, true)

  assert.equal(findOwnHook([{ runtimeId: '10', entityType: 'minecraft:fishing_hook', alive: true, position: { x: 4.5, y: 63.9, z: 0.5 } }], { beforeIds: new Set(['10']), water: { x: 4, y: 63, z: 0 } }), null)

  assert.equal(inventoryCounts({ known: false, items: [{ name: 'minecraft:cod', count: 1 }] }), null)
  assert.equal(diffCatch(null, new Map([['minecraft:cod', 1]])).caught, false)
  const before = inventoryCounts({ known: true, items: [{ name: ROD, count: 1 }] })
  const after = inventoryCounts({ known: true, items: [{ name: ROD, count: 1 }, { name: 'minecraft:cod', count: 1 }] })
  const diff = diffCatch(before, after)
  assert.equal(diff.caught, true)
  assert.equal(diff.fish, 1)
})

test('dragonItemPlan plans fishing_rod cast with alignFacing and reel as immediate airUse', () => {
  const raw = { network_id: 346, count: 1, stack_id: 77 }
  const baseDeps = {
    state: { dimension: 'overworld', position: { x: 1.5, y: 65.62, z: 0.5 }, inventory: { known: true, uncertain: false } },
    raw,
    inventory: { inventoryKnown: true, inventory: [{ slot: 0, name: ROD, count: 1, stackId: 77 }] },
    world: { getBlock: air },
    lineOfSight: () => {}
  }
  const cast = dragonItemPlan({ item: ROD, position: { x: 4, y: 63, z: 0 }, slot: 0 }, baseDeps)
  assert.equal(cast.airUse, true)
  assert.equal(cast.alignFacing, true)
  assert.deepEqual(cast.point, { x: 4.5, y: 63.9, z: 0.5 })

  const reel = dragonItemPlan({ item: ROD, position: null, slot: 0 }, baseDeps)
  assert.equal(reel.airUse, true)
  assert.equal(reel.alignFacing, undefined)
})

test('provisionFood prioritizes fishing over hunting, reels on bite, and confirms catch only via inventory change', async () => {
  const origin = { x: 0, y: 64, z: 0 }
  const getBlock = makePondWorld({ pondCenter: { x: 4, y: 63, z: 0 } })
  let items = [{ slot: 0, name: ROD, count: 1 }]
  let feet = { x: 1.5, y: 64, z: 0.5 }
  let entities = []
  let clock = 1000
  let hunts = 0
  const uses = []

  const ctx = {
    shared: { playerHouse: { origin, done: true }, playerChestMemory: { seen: new Map() } },
    memory: {},
    cancelled: () => false,
    signal: new AbortController().signal,
    log: () => {},
    now: () => clock,
    sleep: async ms => {
      clock += ms
      if (uses.length === 1 && clock >= 1200 && entities.length === 0) {
        entities = [{ runtimeId: '500', entityType: 'minecraft:fishing_hook', alive: true, position: { x: 4.5, y: 63.9, z: 0.5 }, lastEvent: null }]
      } else if (uses.length === 1 && clock >= 1500 && entities.length === 1) {
        entities = [{ ...entities[0], lastEvent: { event: 'fish_hook_hook', data: 0, time: 'bite-1' } }]
      } else if (uses.length === 2 && clock >= 1700 && items.length === 1) {
        entities = []
        items = [...items, { slot: 1, name: 'minecraft:cod', count: 1 }]
      }
    },
    getBlock,
    getFeet: () => feet,
    hands: {
      walk: async to => { feet = { x: to.x, y: to.y, z: to.z }; return true },
      approach: async to => { feet = { x: to.x + 0.5, y: to.y, z: to.z + 0.5 }; return true }
    },
    runtime: { inventory: () => ({ known: true, items }), raw: () => ({ dimension: 'overworld', health: 20 }) },
    operations: {
      inventory: { equip: async slot => ({ phase: 'completed', slot }) },
      perception: { entities: () => entities },
      interactions: {
        useDragonItem: async opts => { uses.push(opts); return { phase: 'requested' } }
      },
      foraging: {
        preview: () => ({ ready: true, target: { runtimeId: '77', name: 'minecraft:cow', position: { x: 6, y: 64, z: 6 } } }),
        execute: async () => { hunts++; return {} },
        stop () {}
      },
      quarry: { travelStatus: () => ({ busy: false }) }
    }
  }

  const out = await provisionFood(ctx, 8)
  assert.equal(hunts, 0, 'fishing runs instead of hunting')
  assert.equal(uses.length, 2, 'cast once and reel once')
  assert.notEqual(uses[0].position, null)
  assert.equal(uses[1].position, null)
  assert.equal(out.result.code, 'FISHING_CAUGHT')
  assert.equal(out.result.progress.fish, 1)
})

test('tryFishing does not credit catch without inventory change and backs off after repeated misses', async () => {
  const origin = { x: 0, y: 64, z: 0 }
  const getBlock = makePondWorld({ pondCenter: { x: 4, y: 63, z: 0 } })
  const items = [{ slot: 0, name: ROD, count: 1 }]
  let feet = { x: 1.5, y: 64, z: 0.5 }
  let clock = 1000
  let hookId = 100
  let entities = []

  const ctx = {
    shared: { playerChestMemory: { seen: new Map() } },
    cancelled: () => false,
    log: () => {},
    now: () => clock,
    sleep: async ms => { clock += ms },
    getBlock,
    getFeet: () => feet,
    hands: {
      walk: async to => { feet = { x: to.x, y: to.y, z: to.z }; return true },
      approach: async to => { feet = { x: to.x + 0.5, y: to.y, z: to.z + 0.5 }; return true }
    },
    runtime: { inventory: () => ({ known: true, items }), raw: () => ({ dimension: 'overworld' }) },
    operations: {
      inventory: { equip: async slot => ({ phase: 'completed', slot }) },
      perception: { entities: () => entities },
      interactions: {
        useDragonItem: async opts => {
          if (opts.position) {
            entities = [{ runtimeId: String(++hookId), entityType: 'minecraft:fishing_hook', alive: true, position: { x: 4.5, y: 63.9, z: 0.5 }, lastEvent: null }]
          } else {
            entities = []
          }
          return { phase: 'requested' }
        }
      },
      quarry: { travelStatus: () => ({ busy: false }) }
    }
  }

  for (let i = 0; i < MAX_FAILS - 1; i++) {
    const started = clock
    const res = await tryFishing(ctx, { origin, items })
    assert.equal(res.result.code, 'FISHING_TIMEOUT')
    assert.ok(clock - started >= BITE_WAIT_MS && clock - started <= BITE_WAIT_MS + 5000)
  }

  const final = await tryFishing(ctx, { origin, items })
  assert.equal(final, null, 'after MAX_FAILS misses, fishing yields so food provisioning can re-decide')
  assert.ok(ctx.shared.playerFishing.restUntil > clock)
})
