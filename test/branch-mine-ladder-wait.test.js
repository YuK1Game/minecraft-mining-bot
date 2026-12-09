'use strict'

// Live 2026-12-09 11:15-11:17 JST: with the shaft of dc8ed48e asking for ladders and none carried, the supplies walked
// to the supply room behind it (「はしごと乗り降りする足場の地形を受信します」 at the entrance) after every wood trip.
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')

const stockPath = path.join(__dirname, '../src/modes/mining/mine-stock.js')
const calls = []
require(stockPath)
require.cache[stockPath].exports = { ...require.cache[stockPath].exports, takeSupplies: async () => { calls.push('room'); return { status: 'blocked', code: 'MINE_ROUTE_UNKNOWN' } } }
const { createMineGeometry } = require('../src/modes/mining/mine-geometry')
const { createMineSupplies } = require('../src/modes/mining/mine-supplies')

const plan = () => createMineGeometry({ scope: { profile: 'p', realmId: 'r', dimension: 'overworld' }, anchor: { x: 9808, z: 10178 }, direction: 'east', width: 24, length: 32, surfaceY: 64, upperY: 32 })
const inventory = stock => ({ known: true, items: Object.entries(stock).map(([name, count], slot) => ({ name: 'minecraft:' + name, count, slot })) })

function supplies (branch, stock) {
  const inv = inventory(stock), acquired = []
  const ctx = { getFeet: () => ({ x: 9878.5, y: 64, z: 10178.5 }), cancelled: () => false, memory: { early: { mine: { branch } } }, supplies: { acquire: async (name, count) => { acquired.push([name, count]) } } }
  const actions = { inventory: () => inv, block: () => ({ known: false }), done: (code, extra) => ({ status: 'completed', serverConfirmed: true, code, ...extra }), save: async () => true,
    walk: async () => ({ status: 'blocked' }), place: async () => ({ status: 'blocked', code: 'NOT_PLACED' }), house: { craft: async () => {}, why: () => null } }
  return { acquired, supplies: createMineSupplies(ctx, actions, {}) }
}

test('the supply room behind a shaft waiting on ladders is not walked to; the ladders are asked for first', async () => {
  const p = plan(), pair = p.storage.find(room => room.layer === 'upper').pairs[0]
  const branch = { plan: p, shaft: { depth: 32, entry: true, landings: { upper: true } }, storage: { pairs: { [pair.id]: true } }, ladderWant: { at: Date.now(), count: 2 } }
  calls.length = 0
  const f = supplies(branch, {})
  await f.supplies.ensure(p, { layer: 'upper' })
  assert.deepEqual(calls, [], 'no walk to the room')
  assert.ok(f.acquired.length > 0, 'something is gathered here instead')
  delete branch.ladderWant
  await supplies(branch, {}).supplies.ensure(p, { layer: 'upper' })
  assert.deepEqual(calls, ['room'], 'without the ask the room is read as before')
})
