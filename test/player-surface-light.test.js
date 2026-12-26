'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { createLightBox } = require('../src/modes/light/block-light')
const { surveyDark, addTorch } = require('../src/modes/light/surface-dark')
const { chooseTorchCell } = require('../src/modes/light/torch-choice')
const { runSliced } = require('../src/modes/light/sliced')
const { lightSurface, ANCHOR_M, KEEP_TORCHES, BUNDLE_TORCHES } = require('../src/modes/dragon-surface-light')

const block = name => ({ known: true, name, boundingBox: /air|torch|short_grass/.test(name) ? 'empty' : 'block' })
// Flat grass with its top at y 64; `own` replaces single cells, `shape(x, y, z)` whole regions.
function world (own = {}, shape = () => null) {
  return (x, y, z) => block(own[`${x},${y},${z}`] ?? shape(x, y, z) ?? (y <= 64 ? 'minecraft:grass_block' : 'minecraft:air'))
}

test('a torch lights thirteen cells along the ground and not through a wall', () => {
  const wall = (x, y, z) => x === 3 && y >= 65 ? 'minecraft:stone' : null
  const box = createLightBox(world({ '0,65,0': 'minecraft:torch' }, wall), { minX: -20, maxX: 20, minY: 60, maxY: 80, minZ: -20, maxZ: 20 })
  box.spread(0, 65, 0, 14)
  assert.equal(box.level(0, 65, 0), 14)
  assert.equal(box.wouldLight({ x: 1, y: 65, z: 0 }, [{ x: 4, y: 65, z: 0 }], 14), false)
  assert.equal(box.wouldLight({ x: -3, y: 65, z: 0 }, [{ x: -14, y: 65, z: 0 }], 14), true)
  assert.equal(box.level(-13, 65, 0), 1)
  assert.equal(box.level(-14, 65, 0), 0)
  assert.equal(box.level(-6, 65, 7), 1)
  assert.equal(box.level(4, 65, 0), 0, 'behind the wall')
  assert.equal(box.level(0, 64, 0), 0, 'not inside the ground')
})

test('cells that were not received let no light through and are never dark cells', () => {
  const getBlock = (x, y, z) => x >= 5 ? { known: false } : world({ '0,65,0': 'minecraft:torch' })(x, y, z)
  const survey = surveyDark({ getBlock, centre: { x: 0, y: 65, z: 0 }, half: 16 })
  assert.ok(survey.unknown > 0)
  assert.ok(survey.cells.every(cell => cell.x < 5))
})

test('open flat ground is all dark without a torch, and lit round a received torch', () => {
  const bare = surveyDark({ getBlock: world(), centre: { x: 0, y: 65, z: 0 }, half: 16 })
  assert.equal(bare.dark.length, 33 * 33)
  assert.ok(bare.dark.every(cell => cell.y === 65 && cell.covered === false && cell.torch === true))
  const lit = surveyDark({ getBlock: world({ '0,65,0': 'minecraft:torch' }), centre: { x: 0, y: 65, z: 0 }, half: 16 })
  assert.equal(lit.sources, 1)
  assert.ok(lit.dark.length > 0)
  assert.ok(lit.dark.every(cell => Math.abs(cell.x) + Math.abs(cell.z) > 13))
  assert.ok(!lit.cells.some(cell => cell.x === 0 && cell.z === 0), 'the torch cell is no place for a mob')
  // A torch from outside the middle of the box still lights it.
  const edge = surveyDark({ getBlock: world({ '25,65,0': 'minecraft:torch' }), centre: { x: 0, y: 65, z: 0 }, half: 16 })
  assert.ok(!edge.dark.some(cell => cell.x === 16 && cell.z === 0))
})

