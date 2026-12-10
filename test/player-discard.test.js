'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { throwable, leftovers, discardJunk, discarded } = require('../src/modes/player-discard')
const { createDiscard } = require('../src/inventory/discard')

const mc = name => `minecraft:${name}`
const inv = items => ({ known: true, items: items.map(([slot, name, count, extra = {}]) => ({ slot, name: mc(name), count, ...extra })) })
const alive = () => ({ phase: 'spawned', health: 20, profile: 'test', realm: { id: '1' }, connectionId: 'discard-test', startedAt: '2026-11-21T00:00:00Z', runtimeEntityId: '1', dimension: 'overworld', lifecycle: { deathId: 0 } })

test('throws whole rubble stacks and junk, keeps the reserve, valuables and the best tools', () => {
  const inventory = inv([
    [0, 'cobblestone', 64], [1, 'cobblestone', 64], [2, 'cobblestone', 40], [3, 'cobbled_deepslate', 64], [4, 'granite', 37],
    [5, 'dirt', 57], [6, 'diamond', 4], [7, 'raw_iron', 1], [8, 'coal', 3], [9, 'oak_sapling', 1], [10, 'spider_eye', 1],
    [11, 'wooden_sword', 1], [12, 'stone_sword', 1], [13, 'diamond_sword', 1], [14, 'diamond_pickaxe', 1, { maxDurability: 1561, durabilityUsed: 500 }],
    [15, 'stone_pickaxe', 1, { maxDurability: 131, durabilityUsed: 10 }], [16, 'arrow', 2], [17, 'white_wool', 7], [18, 'mutton', 1], [19, 'oak_planks', 4]
  ])
  const slots = throwable(inventory).map(stack => stack.slot).sort((a, b) => a - b)
  // 72 cobblestone stay (the starter house takes 68): the first 64 and part of
  // the second, so only the 40 is thrown whole; the dirt stack is partly
  // reserve so it is not thrown whole. The stone pickaxe stays as the spare.
  // The sapling stays: it grows the house's trees (dragon-saplings.js).
  assert.deepEqual(slots, [2, 3, 4, 10, 11, 12])
})

test('discardJunk throws, records where, and the drop planning skips those drops', async () => {
  const items = [[0, 'granite', 10], [1, 'diamond', 4]]
  let inventory = inv(items)
  const shared = {}
  const said = []
  const dropped = []
  const drop = async (slot, count) => { dropped.push([slot, count]); inventory = inv(items.filter(item => item[0] !== slot)); return { phase: 'completed' } }
  const thrown = await discardJunk({ drop, getInventory: () => inventory, getFeet: () => ({ x: 0.5, y: 0, z: 0.5 }), shared, say: text => said.push(text), now: () => 1000 })
  assert.equal(thrown, 1)
  assert.deepEqual(dropped, [[0, 10]])
  assert.match(said[0], /granite 10/)
  assert.equal(discarded(shared, { name: mc('granite'), position: { x: 2, y: 0, z: 0 } }, 2000), true)
  assert.equal(discarded(shared, { name: mc('diamond'), position: { x: 2, y: 0, z: 0 } }, 2000), false)
  assert.equal(discarded(shared, { name: mc('granite'), position: { x: 2, y: 0, z: 0 } }, 1000 + 11 * 60 * 1000), false)
})

