'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { stepPearlHunt, HUNT_V } = require('../src/modes/nether/warped-forest')
const { PLAN_V } = require('../src/modes/nether/fortress-tunnel')
const { key } = require('../src/modes/nether/tunnel-cells')

const rock = { known: true, name: 'minecraft:netherrack', boundingBox: 'block', extra: [] }
const air = { known: true, name: 'minecraft:air', boundingBox: 'empty', extra: [] }
const mob = (id, x, z) => ({ runtimeId: id, entityType: 'minecraft:enderman', alive: true, dimension: 'nether', kind: 'mob', position: { x, y: 45, z } })
function hunt ({ wall = false, acknowledge = true, blocks = 40, material = 'netherrack' } = {}) {
  const actors = [mob('a', 10.5, 0.5), mob('b', 12.5, 0.5)]
  const site = { x: 0, z: 0 }
  const n = { gate: { x: 200, y: 60, z: 100 }, roundTrip: true, pearlGoal: 14, warped: site,
    fortressTunnel: { v: PLAN_V, goal: site, done: true, dug: [] }, pearlHunt: { v: HUNT_V } }
  const items = [['stone_sword', 1], ['stone_pickaxe', 1], ['cooked_beef', 20], [material, blocks]].map(([name, count], slot) =>
    ({ slot, name: 'minecraft:' + name, count, durabilityKnown: true, durabilityRemaining: 100 }))
  let feet = { x: 0.5, y: 45, z: 0.5 }, clock = 100000
  const grid = new Map(), placed = [], mined = [], looked = [], struck = []
  const getBlock = (x, y, z) => grid.get([x, y, z].join()) ?? (y < 45 || (wall && x <= -1) ? rock : air)
  const ctx = { memory: { nether: n, stage: 'nether' }, shared: { expeditionStarterOnly: true },
    getBlock, getFeet: () => feet, where: () => ({ ...feet, y: feet.y + 1.62 }), cancelled: () => false, pause: async () => {},
    hands: { walk: async to => { feet = { ...to }; return true }, pick: async () => true,
      mine: async p => { mined.push(p); grid.set(key(p), air); return true } },
    operations: { interactions: { previewPlaceAgainst: () => ({ ready: true }),
      placeAgainst: async ({ position: p, clicked, face }) => {
        placed.push(p)
        if (!acknowledge || !items[3].count) return false
        assert.equal(getBlock(clicked.x, clicked.y, clicked.z).boundingBox, 'block')
        if (face === 1) assert.ok(feet.y + 1.62 > p.y, 'top of the clicked support must be visible')
        assert.equal(getBlock(p.x, p.y, p.z), air)
        assert.equal(Math.abs(clicked.x - p.x) + Math.abs(clicked.y - p.y) + Math.abs(clicked.z - p.z), 1)
        grid.set(key(p), material === 'netherrack' ? rock : { ...rock, name: 'minecraft:' + material }); items[3].count--
        return { confirmedBy: 'server_block_and_inventory' }
      } } },
    runtime: { host: () => ({ world: {}, entities: { snapshot: () => actors, nearby: () => actors } }),
      raw: () => ({ dimension: 'nether', health: 20, gameRules: { keepinventory: false } }),
      inventory: () => ({ known: true, items }), armor: () => ({ known: true, worn: [{ name: 'minecraft:iron_chestplate' }, { name: 'minecraft:golden_boots' }] }),
      dragonItems: { input: () => ({ stats: () => ({ target: null, running: true }), lookAt: p => looked.push({ feet: { ...feet }, p }) }) },
      expeditionStrike: async m => { struck.push(m.runtimeId); return { hitsRequested: 1 } } } }
  const step = async (ms = 400) => { clock += ms; return stepPearlHunt(ctx, n, { target: 14, now: () => clock }) }
  return { ctx, n, actors, looked, struck, placed, mined, grid, items, step }
}

