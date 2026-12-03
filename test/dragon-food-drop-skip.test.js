'use strict'
// Live 2026-12-03 19:28-19:32 JST ((15327.5, 79.0, 11501.6)): nearby wheat/seed drop could not be picked up;
// provisionFood called pickupNear >200 times/min for >4 minutes while staying on 「小麦と種の受け取りを確認します。」.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { provisionFood } = require('../src/modes/dragon-early-food')

function flatWorld ({ wallX = null } = {}) {
  const solid = { known: true, name: 'minecraft:grass_block', boundingBox: 'block', extra: [] }
  const wall = { known: true, name: 'minecraft:cobblestone', boundingBox: 'block', extra: [] }
  const air = { known: true, name: 'minecraft:air', boundingBox: 'empty', extra: [] }
  return (x, y, z) => {
    if (y < 79) return solid
    if (wallX !== null && x === wallX && (y === 79 || y === 80)) return wall
    return air
  }
}

function makeCtx ({ drop, getBlock, pickupResult, now = () => 1000000 }) {
  const pickups = [], logs = []
  const shared = { playerHouse: { origin: { x: 15320, y: 79, z: 11500 } } }
  const ctx = {
    shared,
    memory: {},
    now,
    log: line => logs.push(line),
    cancelled: () => false,
    getBlock,
    getFeet: () => ({ x: 15327.5, y: 79, z: 11501.5 }),
    travelTo: async () => {},
    runtime: {
      inventory: () => ({ known: true, items: [] }),
      raw: () => ({ dimension: 'overworld', health: 20 })
    },
    operations: {
      perception: { entities: () => [drop] },
      quarry: {
        travelStatus: () => ({ busy: false }),
        pickupNear: async input => { pickups.push(input); return pickupResult }
      },
      foraging: { preview: () => ({ ready: false, code: 'NO_KNOWN_FOOD_SOURCE' }) }
    }
  }
  return { ctx, pickups, logs, shared }
}

test('unreachable wheat_seeds drop behind a wall is not passed to pickupNear', async () => {
  const drop = { kind: 'item', runtimeId: 501, name: 'minecraft:wheat_seeds', position: { x: 15331.5, y: 79, z: 11501.5 } }
  const { ctx, pickups } = makeCtx({ drop, getBlock: flatWorld({ wallX: 15329 }), pickupResult: { gained: 0, skipped: 1, skippedIds: ['501'] } })
  const out = await provisionFood(ctx, 8)
  assert.equal(pickups.length, 0)
  assert.notEqual(out.reason, '小麦と種の受け取りを確認します。')
})

test('farm drop that gains nothing in pickupNear is skipped for 10 minutes and does not stall', async () => {
  let clock = 1000000
  const drop = { kind: 'item', runtimeId: 502, name: 'minecraft:wheat_seeds', position: { x: 15329.5, y: 79, z: 11501.5 } }
  const { ctx, pickups, shared } = makeCtx({ drop, getBlock: flatWorld(), pickupResult: { gained: 0, skipped: 1, skippedIds: ['502'] }, now: () => clock })
  const first = await provisionFood(ctx, 8)
  assert.equal(pickups.length, 1)
  assert.notEqual(first.reason, '小麦と種の受け取りを確認します。')
  assert.ok(shared.playerDropSkips?.['502'], 'failed drop is remembered in playerDropSkips')

  clock += 5000
  const second = await provisionFood(ctx, 8)
  assert.equal(pickups.length, 1, 'same failed drop is not retried while skip is active')
  assert.notEqual(second.reason, '小麦と種の受け取りを確認します。')
})

test('farm drop that increases received inventory keeps waiting to confirm receipt', async () => {
  const drop = { kind: 'item', runtimeId: 503, name: 'minecraft:wheat', position: { x: 15328.5, y: 79, z: 11501.5 } }
  const { ctx, pickups, shared } = makeCtx({ drop, getBlock: flatWorld(), pickupResult: { gained: 1, skipped: 0, skippedIds: [] } })
  const out = await provisionFood(ctx, 8)
  assert.equal(pickups.length, 1)
  assert.equal(out.reason, '小麦と種の受け取りを確認します。')
  assert.equal(shared.playerDropSkips?.['503'], undefined)
})
