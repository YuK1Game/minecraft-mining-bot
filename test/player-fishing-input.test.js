'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { setImmediate: turn } = require('node:timers/promises')
const { createInteractions } = require('../src/actions/interactions')
const { createInput } = require('../src/movement/input')
const { tryFishing } = require('../src/modes/fishing/fishing-step')

function fixture (t) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: 100000 })
  const state = { phase: 'spawned', gameMode: 'survival', runtimeEntityId: '41', connectionId: 'offline', lifecycle: { deathId: 0 }, dimension: 'overworld', health: 20,
    position: { x: 0.5, y: 65.62, z: 0.5 }, selectedSlot: 0, inventory: { known: true } }
  const raw = { network_id: 346, count: 1, metadata: 0, has_stack_id: true, stack_id: 92, block_runtime_id: 0, extra: { has_nbt: 'false', can_place_on: [], can_destroy: [] } }
  const items = () => [{ slot: 0, name: 'minecraft:fishing_rod', count: raw.count, stackId: raw.stack_id }]
  let revision = 1, flooded = false, cancelled = false, entities = [], used = 0
  const frames = [], calls = [], crafting = { applyPacket () {}, rawItem: () => structuredClone(raw), snapshot: () => ({ authority: true, inventoryKnown: true, inventory: items() }) }
  const world = { revision: () => revision, getBlock: (x, y, z) => {
    const water = y === 63 && x >= 3 && x <= 5 && Math.abs(z) <= 1
    const name = flooded && water ? 'lava' : water ? 'water' : y <= 63 ? 'grass_block' : 'air'
    return { known: true, name: `minecraft:${name}`, boundingBox: name === 'grass_block' ? 'block' : 'empty', runtimeId: name === 'grass_block' ? 20 : 0, properties: water ? { liquid_depth: 0 } : {}, extra: [] }
  } }
  const client = { queue (name, packet) {
    if (name !== 'player_auth_input') return
    frames.push(structuredClone(packet))
    if (packet.transaction && ++used === 1) {
      // A separate simulated entity observation lets the real food step reel.
      // No inventory receipt is supplied, so sending can never count a catch.
      const water = calls[0]?.position ?? { x: 4, y: 63, z: 0 }
      entities = [{ runtimeId: 'hook', entityType: 'minecraft:fishing_hook', alive: true, position: { x: water.x + 0.5, y: water.y + 0.9, z: water.z + 0.5 }, lastEvent: { event: 'fish_hook_hook', data: 0, time: 'received-bite' } }]
    }
    return { tick: packet.tick }
  } }
  const input = createInput({ client, getState: () => state, version: '1.26.60', startGame: { player_gamemode: 'survival', server_authoritative_block_breaking: true, current_tick: 1000n }, startGameReceivedAt: 0, clock: () => Date.now() - 100000 })
  let currentInput = input
  const interactions = createInteractions({ client, getState: () => state, world, crafting, getInput: () => currentInput, timeoutMs: 1000 })
  const feet = () => ({ ...state.position, y: state.position.y - 1.62 })
  const ctx = {
    shared: { playerChestMemory: { seen: new Map() } }, memory: {}, cancelled: () => cancelled, now: Date.now,
    sleep: async ms => { t.mock.timers.tick(ms); await turn() }, getFeet: feet, getBlock: world.getBlock,
    runtime: { raw: () => state, inventory: () => ({ known: true, items: items() }), host: () => ({ world }) },
    hands: { walk: async target => { state.position = { ...target, y: target.y + 1.62 }; return true } },
    operations: { inventory: { equip: async slot => ({ phase: 'completed', slot }) }, perception: { entities: () => entities },
      interactions: { useDragonItem: options => { calls.push(options); return interactions.useDragonItem(options) } } }
  }
  t.after(() => { interactions.cancel('test cleanup'); input.stop(false) })
  return { state, raw, input, interactions, frames, calls, ctx, cast: options => interactions.useDragonItem({ item: 'minecraft:fishing_rod', position: { x: 4, y: 63, z: 0 }, slot: 0, ...options }),
    changeInput: () => { currentInput = {} }, cancel: () => { cancelled = true }, changeWater: () => { flooded = true; revision++ },
    addEnemy: () => { entities = [{ runtimeId: 'enemy', hostile: true, alive: true, position: feet() }] },
    run: () => tryFishing(ctx, { origin: { x: 0, y: 64, z: 0 }, items: items() }) }
}

