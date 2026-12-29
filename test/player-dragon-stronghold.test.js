'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createDragonStronghold } = require('../src/modes/dragon-stronghold')
const { active, frames, intersection, portalFromFrame, miningTarget } = require('../src/modes/dragon-stronghold-navigation')
const { dragonItemPlan } = require('../src/actions/dragon-item-use')
const { createMining } = require('../src/actions/mining')

const AIR = { name: 'minecraft:air', known: true, boundingBox: 'empty', runtimeId: 0, extra: [] }
const block = (name, id, properties = {}) => ({ name: 'minecraft:' + name, runtimeId: id, known: true, boundingBox: 'block', properties, extra: [] })
function world () {
  const map = new Map()
  const set = (p, b) => map.set([p.x, p.y, p.z].join(','), b)
  const get = (x, y, z) => map.get([x, y, z].join(',')) ?? AIR
  return { set, get }
}

test('stronghold triangulation requires forward, separated measurements and a usable baseline', () => {
  const first = { x: 0, z: 0, dx: 1, dz: 0 }
  assert.deepEqual(intersection(first, { x: 40, z: 60, dx: 0.8, dz: -0.6 }), { x: 120, z: 0 })
  assert.equal(intersection(first, { x: 40, z: 60, dx: -0.8, dz: 0.6 }), null)
  assert.equal(intersection(first, { x: 0, z: 50, dx: 1, dz: 0 }), null)
  assert.equal(intersection(first, { x: 1, z: 2, dx: 0, dz: -1 }), null)
})

test('a complete ring is distinct from nine received active portal cells', () => {
  const { set, get } = world(), c = { x: -44, y: -32, z: 53 }, ring = frames(c)
  for (const p of ring.slice(1)) set(p, block('end_portal_frame', 20))
  assert.equal(portalFromFrame(get, ring[1]), null)
  set(ring[0], block('end_portal_frame', 20))
  for (const p of ring) assert.deepEqual(portalFromFrame(get, p), c)
  assert.equal(active(get, c), false)
  for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) set({ x: c.x + dx, y: c.y, z: c.z + dz }, block('end_portal', 21))
  assert.equal(active(get, c), true)
  set(c, { known: false, name: 'minecraft:end_portal' })
  assert.equal(active(get, c), false)
})

test('an eye can be used only on an observed empty portal frame and cannot be thrown', () => {
  const p = { x: 1, y: 0, z: 0 }, { set, get } = world(), item = 'minecraft:ender_eye', raw = { count: 4, stack_id: 10 }
  const env = { world: { getBlock: get }, state: { dimension: 'overworld', position: { x: 0.5, y: 1.62, z: 0.5 }, inventory: { known: true } }, inventory: { inventoryKnown: true, inventory: [{ name: item, slot: 3, count: 4, stackId: 10 }] }, raw, lineOfSight: () => {} }
  assert.throws(() => dragonItemPlan({ item, slot: 3 }, env), /ポータル枠/)
  assert.throws(() => dragonItemPlan({ item, slot: 3, position: p }, env))
  set(p, block('end_portal_frame', 20, { end_portal_eye_bit: 0 }))
  const plan = dragonItemPlan({ item, slot: 3, position: p }, env)
  assert.ok(!plan.airUse)
  assert.equal(plan.blockRuntimeId, 20)
  assert.equal(plan.clickPos.y, 13 / 16)
  set(p, block('end_portal_frame', 21, { end_portal_eye_bit: 1 }))
  assert.throws(() => dragonItemPlan({ item, slot: 3, position: p }, env))
  env.state.dimension = 'nether'
  assert.throws(() => dragonItemPlan({ item, slot: 3 }, env))
})