test('the drop request counts only on the server answer and commits the emptied slot', async () => {
  const sent = [], committed = []
  const raws = { 3: { network_id: 5, count: 10, metadata: 0, has_stack_id: true, stack_id: 77, block_runtime_id: 0 } }
  let open = null
  const crafting = { rawItem: slot => raws[slot] ?? { network_id: 0, count: 0, metadata: 0, has_stack_id: false, block_runtime_id: 0 }, snapshot: () => ({ openContainer: open, pendingRequestId: null }), openInventory: async () => { open = { id: 1 } }, closeContainer: () => { open = null } }
  const discard = createDiscard({ client: { queue: (name, packet) => sent.push([name, packet]) }, getState: alive, crafting, allocateRequestId: () => -5, onInventory: delta => { committed.push(delta); raws[delta.slot] = structuredClone(delta.item) }, timeoutMs: 1000 })
  const pending = discard.drop(3)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(sent[0][0], 'item_stack_request')
  const action = sent[0][1].requests[0].actions[0]
  assert.equal(action.type_id, 'drop')
  assert.equal(action.count, 10)
  assert.equal(action.source.stack_id, 77)
  discard.applyPacket('item_stack_response', { responses: [{ status: 'ok', request_id: -5, containers: [{ slot_type: { container_id: 'hotbar_and_inventory' }, slots: [{ slot: 3, count: 0, item_stack_id: 0 }] }] }] })
  const result = await pending
  assert.equal(result.phase, 'completed')
  assert.equal(committed[0].slot, 3); assert.equal(committed[0].item.count, 0)
  assert.equal(committed[0].source, 'server_item_stack_response'); assert.equal(committed[0].fullRefresh, false)
  assert.equal(open, null)
})

test('a matching empty drop response may omit the ID, but a remaining stack still needs it', async () => {
  for (const [amount, count, expectedPhase] of [[4, 0, 'completed'], [3, 1, 'failed']]) {
    let item = { network_id: 5, count: 4, metadata: 0, has_stack_id: true, stack_id: 77, block_runtime_id: 0 }
    const crafting = { rawItem: () => item, snapshot: () => ({ openContainer: { id: 1 }, pendingRequestId: null }) }
    const discard = createDiscard({ client: { queue: () => {} }, getState: alive, crafting, allocateRequestId: () => -6,
      timeoutMs: 1000, onInventory: delta => { item = delta.item } })
    const pending = discard.drop(3, amount)
    discard.applyPacket('item_stack_response', { responses: [{ status: 'ok', request_id: -6, containers: [
      { slot_type: { container_id: 'hotbar_and_inventory' }, slots: [{ slot: 3, count }] }
    ] }] })
    assert.equal((await pending).phase, expectedPhase)
    assert.equal(item.count, expectedPhase === 'completed' ? 0 : 4)
  }
})

test('a rejected drop is not counted', async () => {
  const raws = { 0: { network_id: 5, count: 1, metadata: 0, has_stack_id: true, stack_id: 9, block_runtime_id: 0 } }
  const crafting = { rawItem: slot => raws[slot], snapshot: () => ({ openContainer: { id: 1 }, pendingRequestId: null }), openInventory: async () => {}, closeContainer: () => {} }
  const discard = createDiscard({ client: { queue: () => {} }, getState: alive, crafting, allocateRequestId: () => -7, timeoutMs: 1000 })
  const pending = discard.drop(0)
  await new Promise(resolve => setImmediate(resolve))
  discard.applyPacket('item_stack_response', { responses: [{ status: 'error', request_id: -7 }] })
  assert.equal((await pending).phase, 'rejected')
})

test('a junk slot replaced along the walk is checked again before discarding', async () => {
  let inventory = inv([[0, 'granite', 10]])
  const result = await discardJunk({
    drop: async () => assert.fail('a replacement stack cannot be discarded by the old list'),
    walk: async () => { inventory = inv([[0, 'raw_iron', 10]]); return true },
    getFeet: () => ({ x: 0.5, y: 0, z: 0.5 }),
    cells: () => new Map([[0, { x: 4, y: 0, z: 0 }]]),
    getInventory: () => inventory, shared: {}
  })
  assert.equal(result, 0)
})