test('survival hunt on an open floor builds a covered post before the first lure and focuses on one enderman', async () => {
  const h = hunt()
  for (let i = 0; i < 40 && !h.looked.length; i++) await h.step()
  assert.ok(h.n.pearlPost?.ready)
  const { cells, mouth } = h.n.pearlPost
  // Thirteen for the walls and the roof, seven for the floor outside that is no farther than the mouth.
  assert.equal(h.placed.length, 20)
  assert.equal(h.items[3].count, 20)
  const end = cells[1], off = (x, z) => Math.hypot(x - end.x, z - end.z), gap = off(mouth.x, mouth.z)
  for (let x = end.x - 3; x <= end.x + 3; x++) for (let z = end.z - 3; z <= end.z + 3; z++) {
    const own = [mouth, ...cells].some(p => p.x === x && p.z === z)
    if (!own && off(x, z) <= gap) assert.equal(h.ctx.getBlock(x, mouth.y, z), rock, `${x},${z} is as near as the mouth`)
  }
  for (const p of cells) {
    assert.equal(h.ctx.getBlock(p.x, p.y, p.z), air)
    assert.equal(h.ctx.getBlock(p.x, p.y + 1, p.z), air)
    assert.equal(h.ctx.getBlock(p.x, p.y + 2, p.z), rock)
  }
  assert.equal(h.looked.length, 1)
  assert.equal(h.looked[0].p.x, 10.5)
  assert.ok(cells.some(p => p.x + 0.5 === h.looked[0].feet.x && p.z + 0.5 === h.looked[0].feet.z))
  await h.step()
  await h.step()
  assert.equal(h.looked.length, 1, 'no second lure while the first is angry')
  h.actors[0].position = { ...mouth, x: mouth.x + 0.5, z: mouth.z + 0.5 }
  await h.step()
  assert.ok(h.struck.length > 0 && h.struck.every(id => id === 'a'))
  assert.equal(h.ctx.shared.netherPearlPost.inside, true)
  assert.equal(h.n.pearlHunt.arrived.pearls, 0, 'even a requested hit is not loot')
})

test('a second trip over a finished tunnel can build from surplus cobblestone without spending the return reserve', async () => {
  const keep = require('../src/modes/nether/tunnel-picks').COBBLE_KEEP
  for (const spare of [12, 13]) {
    const h = hunt({ material: 'cobblestone', blocks: keep + spare })
    for (let i = 0; i < 25 && !h.n.pearlPost?.ready; i++) await h.step()
    assert.equal(h.items[3].count, spare === 12 ? keep + spare : keep)
    assert.equal(!!h.n.pearlPost?.ready, spare === 13)
  }
})

test('a received natural wall is used before placing a roof and before looking at a visible enderman', async () => {
  const h = hunt({ wall: true })
  for (let i = 0; i < 12 && !h.looked.length; i++) await h.step()
  assert.equal(h.mined.length, 4)
  assert.equal(h.placed.length, 0)
  assert.ok(h.n.pearlPost?.ready)
  assert.equal(h.looked.length, 1)
})

test('a survival hunt banks a new batch without crediting a delivery, then keeps the site for the next trip', async () => {
  const h = hunt({ wall: true })
  h.ctx.supplies = { store: async () => assert.fail('the home chest cannot be used from the nether') }
  h.ctx.shared.playerBase = { x: 20, y: 64, z: 1 }
  const carried = { slot: 7, name: 'minecraft:ender_pearl', count: 0 }
  h.items.push(carried)
  await h.step()
  carried.count = 4
  await h.step()
  assert.ok(!h.n.returning)
  carried.count = 5
  await h.step()
  assert.equal(h.n.returning, 'secure_pearls')
  assert.equal(h.n.pearlGoal, 14)
  assert.equal(h.n.pearlHunt.goodSite, '0,0')
  assert.equal(h.n.stashSeen?.ender_pearl ?? 0, 0)
  assert.equal(carried.count, 5)
  h.n.returning = null
  delete h.n.pearlHunt.arrived
  await h.step()
  assert.ok(!h.n.returning, 'a missed deposit cannot send the same batch home in a loop')
  carried.count = 14
  await h.step()
  assert.equal(h.n.returning, 'pearls')
})

