'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { createSerializer, createDeserializer } = require('bedrock-protocol/src/transforms/serializer')
const { createInteractions } = require('../src/actions/interactions')
const { confirmSpawn, adoptWaterguard } = require('../src/modes/house/waterguard-home')
const { bedOf } = require('../src/modes/house/house-spawn')
const { accessLayout } = require('../src/modes/house/waterguard-access')
const { liveScope } = require('../src/modes/house/waterguard-journal')
const { waterguardWorld } = require('./helpers/waterguard-world')
const { starterWorld } = require('./helpers/waterguard-starter-world')
const model = require('../src/modes/house/waterguard-blueprint')

// Real bed use and the pinned protocol's decoded spawn notification. The
// fixture peer supplies packets and walking; no request is a spawn receipt.
function fixture (t, w = waterguardWorld()) {
  const bed = bedOf(w.origin), shared = {}, writes = [], transactions = [], packets = []
  let clock = 1000, cancelled = false, running = false, onUse = () => {}, onWait = () => {}
  let feet = { ...accessLayout(w.origin).bottom }
  const registry = require('prismarine-registry')('bedrock_1.26.60')
  const getBlock = (x, y, z) => {
    const block = w.getBlock(x, y, z), definition = registry.blocksByName[block.name.replace(/^minecraft:/, '')]
    let runtimeId = definition.defaultState
    if (block.name === 'minecraft:bed') for (let id = definition.minStateId; id <= definition.maxStateId; id++) {
      if (Object.entries(registry.blockStates[id].states).every(([key, v]) => v.value === block.properties[key])) { runtimeId = id; break }
    }
    return { ...block, position: { x, y, z }, runtimeId }
  }
  const raw = { phase: 'spawned', gameMode: 'survival', profile: 'spawn-test', realm: { id: 'realm' }, connectionId: 'connection', startedAt: '2026-11-29T00:00:00.000Z',
    runtimeEntityId: '41', lifecycle: { deathId: 0 }, health: 20, dimension: 'overworld', selectedSlot: 0, rawSelectedSlot: 0, inventory: { known: true, items: [] } }
  const state = () => ({ ...raw, position: { ...feet, y: feet.y + 1.62 } })
  const empty = { network_id: 0, count: 0, metadata: 0, has_stack_id: false, block_runtime_id: 0, extra: { has_nbt: false, can_place_on: [], can_destroy: [] } }
  const crafting = { rawItem: () => structuredClone(empty), snapshot: () => ({ authority: true, inventoryKnown: true, inventory: [] }), applyPacket () {} }
  const input = { stats: () => ({ running, target: null }), lookAt () {}, start: () => { running = true }, stop: () => { running = false },
    sendTransaction: (packet, options) => { transactions.push(structuredClone(packet)); options.onSent(); onUse() } }
  const interactions = createInteractions({ client: { queue: (name, packet) => packets.push({ name, packet }) }, getState: state, world: { getBlock }, crafting, getInput: () => input, timeoutMs: 1000 })
  t.after(() => interactions.cancel('Test complete'))
  const encoder = createSerializer('1.26.60'), decoder = createDeserializer('1.26.60')
  const receive = (overrides = {}) => {
    const wire = encoder.createPacketBuffer({ name: 'set_spawn_position', params: { spawn_type: 'player', player_position: { ...bed }, dimension: 0, world_position: { x: 0, y: 64, z: 0 }, ...overrides } })
    const packet = decoder.parsePacketBuffer(wire).data.params
    shared.lastSpawnSet = { type: packet.spawn_type, position: packet.player_position ?? packet.world_position, dimension: packet.dimension, at: clock }
  }
  const progress = { origin: w.origin, operational: true, verifiedPairs: model.chestPairs(w.origin).slice(0, 2).map(pair => pair[0].position) }
  const ctx = { shared, root: 'unused-spawn-fixture', memory: { early: {} }, getBlock, getFeet: () => ({ ...feet }),
    runtime: { raw: state }, operations: { interactions }, hands: { walk: async at => { feet = { ...at }; return true } },
    cancelled: () => cancelled, now: () => clock, sleep: async ms => { clock += ms; onWait() }, log () {},
    writeWaterguardHome: async (file, data) => { writes.push({ file, data: structuredClone(data) }) }, saveMine: async () => true }
  return { ctx, progress, shared, bed, raw, writes, transactions, packets, receive, use: fn => { onUse = fn }, wait: fn => { onWait = fn }, cancel: () => { cancelled = true } }
}

test('the real starter bed can sleep through a night before registration, preserving only a fresh spawn receipt', async t => {
  const f = fixture(t, starterWorld())
  const { nightHome } = require('../src/modes/dragon-night')
  f.ctx.runtime.hostiles = () => []
  f.shared.expeditionStarterOnly = true
  f.progress.starter = { ready: false }
  f.ctx.memory.early.waterguard = f.progress
  let day = 10500
  const step = () => nightHome(f.ctx, { clock: () => ({ time: day, source: 'server_sync_world_clocks' }),
    sleep: f.ctx.sleep, rest: { enterNight: async () => ({ way: 'pit' }) } })
  f.use(() => { f.receive(); day = 24010 })
  const beforeDusk = await step()
  assert.equal(beforeDusk.wait?.code, 'DAWN')
  assert.equal(beforeDusk.way, 'bedside')
  day = 11530
  assert.equal((await step()).wait?.code, 'DAWN')
  assert.equal(f.transactions.length, 0)
  day = 12600
  assert.match((await step()).reason, /朝になりました/)
  assert.equal(f.transactions.length, 1)
  assert.equal(f.ctx.memory.early.spawnReady, undefined)
  assert.equal(f.writes.length, 0)
  assert.equal(await adoptWaterguard(f.ctx, f.progress), true)
  assert.equal(f.transactions.length, 1, 'the server need not announce the same spawn twice')
  assert.equal(f.progress.spawnReceipt.scope, liveScope(f.ctx))
  assert.equal(f.writes.length, 2)
})