test('throws from a walkable cell 3-6 m away and walks straight back; with no such cell it throws nothing', async () => {
  const items = [[0, 'granite', 10]]
  let inventory = inv(items)
  let feet = { x: 0.5, y: 0, z: 0.5 }
  const walks = [], drops = []
  const walk = async target => { walks.push(target); feet = { ...target }; return true }
  const drop = async slot => { drops.push({ slot, at: { ...feet } }); inventory = inv([]); return { phase: 'completed' } }
  const cells = new Map([[0, { x: 0, y: 0, z: 0 }], [1, { x: 1, y: 0, z: 0 }], [2, { x: 4, y: 0, z: 0 }], [3, { x: 9, y: 0, z: 0 }]])
  const thrown = await discardJunk({ drop, walk, cells: () => cells, getInventory: () => inventory, getFeet: () => feet, shared: {}, now: () => 0 })
  assert.equal(thrown, 1)
  assert.deepEqual(walks.map(target => target.x), [4.5, 0.5])
  assert.equal(drops[0].at.x, 4.5)
  inventory = inv(items)
  const said = []
  assert.equal(await discardJunk({ drop, walk, cells: () => new Map([[0, { x: 0, y: 0, z: 0 }]]), getInventory: () => inventory, getFeet: () => feet, shared: {}, say: text => said.push(text) }), 0)
  assert.match(said[0], /捨てる場所がありません/)
})

// Live 2026-12-03 04:20 JST: 13 stone pickaxes filled the bag and nothing could be thrown.
test('beyond two pickaxes of one tier, the ones with the fewest uses are thrown', () => {
  const { throwable } = require('../src/modes/player-discard')
  const items = Array.from({ length: 5 }, (_, i) => ({ slot: i, name: 'minecraft:stone_pickaxe', count: 1, maxDurability: 131, durabilityUsed: i * 10 }))
  const out = throwable({ known: true, items }).map(row => row.slot).sort()
  assert.deepEqual(out, [2, 3, 4])
})

// Live 2026-12-05 16:37-16:51 JST: up a pillar in a one-wide shaft, 36/36 slots, no walkable cell 3-6 m away.
test('with no walkable spot in reach the discard digs one four cells to a side, throws there and comes back', async () => {
  const items = [[0, 'granite', 10], [1, 'diamond', 4]]
  let inventory = inv(items), feet = { x: 10.5, y: 63, z: 20.5 }
  const shared = {}, said = [], dug = [], walked = []
  const drop = async slot => { inventory = inv(items.filter(item => item[0] !== slot)); return { phase: 'completed' } }
  const dig = async cell => { dug.push(cell); if (cell.x !== 6) return false; feet = { x: cell.x + 0.5, y: cell.y, z: cell.z + 0.5 }; return true }
  const walk = async to => { walked.push(to); feet = to; return true }
  const sealed = []
  const seal = async cell => { sealed.push(cell); return true }
  const thrown = await discardJunk({ drop, walk, dig, seal, cells: () => new Map(), getInventory: () => inventory, getFeet: () => feet, shared, say: text => said.push(text), now: () => 1000 })
  assert.equal(thrown, 1)
  assert.deepEqual(dug.map(c => [c.x, c.y, c.z]), [[14, 63, 20], [6, 63, 20]])
  assert.deepEqual(sealed, [{ x: 9, y: 63, z: 20 }], 'the side is closed at its mouth after the throw')
  assert.deepEqual(walked.at(-1), { x: 10.5, y: 63, z: 20.5 }, 'back where it stood')
  assert.ok(said.some(text => /横へ掘った \(6, 63, 20\)/.test(text)), said.join('\n'))
})

test('with no spot and no dig the discard still says so and throws nothing', async () => {
  const inventory = inv([[0, 'granite', 10]])
  const said = []
  const thrown = await discardJunk({ drop: async () => ({ phase: 'completed' }), walk: async () => true, cells: () => new Map(), getInventory: () => inventory, getFeet: () => ({ x: 0.5, y: 0, z: 0.5 }), shared: {}, say: text => said.push(text), now: () => 1000 })
  assert.equal(thrown, 0)
  assert.match(said[0], /捨てる場所がありません/)
})

