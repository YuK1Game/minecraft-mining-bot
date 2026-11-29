'use strict'

const assert = require('node:assert/strict')
const { createMineWorld } = require('./branch-mine-world')
const model = require('../../src/modes/house/waterguard-blueprint')
const starter = require('../../src/modes/house/waterguard-starter-blueprint')
const { createHousePorts } = require('../../src/modes/house/house-ports')
const { createWaterguardChestEvidence } = require('../../src/modes/house/waterguard-chest-evidence')
const { accessLayout, waterguardRoom } = require('../../src/modes/house/waterguard-access')
const { bedOf } = require('../../src/modes/house/house-spawn')
const { RETAIN } = require('../../src/modes/mining/mine-carry')

// The navigator, executor, HousePorts, inventory reservations, chest evidence,
// adoption and durable intention are production code. Only the server peer
// applies actual block/slot/spawn receipts at the operation boundary.
function builderWorld (t, { built = false } = {}) {
  const origin = { x: -30, y: 69, z: -4, rotation: 0, blueprint: model.ID, constructionStage: 'starter' }
  const dry = starter.plan(origin), full = model.plan(origin)
  const homePairs = dry.chestPairs.map(pair => ({ id: pair.id, positions: pair.map(step => step.position) }))
  const w = createMineWorld(t, { extraChestPairs: homePairs }), intents = [], asked = [], writes = []
  const put = w.put, runtimeIds = new Map()
  w.put = (at, name, properties = {}) => {
    // A received door always names its hinge, the server's choice (live 2026-11-30: 0); the starter's door does not ask
    // for one (waterguard-state.js), so a door put without it takes 0 here.
    if (/_door$/.test(name) && properties.door_hinge_bit == null) properties = { ...properties, door_hinge_bit: 0 }
    put(at, name, properties)
    const identity = `${name}:${JSON.stringify(properties)}`
    if (!runtimeIds.has(identity)) runtimeIds.set(identity, 190000 + runtimeIds.size)
    w.getBlock(at.x, at.y, at.z).runtimeId = runtimeIds.get(identity)
  }
  delete w.ctx.memory.early.mine
  for (const step of full.floor) w.put(step.position, 'air')
  if (built) for (const cell of dry.cells) w.put(cell.position, cell.nativeItem.replace(/^minecraft:/, ''), model.propertiesFor(cell))
  w.items.splice(0)
  w.give('stone_pickaxe'); w.items[0].durabilityKnown = true; w.items[0].durabilityRemaining = 130
  w.give('stone_sword')
  const quantities = {}
  for (const step of dry.placements) quantities[step.nativeItem] = (quantities[step.nativeItem] ?? 0) + 1
  for (const [name, count] of Object.entries(quantities)) {
    const bare = name.replace(/^minecraft:/, '')
    w.give(bare, count + (RETAIN[bare] ?? 0))
  }
  const evidence = createWaterguardChestEvidence({ getScope: () => w.raw.connectionId, getBlock: w.getBlock })
  const receivePairs = () => {
    for (const pair of homePairs) if (pair.positions.every(at => w.getBlock(at.x, at.y, at.z).name === 'minecraft:chest')) for (const at of pair.positions) {
      const mate = pair.positions.find(p => p.x !== at.x || p.z !== at.z)
      evidence.applyPacket('block_entity_data', { position: at, nbt: { id: 'Chest', ...at, pairx: mate.x, pairz: mate.z } })
    }
  }
  receivePairs()
  Object.assign(w.ctx.operations.interactions, {
    chestPair: evidence.pairAt,
    placeHouseBlock: async request => {
      const pending = w.ctx.memory.early.waterguard.pending
      assert.equal(pending?.action, 'place')
      assert.deepEqual(pending.position, request.position)
      assert.deepEqual(intents.at(-1).pending, pending, 'intention was durably saved before the server operation')
      const row = w.items.find(row => row.slot === request.slot && row.count > 0)
      assert.ok(row)
      row.count--
      w.places.push({ ...request, name: row.name, stepId: pending.stepId })
      // A door's hinge is the server's choice from the neighbours and not asked of the starter's door: the live server chose
      // 0 (2026-11-30, (15337, 79, 11514)). The received door always names one.
      const props = /_door$/.test(row.name) && request.expectedProperties && request.expectedProperties.door_hinge_bit == null ? { ...request.expectedProperties, door_hinge_bit: 0 } : request.expectedProperties ?? {}
      w.put(request.position, row.name.replace(/^minecraft:/, ''), props)
      for (const cell of request.extraCells ?? []) w.put(cell.position, cell.expectedBlock.replace(/^minecraft:/, ''), /_door$/.test(cell.expectedBlock) && cell.properties?.door_hinge_bit == null ? { ...cell.properties, door_hinge_bit: 0 } : cell.properties)
      receivePairs()
    },
    useDoor: async at => {
      const received = w.getBlock(at.x, at.y, at.z), open = ![true, 1].includes(received.properties.open_bit)
      w.put(at, received.name.replace(/^minecraft:/, ''), { ...received.properties, open_bit: Number(open) })
      return true
    },
    previewWaterguardUse: () => ({ ready: true }),
    useWaterguardBlock: async request => {
      const row = w.items.find(row => row.slot === request.slot && row.count > 0)
      assert.ok(row)
      const pending = w.ctx.memory.early.waterguard.pending
      assert.equal(pending.action, request.action)
      assert.deepEqual(intents.at(-1).pending, pending)
      if (request.action === 'refill') {
        assert.equal(row.name, 'minecraft:bucket')
        row.name = 'minecraft:water_bucket'
      } else if (request.action === 'waterlog') {
        assert.equal(row.name, 'minecraft:water_bucket')
        row.name = 'minecraft:bucket'
        w.getBlock(request.position.x, request.position.y, request.position.z).extra = [{ known: true, name: 'minecraft:water', properties: { liquid_depth: 0 } }]
      } else throw new Error('Unexpected preflight water action')
    },
    previewUseBed: () => ({ ready: Math.hypot(bedOf(origin).x + 0.5 - w.feet().x, bedOf(origin).y - w.feet().y, bedOf(origin).z + 0.5 - w.feet().z) <= 3 }),
    useBed: async at => {
      assert.equal(waterguardRoom(w.ctx.memory.early.waterguard.origin, w.feet()), true)
      w.ctx.shared.lastSpawnSet = { type: 'player', dimension: 0, position: { ...at }, at: w.ctx.now() }
    }, wakeBed: async () => {}
  })
  w.ctx.house = createHousePorts({ operations: w.ctx.operations, getBlock: w.getBlock, getInventory: () => w.inv, disposed: w.ctx.cancelled, now: w.ctx.now, sleep: w.ctx.sleep })
  w.ctx.getInventory = () => w.inv
  w.ctx.runtime.armor = () => ({ known: true, worn: [] })
  w.ctx.saveMine = async () => { intents.push(structuredClone(w.ctx.memory.early.waterguard)); return !w.ctx.cancelled() }
  w.ctx.writeWaterguardHome = async (file, data) => { writes.push({ file, data: structuredClone(data) }) }
  w.ctx.supplies.acquire = async (name, target) => { asked.push([name, target]); return { done: false } }
  w.ctx.supplies.station = async () => null
  Object.assign(w.ctx.shared, { waterguardAutoBuild: true, playerDiamondFirst: true })
  w.setFeet(accessLayout(origin).approach)
  return { ...w, origin, dry, full, intents, asked, writes }
}

module.exports = { builderWorld }