test('the ground under an overhang counts as covered; a closed cave below does not count at all', () => {
  // A stone roof at y 68 over x 0..9, z 0..9; a closed room at y 50..52.
  const shape = (x, y, z) => {
    if (y === 68 && x >= 0 && x <= 9 && z >= 0 && z <= 9) return 'minecraft:stone'
    if (y >= 55 && y <= 57 && x >= -3 && x <= 3 && z >= -3 && z <= 3) return 'minecraft:air'
    return null
  }
  const survey = surveyDark({ getBlock: world({}, shape), centre: { x: 0, y: 65, z: 0 }, half: 16 })
  const under = survey.dark.filter(cell => cell.y === 65 && cell.x >= 0 && cell.x <= 9 && cell.z >= 0 && cell.z <= 9)
  assert.equal(under.length, 100)
  assert.ok(under.every(cell => cell.covered))
  assert.ok(survey.dark.some(cell => cell.y === 69 && cell.x === 4 && cell.z === 4 && !cell.covered), 'the top of the roof is under the sky')
  assert.ok(!survey.cells.some(cell => cell.y < 60), 'the closed cave is not the surface')
})

test('water, slabs and leaves are no place for a mob; a plant cell is, but takes no torch', () => {
  const own = { '2,64,0': 'minecraft:water', '4,65,0': 'minecraft:cobblestone_slab', '6,65,0': 'minecraft:oak_leaves', '8,65,0': 'minecraft:short_grass' }
  const survey = surveyDark({ getBlock: world(own), centre: { x: 0, y: 65, z: 0 }, half: 10 })
  const at = (x, y) => survey.cells.find(cell => cell.x === x && cell.y === y && cell.z === 0)
  assert.equal(at(2, 65), undefined)
  assert.equal(at(4, 65), undefined)
  assert.equal(at(4, 66), undefined)
  assert.equal(at(6, 66), undefined)
  assert.equal(at(8, 65).torch, false)
})

test('the torch goes where the most dark is, a covered cell counting more', () => {
  const dark = []
  for (let x = 0; x < 30; x++) dark.push({ x, y: 65, z: 0, covered: false, torch: true })
  const feet = { x: 0.5, y: 65, z: 0.5 }
  const open = chooseTorchCell(dark, feet, { walk: 40 })
  assert.ok(open.x >= 11 && open.x <= 18, `in the middle of the dark, not at its end: ${open.x}`)
  for (let z = 1; z <= 8; z++) dark.push({ x: 2, y: 65, z, covered: true, torch: true })
  assert.ok(chooseTorchCell(dark, feet, { walk: 40 }).x <= 9)
  assert.equal(chooseTorchCell(dark, feet, { walk: 40, rested: () => true }), null)
  assert.equal(chooseTorchCell(dark.map(cell => ({ ...cell, torch: false })), feet, { walk: 40 }), null)
})

test('a sliced run pauses and stops when cancelled', async () => {
  function * count () { for (let i = 0; i < 10; i++) yield; return 'done' }
  let t = 0, pauses = 0
  assert.equal(await runSliced(count(), { clock: () => (t += 3), pause: async () => { pauses++ } }), 'done')
  assert.ok(pauses >= 4)
  assert.equal(await runSliced(count(), { clock: () => (t += 10), pause: async () => {}, cancelled: () => true }), null)
})

// A Bot that walks where it is asked and whose torches appear in the world.
function bot ({ own = {}, shape, torches = 64, items = null, house = { x: -3, y: 65, z: -3 }, feet = { x: 12.5, y: 65, z: 0.5 } } = {}) {
  const placed = { ...own }, logs = []
  const inventory = { known: true, items: items ?? [{ slot: 0, name: 'minecraft:torch', count: torches }] }
  const getBlock = world(placed, shape)
  const ctx = {
    placed, logs, inventory,
    shared: { playerHouse: { origin: house } },
    memory: {},
    getFeet: () => feet,
    getBlock,
    cancelled: () => false,
    log: text => logs.push(text),
    hands: { approach: async (target) => { feet = { x: target.x + 2, y: target.y ?? feet.y, z: target.z }; return true } },
    runtime: { raw: () => ({ dimension: 'overworld' }), inventory: () => inventory },
    operations: {
      inventory: { equip: async () => {} },
      crafting: {
        openInventory: async () => {},
        closeContainer: () => {},
        craft: async output => {
          const take = name => { const item = inventory.items.find(stack => stack.name === name && stack.count > 0); item.count-- }
          take('minecraft:stick'); take('minecraft:charcoal')
          inventory.items.push({ slot: 5, name: output, count: 4 })
        }
      },
      interactions: { placeBlock: async ({ position, slot }) => { placed[`${position.x},${position.y},${position.z}`] = 'minecraft:torch'; inventory.items.find(stack => stack.slot === slot).count-- } }
    }
  }
  return ctx
}