test('a gain is taken home as cooked food runs low even with raw pork, after the last lure has settled', async () => {
  const h = hunt({ wall: true })
  h.ctx.supplies = { store: async () => assert.fail('not at home') }
  h.ctx.shared.playerBase = { x: 20, y: 64, z: 1 }
  h.items.push({ slot: 6, name: 'minecraft:porkchop', count: 10 })
  for (let i = 0; i < 12 && !h.looked.length; i++) await h.step()
  assert.equal(h.looked.length, 1)
  h.items[2].count = 8
  h.items.push({ slot: 7, name: 'minecraft:ender_pearl', count: 2 })
  await h.step()
  assert.equal(h.n.pearlHunt.arrived.pearls, 2)
  assert.ok(!h.n.returning)
  h.items[2].count = 7
  await h.step()
  assert.ok(!h.n.returning, 'stay covered immediately after drawing an enderman')
  await h.step(26000)
  assert.equal(h.looked.length, 1)
  assert.equal(h.n.returning, 'secure_pearls')
  assert.equal(h.n.stashSeen?.ender_pearl ?? 0, 0)
  assert.equal(h.n.pearlGoal, 14)
})

test('the nether return opens a healed post from inside and ends the combat hold outside', async () => {
  const { stepNether } = require('../src/modes/dragon-nether')
  const h = hunt({ wall: true })
  for (let i = 0; i < 12 && !h.looked.length; i++) await h.step()
  const post = h.n.pearlPost
  const [front, end] = post.cells
  h.n.returning = 'secure_pearls'
  await h.ctx.hands.walk({ ...end, x: end.x + 0.5, z: end.z + 0.5 })
  h.ctx.shared.netherPearlPost.inside = true
  post.sealed = true
  h.grid.set(key(front), rock)
  h.grid.set(key({ ...front, y: front.y + 1 }), rock)
  h.mined.length = 0
  const threat = { ...mob('archer', 3, 1), entityType: 'minecraft:skeleton' }
  h.actors.push(threat)
  let t = 1000000
  h.ctx.now = () => t
  await stepNether(h.ctx)
  assert.equal(h.mined.length, 0)
  h.actors.pop()
  t += 12000
  await stepNether(h.ctx)
  await stepNether(h.ctx)
  assert.deepEqual(h.mined.map(c => c.y), [front.y + 1, front.y])
  assert.equal(h.ctx.shared.netherPearlPost.inside, true)
  const outside = { x: 15, y: 45, z: 0 }
  await h.ctx.hands.walk(outside)
  h.n.route = [{ x: 20, y: 45, z: 0 }]
  await stepNether(h.ctx)
  assert.ok(!h.ctx.shared.netherPearlPost?.inside)
  assert.equal(h.n.returning, 'secure_pearls')
  assert.equal(h.mined.length, 2)
})

test('a low cooked reserve alone cannot return cargo already carried into the forest', async () => {
  const h = hunt({ wall: true })
  h.ctx.supplies = { store: async () => assert.fail('not at home') }
  h.ctx.shared.playerBase = { x: 20, y: 64, z: 1 }
  h.items[2].count = 7
  h.items.push({ slot: 6, name: 'minecraft:porkchop', count: 10 }, { slot: 7, name: 'minecraft:ender_pearl', count: 2 })
  await h.step()
  await h.step(26000)
  assert.ok(!h.n.returning)
  assert.equal(h.n.pearlHunt.arrived.carriedIn, 2)
})

test('the last two pearls, or a world retaining inventory, do not cause an extra home trip', async () => {
  for (const keep of [false, true]) {
    const h = hunt({ wall: true })
    const raw = h.ctx.runtime.raw
    h.ctx.runtime.raw = () => ({ ...raw(), gameRules: { keepinventory: keep } })
    h.ctx.supplies = { store: async () => assert.fail('not at home') }
    h.ctx.shared.playerBase = { x: 20, y: 64, z: 1 }
    h.n.stashSeen = { ender_pearl: keep ? 0 : 7 }
    h.actors.length = 0
    await h.step()
    h.items.push({ slot: 7, name: 'minecraft:ender_pearl', count: 5 })
    await h.step()
    assert.ok(!h.n.returning)
    assert.equal(h.n.pearlHunt.arrived.pearls, keep ? 5 : 12)
  }
})

