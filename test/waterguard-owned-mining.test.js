'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { createMining } = require('../src/actions/mining')
const { createInput } = require('../src/movement/input')
const removal = require('../src/actions/waterguard-owned-removal')
const model = require('../src/modes/house/waterguard-blueprint')
const starter = require('../src/modes/house/waterguard-starter-blueprint')
const { received, key } = require('./helpers/waterguard-world')
const { nearbyStands } = require('../src/modes/house/waterguard-placement-plan')

function fixture (t, sourceId = 'lower_slab-1-4-8', { verifier = true } = {}) {
  const origin = { x: 0, y: 64, z: 0, rotation: 0, blueprint: model.ID, constructionStage: 'starter' }
  const dry = starter.plan(origin), full = model.plan(origin), step = dry.byId.get(sourceId), blocks = new Map(), air = received('air'), ground = received('stone'), packets = []
  let runtimeId = 190000
  const put = (at, block) => blocks.set(key(at), { ...block, runtimeId: runtimeId++ })
  const getBlock = (x, y, z) => blocks.get(`${x},${y},${z}`) ?? (y < origin.y ? ground : air)
  for (const placement of [...full.floor, ...dry.steps]) for (const cell of placement.expectedCells) put(cell.position, received(cell.nativeItem, model.propertiesFor(cell)))
  const block = getBlock(step.position.x, step.position.y, step.position.z)
  const target = { ...step.position, accessPreparation: 'waterguard_temporary', sourceId, origin, blueprintHash: starter.HASH,
    expectedName: block.name, expectedRuntimeId: block.runtimeId, ownershipKey: removal.ownershipKey(origin, sourceId) }
  const feet = nearbyStands(getBlock, step.position, { x: 13.5, y: 65, z: 9.5 }).find(feet => feet.y === 65 && removal.temporaryAim({ eye: { ...feet, y: feet.y + 1.62 }, target, world: { getBlock } }))
  assert.ok(feet, `received floor stand for ${sourceId}`)
  const pick = { slot: 0, name: 'minecraft:stone_pickaxe', count: 1, durabilityKnown: true, durabilityRemaining: 40 }
  const state = { phase: 'spawned', profile: 'bot', realm: { id: 'realm' }, connectionId: 'connection', startedAt: '2026-11-29T00:00:00.000Z', runtimeEntityId: '41', dimension: 'overworld', lifecycle: { deathId: 1 },
    gameMode: 'survival', position: { ...feet, y: feet.y + 1.62 }, rotation: { yaw: 0, pitch: 0 }, health: 20, inventory: { known: true, items: [pick] }, selectedSlot: 0, heldItem: pick }
  const checkpoint = { version: 1, blueprint: model.ID, hash: model.HASH, origin,
    starter: { version: 1, hash: starter.HASH, ready: true, owned: [sourceId], upgrade: { started: true, completed: false } },
    pending: { action: 'remove', stepId: `remove:${sourceId}`, position: { ...step.position }, scope: removal.temporaryScope(state) } }
  const shared = { playerWaterguard: checkpoint }
  const input = createInput({ version: '1.26.60', startGame: { current_tick: 1n, player_gamemode: 'survival', server_authoritative_block_breaking: true }, client: { queue: (name, params) => packets.push({ name, params }) }, getState: () => state })
  const mining = createMining({ getState: () => state, world: { getBlock }, getInput: () => input,
    ...(verifier ? { verifyOwnedWaterguardTemporary: (state, target, block) => removal.verifyOwnedWaterguardTemporary({ shared, state, target, block, getBlock }) } : {}) })
  const notify = () => mining.applyPacket('update_block', { position: step.position, block_runtime_id: 0 })
  t.after(() => { mining.stop('cleanup'); input.stop() })
  return { origin, dry, full, step, state, checkpoint, shared, target, getBlock, put, blocks, packets, input, mining, notify, air }
}

test('owned slab, wooden door and cobble use the real mining controller and partial-face input, completing only on received air', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  for (const id of ['lower_slab-1-4-8', 'starter-door-lower', 'starter-wall-2-1-7']) {
    const f = fixture(t, id)
    assert.equal(f.mining.preview([f.target]).ready, true, id)
    assert.deepEqual(f.packets, [], 'preview never sends an action')
    f.mining.start([f.target]); t.mock.timers.tick(50)
    assert.ok(f.packets.some(packet => packet.params.block_action?.some(action => action.action === 'start_break')))
    f.notify(); await Promise.resolve()
    assert.equal(f.mining.snapshot().phase, 'mining', 'a packet without changed received terrain is insufficient')
    for (const at of f.step.cells) f.put(at, f.air)
    f.notify(); await Promise.resolve()
    const result = f.mining.snapshot()
    assert.equal(result.phase, 'completed', JSON.stringify(result))
    assert.equal(result.serverConfirmed, true)
    assert.equal(result.collected, false, 'demolition does not assert pickup of its drops')
    assert.equal(result.confirmedBy, 'received_block_air')
  }
})