test('the surface round the house is lit one torch a step until no cell within reach of its centre is dark', async () => {
  const ctx = bot()
  let t = 0, steps = 0
  for (; steps < 400; steps++) {
    t += 20000
    const out = await lightSurface(ctx, ctx.memory, { now: () => t })
    if (!out) break
  }
  const torches = Object.keys(ctx.placed).length
  assert.ok(torches >= 8 && torches <= 40, `torches placed: ${torches}`)
  assert.equal(ctx.shared.playerSurfaceLight.placed, torches)
  // Nothing dark is left round where the Bot ended, inside the kept radius and off the plot.
  const left = surveyDark({ getBlock: ctx.getBlock, centre: { x: 0, y: 65, z: 1 }, half: ANCHOR_M }).dark.filter(cell => Math.hypot(cell.x + 0.5 - 0.5, cell.z + 0.5 - 1.5) <= ANCHOR_M)
  assert.deepEqual(left.filter(cell => cell.x < -6 || cell.x > 6 || cell.z < -6 || cell.z > 9), [])
  console.log(`# torches for the flat ground within ${ANCHOR_M} m: ${torches}, steps ${steps}`)
  assert.ok(!Object.keys(ctx.placed).some(id => { const [x, , z] = id.split(',').map(Number); return x >= -6 && x <= 6 && z >= -6 && z <= 9 }), 'no torch on the house plot')
  assert.match(ctx.logs[0], /地上の湧き潰しの松明を置きました/)
})

test('the finished starter lights the gap between the wooden door and the mine during a supply trip', async () => {
  const origin = { x: 14, y: 64, z: -20, blueprint: 'waterguard-storage-rooftop', rotation: 0, constructionStage: 'starter' }
  const ctx = bot({ house: origin, feet: { x: 24.5, y: 65, z: -19.5 }, torches: 5 })
  ctx.shared.expeditionStarterOnly = true
  ctx.shared.activeSupply = { name: 'obsidian', target: 10 }
  const guard = { origin, adopted: true, operational: true, starter: { ready: true } }
  ctx.memory = { early: { waterguard: guard, mine: { branch: { plan: { shaft: {
    approach: { x: 20.5, y: 65, z: -29.5 }, topLanding: { x: 21.5, y: 65, z: -31.5 }, columns: [], bottomY: -55, topY: 65
  } } } } } }
  const house = () => require('../src/modes/dragon-surface-light').anchors(ctx.shared, ctx.memory)[0]
  assert.equal(house().skip({ x: 26, z: -11 }), true, 'keep the door clear')
  assert.equal(house().skip({ x: 24, z: -20 }), false, 'the old expansion boundary is open ground')
  ctx.hands.approach = async () => assert.fail('no detour on a supply trip')
  await lightSurface(ctx, ctx.memory, { now: () => 100000, onRoute: true })
  assert.equal(ctx.inventory.items[0].count, 4)
  const [x, , z] = Object.keys(ctx.placed)[0].split(',').map(Number)
  assert.ok(Math.hypot(x - 24, z + 20) <= 3.5)
  assert.equal(await lightSurface(ctx, ctx.memory, { now: () => 106000, onRoute: true }), null)
  assert.equal(ctx.inventory.items[0].count, 4)
  guard.starter.upgrade = { started: true }
  assert.equal(house().skip({ x: 24, z: -20 }), true, 'the expansion keeps its whole site')
})