test('missing material or a placement without a receipt never authorizes an open lure', async () => {
  for (const setup of [{ blocks: 0 }, { acknowledge: false }]) {
    const h = hunt(setup)
    for (let i = 0; i < 7; i++) await h.step()
    assert.ok(!h.n.pearlPost?.ready)
    assert.equal(h.looked.length, 0)
    assert.equal(h.struck.length, 0)
  }
})

test('a quiet hunt revisits a productive intact hole only once and only near real endermen', async () => {
  for (const variant of ['ready', 'one pickup', 'one target', 'damaged', 'recent', 'rejected', 'unknown enemy', 'health']) {
    const h = hunt({ wall: true })
    const hole = { key: 'entry', mouth: { x: 0, y: 45, z: 0 }, cells: [{ x: -1, y: 45, z: 0 }, { x: -2, y: 45, z: 0 }] }
    h.n.pearlHoles = [hole]
    const state = h.ctx.shared.netherPearlPost = {}
    const huntState = h.n.pearlHunt
    Object.assign(huntState, { arrived: { entered: 1 }, spots: [hole.mouth, { x: 1, y: 45, z: 0 }] })
    for (const p of hole.cells) for (const y of [45, 46]) h.grid.set([p.x, y, p.z].join(), air)
    if (variant === 'one pickup') huntState.spots.pop()
    if (variant === 'one target') h.actors.pop()
    if (variant === 'damaged') h.grid.set('-2,47,0', air)
    if (variant === 'recent') huntState.contactAt = 95000
    if (variant === 'rejected') state.skip = [hole.key]
    if (variant === 'unknown enemy') h.actors[0].positionKnown = false
    if (variant === 'health') h.ctx.runtime.raw = () => ({ dimension: 'nether', health: 12 })
    const at = { x: 20, y: 45, z: 0 }
    await h.ctx.hands.walk({ ...at, x: at.x + 0.5, z: 0.5 })
    const run = now => require('../src/modes/nether/hunt-level').step(h.ctx, h.n, at, huntState, { now, pending: reason => ({ reason }) })
    await run(100000)
    assert.deepEqual(state.ground, variant === 'ready' ? hole.mouth : undefined, variant)
    if (variant === 'ready') {
      assert.equal(huntState.arrived.revisited, hole.key)
      delete state.ground
      await run(180000)
      assert.equal(state.ground, undefined)
    }
  }
})

test('the covered view prefers several targets in front of a continuous runway to a single sideways glance', () => {
  const { view, plan } = require('../src/modes/nether/pearl-shelter')
  const { openRays } = require('../src/modes/nether/pearl-post')
  const h = hunt()
  const front = { x: 1, y: 45, z: 0 }, mouth = { ...front, x: 2 }
  const straight = view(h.ctx.getBlock, mouth, front, h.actors)
  const side = view(h.ctx.getBlock, mouth, front, [mob('side', 7.5, 5)])
  assert.equal(straight.seen, 2)
  assert.equal(side.seen, 1)
  assert.ok(straight.cost < side.cost)
  assert.equal(view(h.ctx.getBlock, mouth, front, [mob('behind', -3, 0)]).seen, 0)
  const group = [mob('a', 0.5, 10.5), mob('b', 1.5, 12.5), h.actors[0]]
  assert.deepEqual(plan(h.ctx, h.n, group, [], openRays).mouth, { x: 0, y: 45, z: 2 })
  h.grid.set('3,44,0', air)
  assert.ok(view(h.ctx.getBlock, mouth, front, h.actors).cost > straight.cost)
})

test('an angry target close to the roof is not met by stepping out to the front cell', async () => {
  const h = hunt({ wall: true })
  const post = { mouth: { x: 0, y: 45, z: 0 }, cells: [{ x: -1, y: 45, z: 0 }, { x: -2, y: 45, z: 0 }], key: 'a', ready: true }
  for (const c of post.cells) for (const y of [c.y, c.y + 1]) h.grid.set([c.x, y, c.z].join(), air)
  const state = { view: 'a', focus: { until: 30000, id: 'angry' }, drawnAt: {} }
  const out = await require('../src/modes/nether/pearl-shelter').watch(h.ctx, post, state, post.cells[1], {
    now: 10000, hunt: {}, order: [mob('angry', 1.5, 2)], comes: () => true, sees: p => p === post.cells[0],
    walk: () => assert.fail('no forward step'), goIn: () => 'covered', failed: () => 'failed'
  })
  assert.equal(out, 'covered')
})