test('the real mining preview admits exact stronghold blocks only with an Overworld pickaxe', () => {
  const { get, set } = world(), p = { x: 1, y: 65, z: 0 }
  set({ x: 0, y: 64, z: 0 }, block('stone', 5))
  const state = { phase: 'spawned', dimension: 'overworld', gameMode: 'survival', position: { x: 0.5, y: 66.62, z: 0.5 }, health: 20, inventory: { known: true, items: [] }, selectedSlot: 0, heldItem: { name: 'minecraft:diamond_pickaxe' } }
  const mining = createMining({ world: { getBlock: get }, getState: () => state, getInput: () => ({}) })
  for (const name of ['mob_spawner', 'stone_bricks', 'cracked_stone_bricks', 'mossy_stone_bricks']) {
    const b = block(name, 4), target = miningTarget(p, b)
    set(p, b)
    assert.equal(mining.preview([p]).ready, false)
    assert.equal(mining.preview([target]).ready, true)
    assert.equal(mining.preview([{ ...target, expectedRuntimeId: 2 }]).ready, false)
    set(p, { ...b, protected: true })
    assert.equal(mining.preview([target]).ready, false)
  }
  const b = block('mob_spawner', 4), t = miningTarget(p, b)
  set(p, b)
  state.heldItem = null
  assert.equal(mining.preview([t]).ready, false)
  state.heldItem = { name: 'minecraft:iron_pickaxe' }
  state.dimension = 'nether'
  assert.equal(mining.preview([t]).ready, false)
})

test('missing solid portal evidence after rejoin cannot trigger portal entry', async () => {
  const portal = { x: 2, y: 40, z: 7 }, { get, set } = world()
  for (const f of frames(portal)) set(f, block('end_portal_frame', 2, { end_portal_eye_bit: 0 }))
  let calls = 0
  const job = createDragonStronghold({
    shared: {}, getFeet: () => ({ x: 5.5, y: 41, z: 7.5 }), hands: {}, getBlock: get, operations: {},
    cancelled: () => false, runtime: { raw: () => ({ dimension: 'overworld' }), enterEndPortal: () => calls++ }
  })
  const result = await job.enter({ stronghold: { prepared: true, portal } })
  assert.equal(result.phase, 'waiting')
  assert.equal(calls, 0)
})

test('confirmed outer stone approach crosses a filled frame beside lava using the actual physics at both elevations', () => {
  const { portalEntry } = require('../src/movement/end-portal-entry')
  for (const floorY of [63, 64]) {
    let valid = true
    const surface = { getBlock (x, y, z) {
      const name = y <= 62 ? 'stone' : y === 63 && x >= 1 ? 'lava' : y <= floorY && x < 0 ? 'stone' :
        y === 64 && x === 0 ? 'end_portal_frame' : y === 64 && x >= 1 ? 'end_portal' : 'air'
      const properties = name === 'end_portal_frame' ? { end_portal_eye_bit: valid ? 1 : 0, 'minecraft:cardinal_direction': 'south' } : name === 'lava' ? { liquid_depth: 0 } : {}
      return { ...block(name, 1, properties), position: { x, y, z }, boundingBox: ['air', 'lava', 'end_portal'].includes(name) ? 'empty' : 'block' }
    } }
    const state = { phase: 'spawned', health: 20, gameMode: 'survival', dimension: 'overworld', position: { x: -0.5, y: floorY + 2.62, z: 0.5 }, positionSource: 'server_post_move', rotation: { yaw: 0, pitch: 0 } }
    const make = () => portalEntry(surface, state, { x: 1, y: 64, z: 0 }, '1.26.60').stepper
    let frame
    const stepper = make()
    do { frame = stepper.next() } while (!frame.settled)
    assert.equal(frame.phase, 'awaiting_server_confirmation')
    const interrupted = make(); valid = false
    assert.throws(() => interrupted.next())
  }
})