async function waitingForCast (f) {
  for (let count = 0; count < 2000 && !f.interactions.snapshot().pendingOperation; count++) await turn()
  assert.equal(f.interactions.snapshot().pendingOperation, 'dragon_item_use', 'the real food step reached the real interaction controller')
  assert.equal(f.frames.filter(frame => frame.transaction).length, 0)
}

test('actual fishing item use waits for two real rotation frames, sends once, and reports only requested', async t => {
  const f = fixture(t), pending = f.cast()
  assert.equal(f.frames.length, 1)
  assert.equal(f.frames[0].transaction, null)
  t.mock.timers.tick(50)
  assert.equal(f.frames.length, 2)
  assert.ok(f.frames.every(frame => frame.transaction === null))
  t.mock.timers.tick(50)
  const result = await pending, used = f.frames.filter(frame => frame.transaction)
  assert.equal(used.length, 1)
  assert.equal(used[0].transaction.data.held_item.stack_id, 92)
  assert.equal(used[0].yaw, f.frames[0].yaw)
  assert.equal(result.phase, 'requested')
  assert.equal(result.serverConfirmed, false)
  assert.equal(f.interactions.snapshot().pendingOperation, null)
})

test('aligned fishing rejects cancellation, life, position, item, rotation and input owner changes before sending', async t => {
  const changes = { cancel: f => f.interactions.cancel('cancelled'), life: f => { f.state.lifecycle.deathId++ }, position: f => { f.state.position.x++ },
    item: f => { f.raw.stack_id++ }, rotation: f => f.input.lookAt({ x: -5, y: 65, z: 0 }), owner: f => f.changeInput() }
  for (const [name, change] of Object.entries(changes)) await t.test(name, async t => {
    const f = fixture(t), pending = f.cast(), rejected = assert.rejects(pending)
    change(f); t.mock.timers.tick(150)
    await rejected
    assert.equal(f.frames.filter(frame => frame.transaction).length, 0)
  })
})

for (const change of ['water', 'enemy', 'cancel']) test(`the actual food step cancels a ${change} change during rod alignment without casting or resting the stand`, async t => {
  const f = fixture(t), pending = f.run()
  await waitingForCast(f)
  if (change === 'water') f.changeWater()
  else if (change === 'enemy') f.addEnemy()
  else f.cancel()
  t.mock.timers.tick(100)
  const result = await pending
  assert.equal(f.frames.filter(frame => frame.transaction).length, 0)
  if (change !== 'cancel') assert.equal(result.result.code, 'FISHING_SPOT_CHANGED')
  assert.equal(f.ctx.shared.playerFishing.failCount, undefined)
  assert.equal(Object.values(f.ctx.shared.dragonCellRest ?? {}).some(entry => entry.rest), false)
})

test('real fishing input and a received bite without an inventory gain never become a catch', async t => {
  const f = fixture(t), pending = f.run()
  let settled = false
  pending.then(() => { settled = true }, () => { settled = true })
  await waitingForCast(f)
  for (let count = 0; count < 100 && !settled; count++) { t.mock.timers.tick(50); await turn() }
  const result = await pending
  assert.equal(f.frames.filter(frame => frame.transaction).length, 2, 'one cast and one reel passed the actual native sender')
  assert.equal(result.result.code, 'FISHING_NO_CATCH')
  assert.equal(result.done, false)
  assert.deepEqual(result.result.progress, {})
})