test('a lit bend can illuminate the dark path without walking there or crediting light through a wall', async () => {
  const origin = { x: 14, y: 64, z: -20, blueprint: 'waterguard-storage-rooftop', rotation: 0, constructionStage: 'starter' }
  const feet = { x: 30.5, y: 65, z: -19.5 }
  for (const blocked of [false, true]) {
    // The porch and mine already light the east side. Only the west
    // side needs the extra light, and it can be cut off by the wall.
    const shape = (x, y, z) => blocked && x === 26 && y >= 65 ? 'minecraft:stone'
      : x === 30 && y === 65 && z === -10 ? 'minecraft:torch' : null
    const ctx = bot({ house: origin, feet, torches: 19, own: { '31,65,-26': 'minecraft:torch' }, shape })
    ctx.shared.expeditionStarterOnly = true
    const guard = { origin, adopted: true, operational: true, starter: { ready: true } }
    ctx.memory = { early: { waterguard: guard, mine: { branch: { request: { resource: 'diamond' }, plan: { shaft: {
      approach: { x: 20.5, y: 65, z: -29.5 }, topLanding: { x: 21.5, y: 65, z: -31.5 }, columns: [], bottomY: -55, topY: 65
    } } } } } }
    ctx.hands.approach = async () => assert.fail('no detour')
    const before = surveyDark({ getBlock: ctx.getBlock, centre: feet })
    assert.ok(before.box.level(30, 65, -20) > 0)
    assert.equal(before.box.level(23, 65, -20), 0)
    const result = await lightSurface(ctx, ctx.memory, { now: () => 100000, onRoute: true })
    if (blocked) {
      assert.equal(result, null)
      assert.equal(ctx.inventory.items[0].count, 19)
    } else {
      assert.match(result?.reason ?? '', /湧き潰し/)
      assert.equal(ctx.inventory.items[0].count, 18)
      const point = Object.keys(ctx.placed).find(p => p !== '31,65,-26').split(',').map(Number)
      assert.ok(before.box.level(...point) > 0)
      assert.ok(Math.hypot(point[0] + 0.5 - feet.x, point[2] + 0.5 - feet.z) <= 3.5)
      assert.ok(ctx.shared.playerSurfaceLight.survey.box.level(23, 65, -20) > 0)
    }
  }
})

test('a passing miner checks support and line of sight after equipping, before spending a torch', async () => {
  const origin = { x: 14, y: 64, z: -20, blueprint: 'waterguard-storage-rooftop', rotation: 0, constructionStage: 'starter' }
  for (const open of [true, false]) {
    const ctx = bot({ house: origin, feet: { x: 24.5, y: 65, z: -19.5 }, items: [{ name: 'minecraft:torch', slot: 18, count: 18 }] })
    ctx.shared.expeditionStarterOnly = true
    ctx.memory = { early: { waterguard: { origin, adopted: true, operational: true, starter: { ready: true } },
      mine: { branch: { request: { resource: 'diamond' }, plan: { shaft: {
        approach: { x: 20.5, y: 65, z: -29.5 }, topLanding: { x: 21.5, y: 65, z: -31.5 }, columns: [], bottomY: -55, topY: 65
      } } } } } }
    const checked = [], attempts = []
    const place = ctx.operations.interactions.placeBlock
    ctx.operations.inventory.equip = async () => { ctx.inventory.items[0].slot = 3 }
    ctx.operations.interactions.previewPlace = ({ position, slot, face }) => {
      checked.push([position.x, position.y, position.z].join(','))
      return { ready: open && checked.length === 2 && slot === 3 && face === 1, expectedBlock: 'minecraft:torch' }
    }
    ctx.operations.interactions.placeBlock = async p => { attempts.push(p.position); return place(p) }
    ctx.hands.approach = async () => assert.fail('stay on the current path')
    await lightSurface(ctx, ctx.memory, { now: () => 100000, onRoute: true })
    assert.ok(new Set(checked).size >= 2)
    assert.equal(attempts.length, open ? 1 : 0)
    assert.equal(ctx.inventory.items[0].count, open ? 17 : 18)
    if (open) assert.deepEqual(Object.keys(ctx.placed), [checked[1]])
  }
})