test('a displaced outpost builder returns to the received bed floor rather than aiming at raised portal stairs', async () => {
  const { get, set } = world(), portal = { x: 0, y: 8, z: 0 }, bed = { x: 5, y: 6, z: 2 }
  for (let x = -6; x <= 17; x++) for (let z = -5; z <= 5; z++) set({ x, y: 5, z }, block('stone_bricks', 1))
  for (const p of frames(portal)) set(p, block('end_portal_frame', 2, { end_portal_eye_bit: 0 }))
  set(bed, block('bed', 3))
  const s = { departed: true, kitReady: true, portal, bed, spawnAt: 123, stair: { entered: true } }
  const record = { stage: 'stronghold', stronghold: s }
  let feet = { x: 14.5, y: 6, z: 1.5 }, opened = 0
  const moves = [], ctx = { shared: { expeditionStarterOnly: true }, getFeet: () => feet, getBlock: get,
    where: () => ({ ...feet, y: feet.y + 1.62 }), cancelled: () => false,
    runtime: { raw: () => ({ dimension: 'overworld' }), inventory: () => ({ known: true, items: [] }) },
    operations: { quarry: { travelStatus: () => ({ busy: false }) } },
    hands: { walk: async p => { moves.push(p); if (p.y !== 6 || p.z !== 2.5 || p.x !== 4.5) return false
      feet = p; return true } },
    storage: { chest: async () => { opened++; return null } } }
  const bot = createDragonStronghold(ctx)
  await bot.step(record)
  assert.deepEqual(moves[0], { x: 4.5, y: 6, z: 2.5 })
  assert.equal(opened, 0)
  await bot.step(record)
  assert.equal(opened, 1)
  assert.equal(s.outpostChest, undefined)
})

test('loss of all blaze material goes back to the Nether while retaining a discovered stronghold', async () => {
  const record = { stage: 'stronghold', stronghold: { surface: { x: 42, y: 63, z: 2 } }, nether: { homeGate: { x: 2, y: 63, z: 2 } } }
  const job = createDragonStronghold({
    shared: {}, getFeet: () => ({ x: 3, y: 63, z: 2 }), hands: {}, getBlock: () => AIR, operations: {},
    cancelled: () => false, runtime: { raw: () => ({ dimension: 'overworld' }), inventory: () => ({ known: true, items: [] }) }
  })
  await job.step(record)
  assert.equal(record.stage, 'nether')
  assert.equal(record.stronghold.resumeSurface, true)
  assert.deepEqual(record.stronghold.surface, { x: 42, y: 63, z: 2 })
})

test('made, the eyes wait at home while the kit is got, and come out again before the Bot sets off', async () => {
  const origin = { x: 100, y: 64, z: 100 }, chestAt = { x: 103, y: 64, z: 103 }
  const items = [{ name: 'minecraft:ender_eye', count: 14, slot: 0 }, { name: 'minecraft:bed', count: 1, slot: 1 }]
  const slots = Array(54).fill(null)
  const seen = new Map([[`${chestAt.x},${chestAt.y},${chestAt.z}`, slots]])
  const asked = []
  let kitDone = false
  const supplies = {
    store: async (pos, name, amount) => { const row = items.find(r => r.name === 'minecraft:' + name); slots[0] = { name: row.name, count: row.count }; row.count = 0; asked.push(['store', name, amount]); return { done: true, reason: 'stored' } },
    acquire: async (name, amount) => { asked.push(['acquire', name, amount]); const row = items.find(r => r.name === name); row.count = slots[0].count; slots[0] = null; return { done: true, reason: 'taken' } },
    prepare: async kind => { asked.push(['prepare', kind]); return kitDone ? { done: true } : { done: false, reason: 'kit' } }
  }
  const shared = { playerHouse: { origin }, playerBase: chestAt, playerChestMemory: { seen }, dragonHomeWalk: null }
  const job = createDragonStronghold({
    shared, getFeet: () => ({ x: 103.5, y: 64, z: 104.5 }), hands: {}, getBlock: () => AIR, operations: {}, supplies,
    cancelled: () => false,
    runtime: { raw: () => ({ dimension: 'overworld', gameRules: { keepinventory: true } }), inventory: () => ({ known: true, items }) }
  })
  const record = { stage: 'stronghold', stronghold: {}, nether: {} }
  // The walk home is taken as made (the stash's `approach`).
  const bank = require('../src/modes/valuables-bank')
  const real = bank.stash
  bank.stash = (ctx, n, near, opts) => real(ctx, n, near, { ...opts, approach: async () => true })
  try {
    await job.step(record)
    assert.deepEqual(asked[0], ['store', 'ender_eye', 14])
    assert.equal(items[0].count, 0)
    await job.step(record)
    assert.deepEqual(asked.at(-1), ['prepare', 'end'])
    kitDone = true
    await job.step(record)
    assert.deepEqual(asked.at(-1), ['acquire', 'minecraft:ender_eye', 14])
    assert.equal(record.stronghold.departed, undefined)
    await job.step(record)
    assert.equal(record.stronghold.departed, true)
  } finally { bank.stash = real }
})

