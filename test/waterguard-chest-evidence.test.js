'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createWaterguardChestEvidence, chestEntity } = require('../src/modes/house/waterguard-chest-evidence')
const { waterguardWorld, received } = require('./helpers/waterguard-world')
const model = require('../src/modes/house/waterguard-blueprint')
const { verifyHouseChests } = require('../src/modes/house/house-large-chests')

const packet = (at, mate) => ({ position: at, nbt: { type: 'compound', name: '', value: { id: { type: 'string', value: 'Chest' }, ...Object.fromEntries(Object.entries(at).map(([k, v]) => [k, { type: 'int', value: v }])), ...(mate ? { pairx: { type: 'int', value: mate.x }, pairz: { type: 'int', value: mate.z } } : {}) } } })

test('dense chest identity requires reciprocal received entities, current chests and unchanged scope', () => {
  const f = waterguardWorld(), [pair] = model.chestPairs(f.origin), a = pair[0].position, b = pair[1].position
  let scope = 'realm:life:connection'
  const evidence = createWaterguardChestEvidence({ getScope: () => scope, getBlock: f.getBlock })
  assert.deepEqual(chestEntity(packet(a, b)), { at: a, pair: b })
  evidence.applyPacket('block_entity_data', packet(a, b))
  assert.equal(evidence.pairAt(a), null, 'one-sided observation is not a pair')
  evidence.applyPacket('block_entity_data', packet(b, { ...b, x: b.x + 1 }))
  assert.equal(evidence.pairAt(a), null, 'adjacent different assembly is not the specified pair')
  evidence.applyPacket('block_entity_data', packet(b, a))
  assert.deepEqual(evidence.pairAt(a), b)
  evidence.applyPacket('update_block', { position: a, layer: 0 })
  assert.equal(evidence.pairAt(a), null, 'a changed cell invalidates both sides')
  for (const [at, mate] of [[a, b], [b, a]]) evidence.applyPacket('block_entity_data', packet(at, mate))
  f.set(b, { known: false })
  assert.equal(evidence.pairAt(a), null)
  f.set(b, received('chest', { 'minecraft:cardinal_direction': 'south' }))
  assert.deepEqual(evidence.pairAt(a), b)
  scope = 'realm:newlife:connection'
  assert.equal(evidence.pairAt(a), null, 'reconnect, respawn and dimension identity must not inherit old receipt')
})

test('single chest, invalid coordinates and conflicting NBT cannot preserve an old pair', () => {
  const f = waterguardWorld(), [pair] = model.chestPairs(f.origin), [a, b] = pair.map(s => s.position)
  const evidence = createWaterguardChestEvidence({ getScope: () => 'live', getBlock: f.getBlock })
  for (const [at, mate] of [[a, b], [b, a]]) evidence.applyPacket('block_entity_data', packet(at, mate))
  evidence.applyPacket('block_entity_data', packet(a, null))
  assert.equal(evidence.pairAt(b), null)
  const malformed = packet(a, b); malformed.nbt.value.x.value++
  assert.equal(chestEntity(malformed), null)
  assert.equal(chestEntity({ ...packet(a, b), nbt: { value: { id: 'Furnace', ...a } } }), null)
  assert.equal(chestEntity(packet(a, { ...b, x: b.x + 4 })).pair, null)
})

test('all thirty specified pairs require 54 slots and their own NBT partner even in touching rows', async () => {
  const f = waterguardWorld(), pairs = model.chestPairs(f.origin), evidence = createWaterguardChestEvidence({ getScope: () => 'live', getBlock: f.getBlock })
  assert.equal(pairs.length, 30)
  const completed = [], common = { origin: f.origin, getBlock: f.getBlock, getFeet: () => ({ x: f.origin.x + 5.5, y: f.origin.y + 1, z: f.origin.z + 3.5 }), hands: { walk: async () => false }, aborted: () => false, complete: async at => { completed.push(at); return true } }
  const ports = { chestPair: evidence.pairAt, inspectChest: async at => {
    const pair = pairs.find(p => p.some(s => f.key(s.position) === f.key(at)))
    for (const [own, other] of [[pair[0], pair[1]], [pair[1], pair[0]]]) evidence.applyPacket('block_entity_data', packet(own.position, other.position))
    return { status: 'completed', evidence: { slotCount: 54 } }
  } }
  const confirmed = await verifyHouseChests({ ...common, ports })
  assert.equal(confirmed.length, 30); assert.equal(completed.length, 30)
  const bad = createWaterguardChestEvidence({ getScope: () => 'live', getBlock: f.getBlock })
  const forged = await verifyHouseChests({ ...common, confirmed, ports: { inspectChest: async () => ({ status: 'completed', evidence: { slotCount: 54 } }), chestPair: bad.pairAt } })
  // Unnamed, a pair handed in as proved is opened again; 54 slots at the end half of a row prove that pair, and the
  // next pair in the row after it (house-large-chests.js): every pair here answers 54, so all of them prove again.
  assert.equal(forged.length, 30, 'unnamed pairs prove from the ends of their rows by their 54 slots')
  const inner = await verifyHouseChests({ ...common, confirmed, ports: { inspectChest: async () => ({ status: 'completed', evidence: { slotCount: 27 } }), chestPair: bad.pairAt } })
  assert.equal(inner.length, 0, 'a pair handed in as proved is not kept on its name alone')
  const small = await verifyHouseChests({ ...common, ports: { ...ports, inspectChest: async () => ({ status: 'completed', evidence: { slotCount: 27 } }) } })
  assert.equal(small.length, 0, 'single windows never count as double chests')
  let inspected = 0
  const bounded = { ...ports, inspectChest: async at => { inspected++; return ports.inspectChest(at) } }
  const one = await verifyHouseChests({ ...common, ports: bounded, maxPairs: 2, maxInspections: 1 })
  assert.equal(one.length, 1)
  const two = await verifyHouseChests({ ...common, ports: bounded, confirmed: one, maxPairs: 2, maxInspections: 1 })
  assert.equal(two.length, 2); assert.equal(inspected, 2, 'one unverified pair per scheduler step')
})