test('the next wall cannot be placed until the preceding debit arrives even when a block is already visible', async () => {
  const h = hunt()
  let calls = 0
  h.ctx.operations.interactions.placeAgainst = async ({ position }) => {
    h.grid.set(key(position), rock)
    calls++
    return { confirmedBy: 'server_block_and_inventory' }
  }
  await h.step()
  await h.step()
  assert.equal(calls, 1)
  assert.equal(h.looked.length, 0)
  h.items[3].count--
  await h.step()
  assert.equal(calls, 2)
})

test('all open-floor walls and roof cells pass real face, reach, sight and separate block and inventory checks', async () => {
  const { createInteractions } = require('../src/actions/interactions')
  const h = hunt(), block = h.items[3], slot = block.slot
  block.stackId = 7
  const extra = { has_nbt: 'false', can_place_on: [], can_destroy: [] }
  const rawItem = i => i === slot
    ? { network_id: 87, count: block.count, metadata: 0, has_stack_id: true, stack_id: 7, block_runtime_id: 21, extra }
    : { network_id: 0, count: 0, metadata: 0, has_stack_id: false, block_runtime_id: 0, extra }
  const crafting = { rawItem, snapshot: () => ({ authority: true, inventoryKnown: true, inventory: [block] }), applyPacket () {}, closeContainer () {} }
  const world = { getBlock: (...args) => {
    const b = h.ctx.getBlock(...args)
    return { ...b, runtimeId: b === rock ? 21 : 0 }
  } }
  const getState = () => ({ phase: 'spawned', gameMode: 'survival', runtimeEntityId: '41', health: 20, dimension: 'nether',
    selectedSlot: slot, position: h.ctx.where(), inventory: { known: true, items: [block] } })
  let packets = 0, confirmed = 0
  const input = { stats: () => ({ running: true, target: null }), lookAt () {}, start () {}, stop () {},
    sendTransaction: (_, options) => { packets++; options?.onSent?.() } }
  const local = createInteractions({ client: { queue () {} }, getState, world, crafting, getInput: () => input, timeoutMs: 400 })
  const failures = []
  h.ctx.operations.interactions = {
    previewPlaceAgainst: options => {
      const plan = local.previewQuarryPlace(options)
      if (!plan.ready) failures.push(plan.errors)
      return plan
    },
    placeAgainst: async options => {
      const run = local.placeQuarryBlock(options)
      h.grid.set(key(options.position), rock)
      local.applyPacket('update_block', {})
      assert.equal(local.snapshot().pendingOperation, 'place')
      block.count--
      local.applyPacket('inventory_slot', { window_id: 'inventory', slot, item: rawItem(slot) })
      const result = await run
      if (result.confirmedBy === 'server_block_and_inventory') confirmed++
      return result
    }
  }
  for (let i = 0; i < 40 && !h.n.pearlPost?.ready; i++) await h.step()
  assert.equal(packets, 20, JSON.stringify(failures))
  assert.equal(confirmed, packets)
  assert.equal(block.count, 20)
  assert.ok(h.n.pearlPost?.ready)
})

test('a ghast that sees the hole shuts it before the next lure, and a hole it broke is left for a lid', async () => {
  const h = hunt({ wall: true })
  for (let i = 0; i < 12 && !h.n.pearlPost?.ready; i++) await h.step()
  const post = h.n.pearlPost, ghast = { runtimeId: 'g', entityType: 'minecraft:ghast', alive: true, dimension: 'nether', kind: 'mob', position: { x: 14.5, y: 46, z: 0.5 } }
  h.ctx.hands.place = async c => { h.placed.push(c); h.grid.set(key(c), rock); return true }
  h.ctx.hands.pillar = async () => ({ ok: true })
  h.actors.push(ghast)
  let said = ''
  for (let i = 0; i < 4 && !post.sealed; i++) said = (await h.step(7500)).reason
  assert.match(said, /ガストが離れるのを待ちます/)
  assert.ok(h.placed.some(c => key(c) === key(post.mouth)))
  assert.deepEqual(h.ctx.shared.netherPearlPost.cells, post.cells)
  // A wall of the hole gone with the ghast still about.
  const pit = require('../src/modes/nether/ghast-pit'), enter = pit.enter
  let asked = 0
  try {
    pit.enter = async () => { asked++; return 'ふた' }
    delete post.sealed
    for (const c of post.cells) h.grid.set([c.x, c.y - 1, c.z].join(), air)
    assert.equal((await h.step(7500)).reason, 'ふた')
  } finally { pit.enter = enter }
  assert.equal(asked, 1)
  assert.equal(h.n.pearlPost, undefined)
})