test('surface lighting requires the received torch and a known inventory decrease', async () => {
  const { createTorchPorts } = require('../src/modes/player-torch-ports')
  for (const receipt of ['blockOnly', 'inventoryOnly', 'uncertain', 'both']) {
    let now = 0
    const ctx = bot({ torches: 5 })
    const pos = { x: 11, y: 65, z: 0 }
    ctx.operations.interactions.placeBlock = async () => {
      if (receipt !== 'inventoryOnly') ctx.placed['11,65,0'] = 'minecraft:torch'
      if (receipt !== 'blockOnly') ctx.inventory.items[0].count--
      if (receipt === 'uncertain') ctx.inventory.uncertain = true
    }
    const ports = createTorchPorts({ ...ctx, getInventory: () => ctx.inventory, now: () => now, sleep: async ms => { now += ms } })
    assert.equal(await ports.place(pos), receipt === 'both', receipt)
  }
})

test('an open starter mine order lights the passing route without spending its refill or leaving to patrol', async () => {
  const request = { early: { mine: { branch: { request: { resource: 'raw_iron', targetHeld: 25 } } } } }
  const ctx = bot({ torches: 16 })
  ctx.shared.expeditionStarterOnly = true
  ctx.hands.approach = async () => assert.fail('a supply trip should not leave the route')
  assert.equal(await lightSurface(ctx, request, { now: () => 1e6 }), null)
  ctx.inventory.items[0].count = 17
  assert.match((await lightSurface(ctx, request, { now: () => 2e6 })).reason, /湧き潰ししています/)
  const [spot] = Object.keys(ctx.placed)
  const [x, y, z] = spot.split(',').map(Number), f = ctx.getFeet()
  assert.ok(Math.hypot(x + 0.5 - f.x, y - f.y, z + 0.5 - f.z) <= 3.5)
  ctx.inventory.items[0].count = 32
  assert.equal(await lightSurface(ctx, request, { now: () => 3e6 }), null)
})

test('a consumed diamond order no longer reserves the whole torch refill after a confirmed refit', async () => {
  const origin = { x: 14, y: 64, z: -20, blueprint: 'waterguard-storage-rooftop', rotation: 0, constructionStage: 'starter' }
  const ctx = bot({ house: origin, feet: { x: 24.5, y: 65, z: -19.5 }, torches: 12 })
  ctx.shared.expeditionStarterOnly = true
  ctx.memory = { stage: 'early', goal: { key: 'early.home_reserve' }, early: {
    waterguard: { origin, adopted: true, operational: true, starter: { ready: true } },
    mine: { branch: { request: { resource: 'diamond', requester: 'early', targetHeld: 4 },
      plan: { shaft: { approach: { x: 20.5, y: 65, z: -29.5 }, columns: [], bottomY: -55, topY: 65 } } } }
  } }
  ctx.hands.approach = async () => assert.fail('no patrol during the refit')
  ctx.inventory.items.push({ slot: 1, name: 'minecraft:diamond_pickaxe', count: 1 }, { slot: 2, name: 'minecraft:diamond_sword', count: 1 })
  const worn = ['helmet', 'chestplate', 'leggings', 'boots'].map(part => ({ name: 'minecraft:diamond_' + part }))
  const run = t => lightSurface(ctx, ctx.memory, { now: () => t, onRoute: true })
  ctx.runtime.armor = () => ({ known: false, worn })
  assert.equal(await run(100000), null)
  ctx.runtime.armor = () => ({ known: true, worn })
  ctx.inventory.items[0].count = 8
  assert.equal(await run(110000), null)
  ctx.inventory.items[0].count = 12
  assert.match((await run(120000))?.reason ?? '', /湧き潰し/)
  assert.equal(ctx.inventory.items[0].count, 11)
  assert.equal(ctx.memory.early.mine.branch.request.delivered, undefined)
})