// Live 2026-12-05 17:16-17:22 JST: the same stacks thrown from the same side again and again, each walk there taking the
// last throw up.
test('a spot where something was thrown in the last ten minutes is not thrown from again', async () => {
  const items = [[0, 'granite', 10], [1, 'tuff', 11]]
  let inventory = inv(items), feet = { x: 0.5, y: 0, z: 0.5 }
  const shared = { playerDiscards: [{ x: 4.5, y: 0, z: 0.5, names: [mc('granite')], until: 10 * 60 * 1000 }] }
  const walked = []
  const cells = () => new Map([['4,0,0', { x: 4, y: 0, z: 0 }], ['0,0,5', { x: 0, y: 0, z: 5 }]])
  const drop = async slot => { inventory = inv(items.filter(item => item[0] !== slot)); return { phase: 'completed' } }
  const walk = async to => { walked.push(to); feet = to; return true }
  const thrown = await discardJunk({ drop, walk, cells, getInventory: () => inventory, getFeet: () => feet, shared, say: () => {}, now: () => 70000 })
  assert.ok(thrown > 0)
  assert.deepEqual(walked[0], { x: 0.5, y: 0, z: 5.5 }, 'the fresh spot, not the one thrown from before')
})

test('a stone pickaxe whose wear was not received stays as the spare beside a diamond one', () => {
  const { throwable } = require('../src/modes/player-discard')
  const inventory = { known: true, items: [
    { slot: 0, name: 'minecraft:diamond_pickaxe', count: 1, maxDurability: 1561, durabilityUsed: 10 },
    { slot: 1, name: 'minecraft:stone_pickaxe', count: 1 },
    { slot: 2, name: 'minecraft:wooden_pickaxe', count: 1 }
  ] }
  const thrown = throwable(inventory).map(item => item.name)
  assert.ok(!thrown.includes('minecraft:stone_pickaxe'))
  assert.ok(thrown.includes('minecraft:wooden_pickaxe'))
})

test('the last rock pickaxe stays while it has a use, even worn, beside a diamond one kept from rock', () => {
  // Live 2026-12-10 10:20:58 JST: the only stone pickaxe went out with the netherrack and every dig was refused after.
  const worn = inv([[0, 'netherrack', 64], [1, 'netherrack', 64], [2, 'diamond_pickaxe', 1, { maxDurability: 1561, durabilityUsed: 1439 }], [3, 'stone_pickaxe', 1, { maxDurability: 131, durabilityUsed: 130 }]])
  assert.equal(throwable(worn).some(stack => stack.slot === 3), false)
  // Two worn stone picks: the one with more uses stays, the other goes.
  const two = inv([[2, 'diamond_pickaxe', 1, { maxDurability: 1561, durabilityUsed: 0 }], [3, 'stone_pickaxe', 1, { maxDurability: 131, durabilityUsed: 130 }], [4, 'stone_pickaxe', 1, { maxDurability: 131, durabilityUsed: 129 }], [5, 'iron_pickaxe', 1, { maxDurability: 250, durabilityUsed: 50 }]])
  const thrown = throwable(two).map(stack => stack.slot)
  assert.equal(thrown.includes(5), false)
  // A broken one (no use left) is not kept by this rule.
  const broken = inv([[2, 'diamond_pickaxe', 1, { maxDurability: 1561, durabilityUsed: 0 }], [3, 'stone_pickaxe', 1, { maxDurability: 131, durabilityUsed: 131 }], [4, 'stone_pickaxe', 1, { maxDurability: 131, durabilityUsed: 10 }]])
  assert.equal(throwable(broken).some(stack => stack.slot === 4), false)
})

test('raw leather is never a leftover; leather armour still is', () => {
  // Live 2026-12-10 12:59:37 / 13:00:47 JST: leather went out twice while the Bot wore no armour.
  assert.deepEqual(leftovers(inv([[0, 'leather', 2], [1, 'netherrack', 64]])), [])
  assert.deepEqual(leftovers(inv([[0, 'leather', 2], [1, 'leather_boots', 1]])).map(s => s.name), ['minecraft:leather_boots'])
})