test('a damaged wall does not allow another lure, and a healthy post holds only the current target', async () => {
  const h = hunt({ wall: true })
  for (let i = 0; i < 12 && !h.looked.length; i++) await h.step()
  assert.equal(h.looked.length, 1)
  h.actors.shift()
  await h.step(7500)
  assert.equal(h.looked.length, 1)
  const p = require('../src/modes/nether/pearl-shelter').walls(h.n.pearlPost)[0]
  h.grid.set(key(p), { known: false })
  await h.step(30000)
  assert.equal(h.looked.length, 1)
})

test('looks at a stationary enderman across a gap do not extend the lock forever or invite a crowd', async () => {
  const h = hunt({ wall: true })
  const post = { mouth: { x: 0, y: 45, z: 0 }, cells: [{ x: -1, y: 45, z: 0 }, { x: -2, y: 45, z: 0 }], key: 'a', ready: true }
  for (const c of post.cells) for (const y of [c.y, c.y + 1]) h.grid.set([c.x, y, c.z].join(), air)
  const seen = [], state = { drawnAt: {} }, log = []
  h.ctx.log = m => log.push(m)
  const opts = { hunt: {}, order: h.actors, comes: () => true, sees: () => true, headOf: m => m.runtimeId,
    looked: async id => { seen.push(id); return true }, walk: async () => true, goIn: () => null, pending: () => null, failed: () => null }
  const watch = now => require('../src/modes/nether/pearl-shelter').watch(h.ctx, post, state, post.cells[1], { ...opts, now })
  for (const now of [0, 7000, 14000, 21000, 28000, 35000]) await watch(now)
  assert.deepEqual(seen, ['a', 'a', 'a'])
  await watch(41000)
  assert.equal(seen.at(-1), 'b')
  h.actors[0].position.x -= 4
  await watch(68000)
  assert.equal(seen.at(-1), 'a', 'a real change in the approach makes the old target worth trying')
})

test('a stationary mob missed from an old hole does not discard the next one immediately', async () => {
  const h = hunt({ wall: true })
  const post = { mouth: { x: 0, y: 45, z: 0 }, cells: [{ x: -1, y: 45, z: 0 }, { x: -2, y: 45, z: 0 }], key: 'new', ready: true }
  for (const c of post.cells) for (const y of [c.y, c.y + 1]) h.grid.set([c.x, y, c.z].join(), air)
  const state = { drawnAt: {}, view: 'old', blindSince: 1, missedDraws: [{ id: 'a', post: 'old', position: { ...h.actors[0].position } }] }
  const watch = now => require('../src/modes/nether/pearl-shelter').watch(h.ctx, post, state, post.cells[1], {
    now, hunt: {}, order: h.actors, comes: () => true, sees: () => false, goIn: () => 'watch', failed: () => 'relocate'
  })
  assert.equal(await watch(70000), 'watch')
  assert.equal(await watch(131000), 'relocate')
})