test('torches are kept for the mine, made from carried charcoal and a stick, and nothing happens far from the house', async () => {
  const kept = bot({ torches: KEEP_TORCHES })
  assert.equal(await lightSurface(kept, kept.memory, { now: () => 1e6 }), null)
  assert.equal(Object.keys(kept.placed).length, 0)

  const maker = bot({ items: [{ slot: 0, name: 'minecraft:torch', count: KEEP_TORCHES }, { slot: 1, name: 'minecraft:charcoal', count: 1 }, { slot: 2, name: 'minecraft:stick', count: 3 }] })
  const made = await lightSurface(maker, maker.memory, { now: () => 1e6 })
  assert.equal(made.phase, 'working')
  assert.match(made.reason, /松明を作りました/)
  const next = await lightSurface(maker, maker.memory, { now: () => 2e6 })
  assert.match(next.reason, /湧き潰ししています/)
  assert.equal(Object.keys(maker.placed).length, 1)

  const far = bot({ feet: { x: 300.5, y: 65, z: 0.5 } })
  assert.equal(await lightSurface(far, far.memory, { now: () => 1e6 }), null)
})

test('a cell that takes no torch rests, and after three misses the work waits', async () => {
  const ctx = bot()
  ctx.operations.interactions.placeBlock = async () => { throw new Error('refused') }
  let t = 1e6
  const outs = []
  for (let i = 0; i < 3; i++) { outs.push(await lightSurface(ctx, ctx.memory, { now: () => t })); t += 10000 }
  assert.ok(outs.every(out => /置けませんでした/.test(out.reason)))
  assert.equal(ctx.shared.playerSurfaceLight.rested.size, 3)
  assert.equal(await lightSurface(ctx, ctx.memory, { now: () => t }), null, 'waits after three misses')
})

test('the mine entrance is an anchor too, and its own cells are left alone', async () => {
  const ctx = bot({ house: null, feet: { x: 104.5, y: 65, z: 100.5 } })
  ctx.shared.playerHouse = null
  ctx.memory = { early: { mine: { branch: { plan: { shaft: { topLanding: { x: 100, y: 65, z: 100 }, columns: [{ x: 100, z: 100 }], bottomY: 20, topY: 65 } } } } } }
  const out = await lightSurface(ctx, ctx.memory, { now: () => 1e6 })
  assert.equal(out.phase, 'working')
  const [x, , z] = Object.keys(ctx.placed)[0].split(',').map(Number)
  assert.ok(Math.abs(x - 100) > 1 || Math.abs(z - 100) > 1)
})

// Live 2026-12-01 03:46 JST: from inside the house no spot could be walked to, and each rested for half an hour.
test('nothing is tried from inside the house', async () => {
  const ctx = bot({ feet: { x: 0.5, y: 65, z: 0.5 } })
  let walked = 0
  ctx.hands.approach = async () => { walked++; return false }
  assert.equal(await lightSurface(ctx, ctx.memory, { now: () => 1e6 }), null)
  assert.equal(walked, 0)
  assert.equal(ctx.shared.playerSurfaceLight.rested.size, 0)
})

// Live 2026-12-02 00:00-00:58 JST: the surface was lit down to four torches while the expansion's bundle needed sixteen.
test('while the base\'s expansion is still to come, the bundle\'s torches are not spent on the surface', async () => {
  const waiting = { early: { waterguard: { starter: { ready: true, upgrade: { completed: false } } } } }
  const held = bot({ torches: KEEP_TORCHES + BUNDLE_TORCHES })
  assert.equal(await lightSurface(held, waiting, { now: () => 1e6 }), null)
  assert.equal(Object.keys(held.placed).length, 0)
  const spare = bot({ torches: KEEP_TORCHES + BUNDLE_TORCHES + 1 })
  await lightSurface(spare, waiting, { now: () => 1e6 })
  assert.equal(Object.keys(spare.placed).length, 1, 'one over is one to place')
  const done = bot({ torches: KEEP_TORCHES + 1 })
  await lightSurface(done, { early: { waterguard: { starter: { ready: true, upgrade: { completed: true } } } } }, { now: () => 1e6 })
  assert.equal(Object.keys(done.placed).length, 1, 'after the expansion the old rule')
})