test('temporary metadata never admits equipment, unrelated blocks, batches or unowned/stale intentions', t => {
  const f = fixture(t)
  assert.equal(f.mining.preview([f.step.position]).ready, false, 'ordinary mining still excludes slabs')
  for (const id of ['bed-foot', 'furnace-0', 'crafting-table', 'chest-2-4-0-west', 'upper_slab-8-0-8']) {
    const permanent = f.dry.byId.get(id), b = f.getBlock(permanent.position.x, permanent.position.y, permanent.position.z)
    assert.throws(() => f.mining.preview([{ ...f.target, ...permanent.position, sourceId: id, expectedName: b.name, expectedRuntimeId: b.runtimeId, ownershipKey: removal.ownershipKey(f.origin, id) }]), /temporary removal/)
  }
  for (const change of [{ blueprintHash: 'old' }, { ownershipKey: 'invented' }, { expectedName: 'minecraft:chest' }, { expectedRuntimeId: -1 }, { x: f.target.x + 1 }]) assert.throws(() => f.mining.preview([{ ...f.target, ...change }]), /temporary removal/)
  assert.throws(() => f.mining.preview([f.target, { x: 2, y: 65, z: 2 }]), /one journalled target/)
  for (const change of [
    x => { x.checkpoint.starter.owned = [] }, x => { x.checkpoint.starter.upgrade.started = false },
    x => { x.checkpoint.pending = null }, x => { x.checkpoint.pending.scope = 'old connection' },
    x => { x.checkpoint.starter.hash = 'wrong' }, x => { x.state.inventory.uncertain = true },
    x => { x.state.inventory.items[0].durabilityKnown = false }, x => { x.state.selectedSlot = 1 }
  ]) {
    const other = fixture(t); change(other)
    assert.equal(other.mining.preview([other.target]).ready, false)
    assert.deepEqual(other.packets, [])
  }
  const missing = fixture(t, undefined, { verifier: false })
  assert.equal(missing.mining.preview([missing.target]).ready, false, 'a marker without the live owner callback grants nothing')
})

test('scope changes, revoked ownership and target replacement stop the action even if air arrives at the same time', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  for (const change of [
    f => { f.state.connectionId = 'new' }, f => { f.state.lifecycle.deathId++ },
    f => { f.checkpoint.starter.owned = [] }, f => { f.checkpoint.pending = null },
    f => { f.checkpoint.starter.upgrade.completed = true }, f => { f.state.inventory.known = false }
  ]) {
    const f = fixture(t); f.mining.start([f.target]); change(f)
    f.put(f.step.position, f.air); f.notify(); await Promise.resolve()
    assert.equal(f.mining.snapshot().phase, 'failed')
    assert.equal(f.mining.snapshot().serverConfirmed, false)
    assert.deepEqual(f.mining.snapshot().completed, [])
  }
  const changed = fixture(t); changed.mining.start([changed.target])
  changed.put(changed.step.position, received('cobblestone_slab', { 'minecraft:vertical_half': 'top' }))
  changed.notify(); await Promise.resolve()
  assert.equal(changed.mining.snapshot().phase, 'failed')
})

test('only the exact final slab solid face seals neighbouring water during scaffold cleanup', t => {
  const f = fixture(t, 'starter-stair-12-3-6'), at = { ...f.step.position, y: f.step.position.y + 1 }
  const ceiling = f.full.cells.find(cell => key(cell.position) === key(at))
  f.put(at, received(ceiling.nativeItem, model.propertiesFor(ceiling), [received('water', { liquid_depth: 0 })]))
  assert.equal(f.mining.preview([f.target]).ready, true, 'the lower ceiling slab keeps water above its solid bottom')
  f.put(at, received(ceiling.nativeItem, model.propertiesFor(ceiling), [received('water', { liquid_depth: 1 })]))
  assert.equal(f.mining.preview([f.target]).ready, false)
  f.put(at, received('water', { liquid_depth: 0 }))
  assert.equal(f.mining.preview([f.target]).ready, false)
  f.put(at, f.air)
  f.put({ ...f.step.position, x: f.step.position.x - 1 }, received('water', { liquid_depth: 0 }))
  assert.equal(f.mining.preview([f.target]).ready, false, 'lateral flowing space is never exempted')
})

test('input rejects an invented selection face or a partial-face block from another received target', t => {
  const f = fixture(t, 'starter-door-lower'), block = f.getBlock(f.target.x, f.target.y, f.target.z)
  const aim = removal.temporaryAim({ eye: f.state.position, target: f.target, world: { getBlock: f.getBlock } })
  f.input.start()
  assert.throws(() => f.input.sendAction('start_break', f.target, aim.face, { hitPoint: aim.hit, selectionBlock: { ...block, runtimeId: block.runtimeId + 1 } }), /exact received/)
  assert.throws(() => f.input.sendAction('start_break', f.target, aim.face, { hitPoint: { x: f.target.x + 0.5, y: f.target.y + 0.5, z: f.target.z + 0.5 }, selectionBlock: block }), /ブロック面/)
  assert.doesNotThrow(() => f.input.sendAction('start_break', f.target, aim.face, { hitPoint: aim.hit, selectionBlock: block }))
})
