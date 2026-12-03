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
  // The caller's own record of pairs it proved on this connection stands while the chests do and no received name says
  // otherwise (house-large-chests.js): losing the block entities must not unprove a base's storage.
  assert.equal(forged.length, 30, 'pairs proved before stay proved without their names')
  const fresh = await verifyHouseChests({ ...common, ports: { inspectChest: async () => ({ status: 'completed', evidence: { slotCount: 54 } }), chestPair: bad.pairAt } })
  assert.equal(fresh.length, 30, 'unnamed pairs prove from the ends of their rows by their 54 slots')
  const small = await verifyHouseChests({ ...common, ports: { ...ports, inspectChest: async () => ({ status: 'completed', evidence: { slotCount: 27 } }) } })
  assert.equal(small.length, 0, 'single windows never count as double chests')
  let inspected = 0
  const bounded = { ...ports, inspectChest: async at => { inspected++; return ports.inspectChest(at) } }
  const one = await verifyHouseChests({ ...common, ports: bounded, maxPairs: 2, maxInspections: 1 })
  assert.equal(one.length, 1)
  const two = await verifyHouseChests({ ...common, ports: bounded, confirmed: one, maxPairs: 2, maxInspections: 1 })
  assert.equal(two.length, 2); assert.equal(inspected, 2, 'one unverified pair per scheduler step')
})

// Live 2026-12-03 17:14-17:21 JST: dirt left where the upper row's chest goes stood on a lower chest, and every open was
// refused (CONTAINER_OPEN_REFUSED) for seven minutes.
test('a leftover block on a planned chest cell above a chest that will not open is dug, then the chest is opened again', async () => {
  const f = waterguardWorld(), pairs = model.chestPairs(f.origin)
  const all = pairs.flatMap(p => p.map(s => s.position))
  const lower = all.find(p => all.some(q => q.x === p.x && q.z === p.z && q.y === p.y + 1))
  const pair = pairs.find(p => p.some(s => f.key(s.position) === f.key(lower)))
  const above = { ...lower, y: lower.y + 1 }
  f.set(above, received('dirt'))
  const mined = [], opened = []
  const blocked = at => f.getBlock(at.x, at.y + 1, at.z)?.name === 'minecraft:dirt'
  const ports = { inspectChest: async at => { opened.push(at); return pair.some(s => blocked(s.position)) ? { status: 'failed', code: 'CONTAINER_OPEN_REFUSED' } : { status: 'completed', evidence: { slotCount: 54 } } } }
  const hands = { walk: async () => false, canMine: () => true, mine: async at => { mined.push(at); f.set(at, received('air')); return true } }
  const out = await verifyHouseChests({ origin: f.origin, getBlock: f.getBlock, getFeet: () => ({ x: lower.x + 0.5, y: lower.y, z: lower.z + 1.5 }), hands, ports, aborted: () => false,
    maxPairs: pairs.indexOf(pair) + 1, confirmed: pairs.slice(0, pairs.indexOf(pair)).map(p => p[0].position) })
  assert.deepEqual(mined, [above])
  assert.ok(out.some(at => f.key(at) === f.key(pair[0].position)), JSON.stringify({ out, opened }))
  // A block that is not left over (a planned stone, say) or not on a chest cell is never dug.
  const f2 = waterguardWorld()
  f2.set(above, received('oak_planks'))
  const mined2 = []
  await verifyHouseChests({ origin: f2.origin, getBlock: f2.getBlock, getFeet: () => ({ x: lower.x + 0.5, y: lower.y, z: lower.z + 1.5 }), hands: { ...hands, mine: async at => { mined2.push(at); return true } },
    ports: { inspectChest: async () => ({ status: 'failed', code: 'CONTAINER_OPEN_REFUSED' }) }, aborted: () => false, maxPairs: pairs.indexOf(pair) + 1, confirmed: pairs.slice(0, pairs.indexOf(pair)).map(p => p[0].position) })
  assert.deepEqual(mined2, [])
})
