'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { homeFurnaceFirst, homeFurnace, TRIAL } = require('../src/modes/station-yard')
const { placements } = require('../src/modes/house/house-blueprint')

const origin = { x: 100, y: 64, z: 100 }
const furnace = placements(origin).find(step => step.item === 'furnace').position

function ctx ({ feet = { x: 110.5, y: 64, z: 120.5 }, dimension = 'overworld', standing = true, spent = false } = {}) {
  return {
    shared: { playerHouse: { origin } },
    getFeet: () => feet,
    runtime: { raw: () => ({ dimension }) },
    goal: { spent: trial => spent && trial.code === TRIAL.code },
    getBlock: (x, y, z) => ({ known: true, name: standing && x === furnace.x && y === furnace.y && z === furnace.z ? 'minecraft:furnace' : 'minecraft:air', properties: {} })
  }
}

test('near the house on the overworld a furnace need goes to the house furnace instead of a new one', () => {
  assert.equal(homeFurnaceFirst(ctx()), true)
})

test('far from the house, underground, in another dimension, without a standing furnace or after three misses a furnace is placed as before', () => {
  assert.equal(homeFurnaceFirst(ctx({ feet: { x: 200.5, y: 64, z: 100.5 } })), false)
  assert.equal(homeFurnaceFirst(ctx({ feet: { x: 110.5, y: 20, z: 110.5 } })), false)
  assert.equal(homeFurnaceFirst(ctx({ dimension: 'nether' })), false)
  assert.equal(homeFurnaceFirst(ctx({ standing: false })), false)
  assert.equal(homeFurnaceFirst(ctx({ spent: true })), false)
})

// Live 2026-12-04 14:22-14:32 JST: after three failed approaches to the home furnace from the flooded porch,
// homeFurnace() returned null and let dragon-supplies fall through to placing a portable furnace within 48m.
test('homeFurnace refuses portable furnace fallback within 48m of the house even after TRIAL is spent', async () => {
  const blocked = await homeFurnace(ctx({ spent: true }))
  assert.ok(blocked && !blocked.at, 'returns a non-null hold instead of falling through to portable placement')
  assert.equal(blocked.result?.code, 'HOME_FURNACE_UNREACHED')
  assert.equal(await homeFurnace(ctx({ feet: { x: 200.5, y: 64, z: 100.5 }, spent: true })), null)
})

// Live 2026-12-08 14:49-15:05 JST: spent at the outer door, the way stayed spent until the goal's third decision.
test('a spent way to the house furnace within the yard is tried again after 90 s', async () => {
  let now = 1000, spent = true
  const c = ctx(), lines = []
  Object.assign(c, { now: () => now, log: line => lines.push(line) })
  c.goal = { spent: trial => spent && trial.code === TRIAL.code, forget: trial => { if (trial.code === TRIAL.code) spent = false }, fail: () => ({}) }
  assert.equal((await homeFurnace(c)).result?.code, 'HOME_FURNACE_UNREACHED')
  now += 60000
  assert.equal((await homeFurnace(c)).result?.code, 'HOME_FURNACE_UNREACHED')
  assert.equal(spent, true)
  now += 31000
  try { await homeFurnace(c) } catch { /* the walk itself is not wired here */ }
  assert.equal(spent, false)
  assert.ok(lines.some(line => /もう一度試します/.test(line)))
})

// Live 2026-12-10 22:15-22:16 JST: a table placement just outside the house walked between two cells 22 times.
test('within the yard a crafting need goes to the house table; far, spent or with no table standing it does not', async () => {
  const { homeTable, TABLE_TRIAL } = require('../src/modes/station-yard')
  const table = placements(origin).find(step => step.item === 'crafting_table').position
  const make = (opts = {}) => {
    const c = ctx(opts)
    c.getBlock = (x, y, z) => ({ known: true, name: opts.standing !== false && x === table.x && y === table.y && z === table.z ? 'minecraft:crafting_table' : 'minecraft:air', properties: {} })
    c.goal = { spent: trial => opts.spent === true && trial.code === TABLE_TRIAL.code, fail: () => ({}) }
    c.cancelled = () => false
    return c
  }
  assert.equal(await homeTable(make({ feet: { x: 200.5, y: 64, z: 100.5 } })), null)
  assert.equal(await homeTable(make({ standing: false })), null)
  assert.equal(await homeTable(make({ spent: true })), null, 'after three misses a table is placed again')
  assert.equal(await homeTable(make({ dimension: 'nether' })), null)
  let walked = false
  try { const out = await homeTable(make()); walked = out !== null } catch { walked = true /* the walk itself is not wired here */ }
  assert.equal(walked, true, 'near the house it goes to the house table')
})