test('the real interaction controller emits only click_block on the exact empty frame, never receipt on send', async () => {
  const { createInteractions } = require('../src/actions/interactions')
  const p = { x: 1, y: 64, z: 0 }, { set, get } = world(), item = 'minecraft:ender_eye'
  const raw = { network_id: 381, count: 12, metadata: 0, has_stack_id: true, stack_id: 33, block_runtime_id: 0 }
  const state = { phase: 'spawned', gameMode: 'survival', runtimeEntityId: '31', health: 20, dimension: 'overworld',
    position: { x: 0.5, y: 65.62, z: 0.5 }, selectedSlot: 0, inventory: { known: true } }
  const sent = []
  const input = { stats: () => ({ running: true }), lookAt () {}, start () {}, stop () {},
    sendTransaction: (tx, hooks) => { sent.push(tx.data); hooks.onSent() } }
  const crafting = { applyPacket () {}, rawItem: () => raw, snapshot: () => ({ authority: true, inventoryKnown: true,
    inventory: [{ slot: 0, name: item, count: 12, stackId: 33 }] }) }
  const controller = createInteractions({ client: { queue () {} }, getInput: () => input,
    getState: () => state, world: { getBlock: get }, crafting })
  const use = position => controller.useDragonItem({ item, slot: 0, position })
  assert.throws(() => use(), /ポータル枠/)
  for (const b of [AIR, { known: false }, block('end_portal_frame', 24), block('end_portal_frame', 25, { end_portal_eye_bit: 1 })]) {
    set(p, b)
    assert.throws(() => use(p))
  }
  assert.equal(sent.length, 0)
  set(p, block('end_portal_frame', 24, { end_portal_eye_bit: false }))
  const result = await use(p)
  assert.equal(sent.length, 1)
  assert.equal(sent[0].action_type, 'click_block')
  assert.deepEqual(sent[0].block_position, p)
  assert.equal(sent[0].block_runtime_id, 24)
  assert.equal(result.serverConfirmed, false)
})

test('ordinary sulfur and cinnabar are allowed solely for exact, guarded stronghold steps', () => {
  const { get, set } = world(), p = { x: 1, y: 65, z: 0 }
  set({ x: 0, y: 64, z: 0 }, block('stone', 5))
  const state = { phase: 'spawned', dimension: 'overworld', gameMode: 'survival', position: { x: 0.5, y: 66.62, z: 0.5 },
    health: 20, inventory: { known: true, items: [] }, selectedSlot: 0, heldItem: { name: 'minecraft:diamond_pickaxe' } }
  const mining = createMining({ world: { getBlock: get }, getState: () => state, getInput: () => ({}) })
  for (const name of ['cinnabar', 'sulfur']) {
    const b = block(name, 13)
    set(p, b)
    const exact = { ...miningTarget(p, b), travelStep: true }
    assert.equal(mining.preview([p]).ready, false)
    assert.equal(mining.preview([exact]).ready, true, name)
    assert.equal(mining.preview([{ ...exact, travelStep: false }]).ready, false)
    assert.equal(mining.preview([{ ...exact, expectedRuntimeId: 14 }]).ready, false)
    for (const change of [{ natural: false }, { protected: true }, { extra: [block('water', 19)] }, { known: false }]) {
      set(p, { ...b, ...change })
      assert.equal(mining.preview([exact]).ready, false)
    }
    set(p, b)
    set({ ...p, y: 66 }, block('sulfur_spike', 15))
    assert.equal(mining.preview([exact]).ready, false)
    set({ ...p, y: 66 }, AIR)
  }
})
