'use strict'

const assert = require('node:assert/strict')
const path = require('node:path')
const { createRequire } = require('node:module')
const { createFurnace } = require('../../src/actions/furnace')
const { createRuntimeOperations } = require('../../src/runtime/runtime-operations')
const { createHousePorts } = require('../../src/modes/house/house-ports')
const { homeFurnaces } = require('../../src/modes/house/house-furnace-work')
const { waterguardWorld, key } = require('./waterguard-world')
const extra = { has_nbt: 'false', can_place_on: [], can_destroy: [] }
const air = () => ({ network_id: 0, count: 0, metadata: 0, has_stack_id: false, block_runtime_id: 0, extra: structuredClone(extra) })
const NAMES = ['raw_iron', 'coal', 'iron_ingot', 'charcoal', 'oak_log', 'oak_planks', 'cobblestone', 'stone', 'stone_button', 'cobblestone_slab', 'chest', 'torch']

function furnaceWorkServer (quantities = {}) {
  const world = waterguardWorld(), bag = Array.from({ length: 36 }, air), saves = [], requests = [], opens = [], closes = [], acquired = []
  const state = { profile: 'fixture', realm: { id: 'furnace-realm' }, worldSeed: '7', dimension: 'overworld', phase: 'spawned', gameMode: 'survival', health: 20,
    connectionId: 'connection-1', startedAt: '2026-12-01T00:00:00.000Z', runtimeEntityId: '1', lifecycle: { deathId: 0 } }
  let stackId = 100, requestId = -1, windowId = 4, active = null, now = 1000, cancel = false, saveOk = true, reply = true, known = true, afterReceipt = null, beforeReceipt = null, wrongWindow = false, blocked = false, idleChecks = 0
  const rawItem = (name, count) => count ? { ...air(), network_id: NAMES.indexOf(name.replace(/^minecraft:/, '')) + 1, count, has_stack_id: true, stack_id: ++stackId } : air()
  const set = (name, amount) => {
    const id = NAMES.indexOf(name.replace(/^minecraft:/, '')) + 1
    assert.ok(id > 0)
    for (let slot = 0; slot < bag.length; slot++) if (bag[slot].network_id === id) bag[slot] = air()
    while (amount > 0) { const slot = bag.findIndex(row => row.network_id === 0); assert.ok(slot >= 0); bag[slot] = rawItem(name, Math.min(64, amount)); amount -= 64 }
  }
  for (const [name, amount] of Object.entries(quantities)) set(name, amount)
  const inv = () => ({ known, uncertain: false, items: bag.map((raw, slot) => ({ slot, name: raw.network_id ? `minecraft:${NAMES[raw.network_id - 1]}` : null, count: raw.count })).filter(row => row.count > 0) })
  const held = name => inv().items.filter(row => name === 'log' ? /_log$/.test(row.name) : name === 'planks' ? /_planks$/.test(row.name) : row.name === 'minecraft:' + name.replace(/^minecraft:/, '')).reduce((n, row) => n + row.count, 0)
  const authority = { authority: true, inventoryKnown: true, pendingRequestId: null, openContainer: null }
  const crafting = { snapshot: () => structuredClone(authority), rawItem: slot => structuredClone(bag[slot]), closeContainer: () => {
    if (active) { closes.push(active.id); furnace.applyPacket('container_close', { window_id: active.id }) }
    active = null; authority.openContainer = null
  } }
  const ovens = new Map()
  const client = { queue: (name, packet) => {
    assert.equal(name, 'item_stack_request')
    assert.equal(furnace.snapshot().busy, true)
    const req = packet.requests[0], action = req.actions[0], oven = active.oven
    const taking = action.type_id === 'take'
    const kind = taking ? action.source.slot === 0 ? 'take_input' : 'take' : action.destination.slot === 0 ? 'input' : 'fuel'
    const ovenSlot = taking ? action.source.slot : action.destination.slot
    const playerSlot = taking ? action.destination.slot : action.source.slot
    const entry = { id: req.request_id, kind, at: structuredClone(active.at), count: action.count, beforeSaved: structuredClone(ctx.memory.early.furnaceWork) }
    requests.push(entry)
    assert.ok(entry.beforeSaved.ovens.some(row => row.intent?.operation === kind), 'intent is saved before native transfer')
    if (!reply) return
    queueMicrotask(() => {
      const source = taking ? oven.slots[ovenSlot] : bag[playerSlot]
      const playerCount = bag[playerSlot].count + (taking ? action.count : -action.count)
      const furnaceCount = oven.slots[ovenSlot].count + (taking ? -action.count : action.count)
      const itemName = `minecraft:${NAMES[source.network_id - 1]}`
      oven.slots[ovenSlot] = rawItem(itemName, furnaceCount)
      beforeReceipt?.(entry, oven)
      furnace.applyPacket('item_stack_response', { responses: [{ request_id: req.request_id, status: 'ok', containers: [
        { slot_type: { container_id: 'hotbar_and_inventory' }, slots: [{ slot: playerSlot, count: playerCount, item_stack_id: playerCount ? ++stackId : 0 }] },
        { slot_type: action.type_id === 'take' ? action.source.slot_type : action.destination.slot_type, slots: [{ slot: ovenSlot, count: oven.slots[ovenSlot].count, item_stack_id: oven.slots[ovenSlot].stack_id ?? 0 }] }
      ] }] })
      afterReceipt?.(entry)
    })
  } }
  const furnace = createFurnace({ client, crafting, getState: () => state, allocateRequestId: () => { const id = requestId; requestId -= 2; return id }, timeoutMs: 50,
    onInventory: packet => { packet.input.forEach((row, slot) => { bag[slot] = structuredClone(row) }) }, onUncertain: () => { ctx.shared.inventoryUncertain = true } })
  furnace.applyPacket('item_registry', { itemstates: NAMES.map((name, i) => ({ runtime_id: i + 1, name: `minecraft:${name}` })) })
  const nativeRequire = createRequire(path.resolve(__dirname, '../../src/runtime.js'))
  const runtime = { host: { shared: {} }, furnace,
    requireIdle: () => { idleChecks++; if (blocked) throw new Error('controls held') },
    require: name => name === './modes/mode-runtime' ? { attachModeOperations () {} } : name === './modes/player-workstation-runtime' ? { createPlayerWorkstationRuntime: () => ({}) } : nativeRequire(name) }
  // Exercise the actual exported Runtime boundary, including requireIdle and
  // the explicit takeInput/putInput/putFuel/takeOutput forwarding methods.
  const operations = { furnace: createRuntimeOperations(runtime).operations.furnace, crafting, quarry: { travelStatus: () => ({ busy: false }) }, interactions: { openFurnace: async at => {
    const oven = ovens.get(key(at)); assert.ok(oven, `unknown oven ${key(at)}`)
    active = { id: ++windowId, at: { ...at }, oven }; authority.openContainer = { id: windowId, type: 'furnace' }; opens.push({ ...at })
    furnace.applyPacket('container_open', { window_id: windowId, window_type: 'furnace', coordinates: wrongWindow ? { ...at, x: at.x + 30 } : at })
    if (oven.known) furnace.applyPacket('inventory_content', { window_id: windowId, input: structuredClone(oven.slots) })
    furnace.applyPacket('container_set_data', { window_id: windowId, property: 1, value: oven.burning })
  } } }
  let feet = { x: 103.5, y: 65, z: 109.5 }
  const ctx = { memory: { stage: 'early', early: {} }, shared: { playerHouse: { origin: world.origin, operational: true, done: true } }, getBlock: world.getBlock,
    getFeet: () => feet, getInventory: inv, runtime: { raw: () => state, mineState: () => state, inventory: inv }, operations, cancelled: () => cancel,
    now: () => now, sleep: async ms => { now += ms }, saveMine: async () => { saves.push(structuredClone(ctx.memory)); return saveOk },
    hands: { walk: async at => { feet = { ...at }; return true }, approach: async at => { feet = { x: at.x + 0.5, y: at.y, z: at.z - 0.5 }; return true } },
    supplies: { station: async name => name === 'furnace' ? homeFurnaces(ctx)[0] : null, acquire: async (name, target) => { acquired.push([name, target]); return { done: false, reason: 'acquire' } } } }
  for (const at of homeFurnaces(ctx)) ovens.set(key(at), { at, slots: [air(), air(), air()], burning: 0, known: true })
  const ports = () => createHousePorts({ operations, getBlock: world.getBlock, getInventory: () => ctx.shared.inventoryUncertain ? null : inv(), disposed: () => cancel, now: ctx.now, sleep: ctx.sleep })
  ctx.house = ports()
  const cooked = (output = 'iron_ingot') => {
    for (const oven of ovens.values()) {
      const input = oven.slots[0]
      if (!input.count) continue
      const expected = NAMES[input.network_id - 1] === 'raw_iron' ? 'iron_ingot' : NAMES[input.network_id - 1] === 'cobblestone' ? 'stone' : 'charcoal'
      if (expected !== output) continue
      assert.ok(oven.slots[1].count > 0 || oven.burning > 0)
      oven.slots[2] = rawItem(output, oven.slots[2].count + input.count); oven.slots[0] = air(); oven.slots[1] = air(); oven.burning = 0
    }
  }
  return { ctx, state, bag, world, ovens, furnace, operations, held, set, cooked, saves, requests, opens, closes, acquired, ports, rawItem,
    cancel: value => { cancel = value }, saveOk: value => { saveOk = value }, reply: value => { reply = value }, known: value => { known = value },
    afterReceipt: fn => { afterReceipt = fn }, beforeReceipt: fn => { beforeReceipt = fn }, wrongWindow: value => { wrongWindow = value }, advance: ms => { now += ms }, block: value => { blocked = value }, idleChecks: () => idleChecks,
    receiveInventory: () => { ctx.shared.inventoryUncertain = false; furnace.applyPacket('inventory_content', { window_id: 'inventory', input: structuredClone(bag) }) }
  }
}

module.exports = { furnaceWorkServer }