test('a nearer enderman behind the side wall cannot claim a swing or hide the one in the opening', async () => {
  const h = hunt({ wall: true })
  const post = h.n.pearlPost = { mouth: { x: 0, y: 45, z: 0 }, cells: [{ x: -1, y: 45, z: 0 }, { x: -2, y: 45, z: 0 }], key: 'a', ready: true }
  for (const c of post.cells) for (const y of [c.y, c.y + 1]) h.grid.set([c.x, y, c.z].join(), air)
  await h.ctx.hands.walk({ x: -1.5, y: 45, z: 0.5 })
  const run = () => require('../src/modes/nether/pearl-post').step(h.ctx, h.n, post.cells[1], { hunt: h.n.pearlHunt, now: 5000, pending: reason => ({ reason }) })
  h.actors.splice(0, h.actors.length, mob('behind', -1.5, -1.25))
  await run()
  assert.deepEqual(h.struck, [])
  // Past the corner with its whole body: the side wall hides every part of it.
  h.actors.push(mob('corner', 0.5, 2.2))
  await run()
  assert.deepEqual(h.struck, [])
  assert.equal(h.n.pearlHunt.contactAt, undefined)
  assert.equal(h.ctx.shared.netherPearlPost.focus, undefined)
  h.actors.push(mob('opening', 0.5, 0.5))
  await run()
  assert.ok(h.struck.length && h.struck.every(id => id === 'opening'))
  assert.equal(h.ctx.shared.netherPearlPost.focus.id, 'opening')
})

// The eye-to-torso ray clips the side wall by less than one centimetre, but the edge of the body is seen past it. Such a
// mob hits the Bot all the same (live 2027-01-01 09:43:18-21 JST, 1.8-2.3 m off on the Bot's level, LOS_BLOCKED each time).
test('an enderman half behind the corner of the opening is struck', async () => {
  const h = hunt({ wall: true })
  const post = h.n.pearlPost = { mouth: { x: 0, y: 45, z: 0 }, cells: [{ x: -1, y: 45, z: 0 }, { x: -2, y: 45, z: 0 }], key: 'a', ready: true }
  for (const c of post.cells) for (const y of [c.y, c.y + 1]) h.grid.set([c.x, y, c.z].join(), air)
  await h.ctx.hands.walk({ x: -1.5, y: 45, z: 0.5 })
  h.actors.splice(0, h.actors.length, mob('corner', 0.5, 1.17))
  await require('../src/modes/nether/pearl-post').step(h.ctx, h.n, post.cells[1], { hunt: h.n.pearlHunt, now: 5000, pending: reason => ({ reason }) })
  assert.ok(h.struck.length && h.struck.every(id => id === 'corner'))
})

test('the sword sees an enderman past the plants and the fire of a Nether forest floor, not past a wall', () => {
  const { visibleAim } = require('../src/combat/melee-combat')
  const world = name => ({ getBlock: x => x === 1 ? { known: true, name: `minecraft:${name}`, boundingBox: name === 'cobblestone' ? 'block' : 'empty' } : { known: true, name: 'minecraft:air', boundingBox: 'empty' } })
  const eye = { x: 0.5, y: 46.62, z: 0.5 }, mob = { entityType: 'minecraft:enderman', position: { x: 2.5, y: 45, z: 0.5 } }
  for (const name of ['nether_sprouts', 'warped_roots', 'warped_fungus', 'fire']) assert.ok(visibleAim(world(name), eye, mob, 3), name)
  assert.throws(() => visibleAim(world('cobblestone'), eye, mob, 3), { code: 'LOS_BLOCKED' })
})

test('a shelter built before its corners were filled is built anew, once, when the blocks carried cover it', async () => {
  const h = hunt({ blocks: 80 })
  for (let i = 0; i < 30 && !h.looked.length; i++) await h.step()
  const old = h.n.pearlPost.key
  delete h.n.pearlPost.pads
  await h.step(30000)
  assert.notEqual(h.n.pearlPost?.key, old)
  assert.ok(!h.n.pearlHoles.some(p => p.key === old))
  for (let i = 0; i < 40 && !h.n.pearlPost?.ready; i++) await h.step()
  assert.ok(h.n.pearlPost.ready)
  assert.notEqual(h.n.pearlPost.key, old)
  const again = h.n.pearlPost.key
  await h.step(30000)
  assert.equal(h.n.pearlPost?.key, again)
})

test('food running low does not take the Bot out among the endermen it has just drawn', async () => {
  const h = hunt()
  for (let i = 0; i < 40 && !h.looked.length; i++) await h.step()
  h.items[2].count = 7
  h.n.pearlHunt.lookAt = 100000 + 40 * 400
  await h.step()
  assert.ok(!h.n.returning)
  await h.step(60000)
  assert.equal(h.n.returning, 'supplies')
})