test('a threat at an unfinished house or an unknown bed half sends the Bot to shelter instead', async t => {
  const f = fixture(t, starterWorld()), read = f.ctx.getBlock
  f.shared.expeditionStarterOnly = true
  f.progress.starter = { ready: false }
  f.ctx.memory.early.waterguard = f.progress
  const step = () => require('../src/modes/dragon-night').nightHome(f.ctx, { clock: () => ({ time: 12600, source: 'server_sync_world_clocks' }),
    sleep: f.ctx.sleep, rest: { enterNight: async () => ({ way: 'pit' }) } })
  f.ctx.runtime.hostiles = () => [{ entityType: 'minecraft:creeper', alive: true, position: f.bed }]
  assert.equal((await step()).way, 'pit')
  f.ctx.runtime.hostiles = () => []
  f.ctx.getBlock = (x, y, z) => x === f.bed.x - 1 && z === f.bed.z && y === f.bed.y ? { known: false } : read(x, y, z)
  assert.equal((await step()).way, 'pit')
  assert.equal(f.transactions.length, 0)
})

test('new-home adoption requires a fresh decoded player spawn notice from the bed-use scope', async t => {
  const f = fixture(t)
  f.use(() => f.receive())
  assert.equal(await adoptWaterguard(f.ctx, f.progress), true)
  assert.equal(f.transactions.length, 1)
  assert.deepEqual(f.transactions[0].data.block_position, f.bed)
  assert.equal(f.writes.length, 2, 'public house and base records follow the received spawn')
  assert.equal(f.progress.spawnReceipt.type, 'player')
  assert.equal(f.progress.spawnReceipt.dimension, 0)
  assert.equal(f.progress.spawnReceipt.scope, liveScope(f.ctx))
  assert.equal(f.shared.playerHouse.spawn, true)
})

test('the dry starter bed is actually usable inside its walls and keeps its wooden-entry stage on adoption', async t => {
  const f = fixture(t, starterWorld())
  f.use(() => f.receive())
  assert.equal(await adoptWaterguard(f.ctx, f.progress), true)
  assert.equal(f.transactions.length, 1)
  assert.deepEqual(f.transactions[0].data.block_position, f.bed)
  assert.equal(f.writes[0].data.origin.constructionStage, 'starter')
  assert.equal(f.shared.playerHouse.origin.constructionStage, 'starter')
  assert.equal(f.progress.spawnReceipt.type, 'player')
})

test('a cached matching notice and the actual bed-use request alone cannot adopt a new home', async t => {
  const f = fixture(t)
  f.receive()
  f.shared.lastSpawnSet.at = 50000
  assert.equal(await adoptWaterguard(f.ctx, f.progress), false)
  assert.equal(f.transactions.length, 1, 'the cached receipt does not bypass real bed use')
  assert.equal(f.writes.length, 0)
  assert.equal(f.progress.spawnReceipt, undefined)
})

test('fresh world-spawn, other-dimension and vertically distant notices are rejected', async t => {
  for (const change of [{ spawn_type: 'world' }, { dimension: 1 }, { player_position: { x: 102, y: 90, z: 108 } }]) {
    const f = fixture(t)
    f.use(() => f.receive(change))
    assert.equal(await confirmSpawn(f.ctx, f.progress), false, JSON.stringify(change))
    assert.equal(f.progress.spawnReceipt, undefined)
  }
})

test('a new connection or cancellation during use cannot authorize adoption or a wake action in the new scope', async t => {
  for (const change of ['connection', 'cancel']) {
    const f = fixture(t)
    f.use(() => { if (change === 'connection') f.raw.connectionId = 'next-connection'; else f.cancel(); f.receive() })
    assert.equal(await adoptWaterguard(f.ctx, f.progress), false)
    assert.equal(f.writes.length, 0)
    assert.equal(f.packets.some(p => p.name === 'player_action' && p.packet.action === 'stop_sleeping'), false)
  }
})

test('an unrelated first spawn notification does not hide the later correct player receipt', async t => {
  const f = fixture(t)
  f.use(() => f.receive({ spawn_type: 'world' }))
  f.wait(() => f.receive())
  assert.equal(await confirmSpawn(f.ctx, f.progress), true)
  assert.equal(f.progress.spawnReceipt.type, 'player')
})

// Live 2026-12-09 19:15-19:17 and 19:39-19:43 JST: a repair took the finished base back through its checks and the
// adoption touched the bed again, waiting for a notice the server does not send for the same point.
test('an adopted base whose bed still stands keeps its confirmed spawn without touching the bed again', async t => {
  const f = fixture(t)
  f.use(() => f.receive())
  assert.equal(await adoptWaterguard(f.ctx, f.progress), true)
  assert.equal(f.transactions.length, 1)
  f.use(() => {})
  assert.equal(await confirmSpawn(f.ctx, f.progress), true)
  assert.equal(await adoptWaterguard(f.ctx, f.progress, { complete: true }), true)
  assert.equal(f.transactions.length, 1, 'no second bed use')
  const fresh = fixture(t)
  fresh.progress.spawnReceipt = { type: 'player', dimension: 0, position: { ...fresh.bed }, at: 1, scope: 'old' }
  assert.equal(await confirmSpawn(fresh.ctx, fresh.progress), false, 'a receipt without the adoption is not enough')
})
