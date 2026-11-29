'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { verifyHouseChests, chestPairs } = require('../src/modes/house/house-large-chests')
const model = require('../src/modes/house/waterguard-blueprint')
const { received, key } = require('./helpers/waterguard-world')

function world (origin) {
  const blocks = new Map(), pair = chestPairs(origin)[0], air = received('air'), stone = received('stone')
  for (const step of pair) for (const cell of step.expectedCells) blocks.set(key(cell.position), received(cell.nativeItem, model.propertiesFor(cell)))
  return { pair, getBlock: (x, y, z) => blocks.get(`${x},${y},${z}`) ?? (y < origin.y ? stone : air), set: (at, b) => blocks.set(key(at), b) }
}

test('a 54-slot pair whose halves name no partner (no block entity received) proves when nothing else neighbours it', async () => {
  const origin = { x: 100, y: 64, z: 100, blueprint: model.ID, rotation: 0 }, w = world(origin)
  const reasons = []
  const ports = { inspectChest: async () => ({ status: 'completed', evidence: { slotCount: 54 } }), chestPair: () => null }
  const out = await verifyHouseChests({ origin, getBlock: w.getBlock, getFeet: () => ({ x: 0, y: 64, z: 0 }), hands: { walk: async () => true }, ports, aborted: () => false, maxPairs: 1, report: why => reasons.push(why) })
  assert.deepEqual(out, [{ ...w.pair[0].position }])
  assert.equal(reasons.length, 0)
})

// Live 2026-11-30 02:01-03:21 JST: four chests in a row (15333..15336, 79, 11513), no block entity received. The inner
// half of a pair has the other pair beside it; the end half has only its mate, and its 54 slots are the proof.
test('an unnamed 54-slot pair with a chest beside one half is proved by opening its other, end half', async () => {
  const origin = { x: 100, y: 64, z: 100, blueprint: model.ID, rotation: 0 }, w = world(origin)
  const [a, b] = w.pair.map(step => step.position)
  w.set({ x: a.x - (b.x - a.x), y: a.y, z: a.z - (b.z - a.z) }, received('chest', { 'minecraft:cardinal_direction': 'north' }))
  const opened = []
  const ports = { inspectChest: async at => { opened.push({ ...at }); return { status: 'completed', evidence: { slotCount: 54 } } }, chestPair: () => null }
  const out = await verifyHouseChests({ origin, getBlock: w.getBlock, getFeet: () => ({ x: 0, y: 64, z: 0 }), hands: { walk: async () => true }, ports, aborted: () => false, maxPairs: 1 })
  assert.deepEqual(out, [{ ...a }])
  assert.deepEqual(opened, [{ ...b }], 'the end half is opened first, and once')
})

test('an unnamed 54-slot pair is not proved while other chests stand beside both halves, and the reason is reported', async () => {
  const origin = { x: 100, y: 64, z: 100, blueprint: model.ID, rotation: 0 }, w = world(origin)
  const [a, b] = w.pair.map(step => step.position), d = { x: b.x - a.x, z: b.z - a.z }
  for (const at of [{ x: a.x - d.x, y: a.y, z: a.z - d.z }, { x: b.x + d.x, y: b.y, z: b.z + d.z }]) w.set(at, received('chest', { 'minecraft:cardinal_direction': 'north' }))
  const reasons = []
  const ports = { inspectChest: async () => ({ status: 'completed', evidence: { slotCount: 54 } }), chestPair: () => null }
  const out = await verifyHouseChests({ origin, getBlock: w.getBlock, getFeet: () => ({ x: 0, y: 64, z: 0 }), hands: { walk: async () => true }, ports, aborted: () => false, maxPairs: 1, report: why => reasons.push(why) })
  assert.deepEqual(out, [])
  assert.ok(reasons.length >= 1)
  assert.equal(reasons[0].slotCount, 54)
  assert.deepEqual(reasons[0].partners, [null, null])
})
