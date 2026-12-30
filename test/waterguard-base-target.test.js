'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { baseTarget, woodedNear, basePlan, costAt } = require('../src/modes/house/base-target')
const { biomeAt, biomeName } = require('../src/modes/seedmap/seed-biomes')
const { predictedFortresses } = require('../src/modes/nether/fortress-seed')
const { chooseSite } = require('../src/modes/house/waterguard-runtime')

const NEW_WORLD = '7846798221021250307', OLD_WORLD = '2554692787878617770'

// What the Bot met in the old world on the stronghold road (live 2026-12-12 JST): the iceberg sea and the deep snow.
test('the seed biomes match what the Bot met in the old world', () => {
  assert.equal(biomeName(biomeAt(OLD_WORLD, 16971, 13017, 60)), 'frozen_ocean')
  assert.equal(biomeName(biomeAt(OLD_WORLD, 16771, 12742, 65)), 'snowy_plains')
  assert.equal(biomeAt(null, 0, 0), null)
})

test('the base goes by the stronghold and the fortress, not at the spawn and not at their plain midpoint', () => {
  const here = { x: 230, z: 137 }
  const t = baseTarget(NEW_WORLD, here)
  assert.ok(t, 'a target is given')
  assert.ok(t.cost < t.stayCost, JSON.stringify(t))
  const fortress = predictedFortresses(NEW_WORLD, { x: t.x / 8, z: t.z / 8 }, 1)[0]
  const mid = { x: (t.stronghold.x + fortress.x * 8) / 2, z: (t.stronghold.z + fortress.z * 8) / 2 }
  assert.ok(costAt(t, here, t.stronghold, fortress) <= costAt(mid, here, t.stronghold, fortress) + 1)
  assert.equal(baseTarget(null, here), null)
})

test('a target with no trees moves to the nearest wooded ground', () => {
  // The old world's stronghold stood under mushroom fields; the base goes to woods beside them.
  const plan = basePlan(OLD_WORLD, { x: 15366, z: 11471 })
  assert.equal(plan.ideal.biome, 'mushroom_fields')
  assert.equal(plan.woods, true)
  assert.match(plan.biome, /forest|taiga|savanna|jungle/)
  const w = woodedNear(OLD_WORLD, plan.ideal)
  assert.deepEqual({ x: w.x, z: w.z }, { x: plan.x, z: plan.z })
})

function fakeCtx (feet, seed) {
  const lines = [], trips = []
  const ctx = {
    feet, lines, trips,
    getFeet: () => ({ ...ctx.feet }), getBlock: () => null, cancelled: () => false, saveMine: async () => true, log: s => lines.push(s),
    shared: {}, memory: { early: {} }, cells: () => null,
    runtime: { host: () => ({ meta: { startGame: { seed } } }) },
    travelTo: async ({ destination }) => { trips.push(destination); ctx.feet = { x: destination.x, y: 70, z: destination.z } }
  }
  return ctx
}

test('a fresh world walks to the planned base before it looks for the plot there', async () => {
  const ctx = fakeCtx({ x: 230, y: 120, z: 137 }, NEW_WORLD), state = {}
  const looked = []
  const find = async (get, at) => { looked.push(at); return { x: Math.floor(at.x), y: 70, z: Math.floor(at.z) } }
  const first = await chooseSite(ctx, state, find)
  assert.equal(first.code, 'WATERGUARD_BASE_TRIP')
  assert.equal(looked.length, 0, 'no plot is looked for at the spawn')
  assert.equal(ctx.trips.length, 1)
  const second = await chooseSite(ctx, state, find)
  assert.equal(second.code, 'WATERGUARD_SITE_SELECTED')
  assert.equal(state.basePlan.arrived, true)
  assert.ok(Math.hypot(state.origin.x - state.basePlan.x, state.origin.z - state.basePlan.z) <= 64)
})

test('a running world with an earlier house never moves its base, and a trip that gains nothing is given up', async () => {
  const kept = fakeCtx({ x: 230, y: 120, z: 137 }, NEW_WORLD)
  const old = { previousHouse: { origin: { x: 230, y: 120, z: 137 } } }
  const r = await chooseSite(kept, old, async () => ({ x: 230, y: 120, z: 137 }))
  assert.equal(r.code, 'WATERGUARD_SITE_SELECTED')
  assert.equal(kept.trips.length, 0)

  const stuck = fakeCtx({ x: 230, y: 120, z: 137 }, NEW_WORLD), state = {}
  stuck.travelTo = async () => { stuck.trips.push(1) }
  let last = null
  for (let i = 0; i < 10 && !state.origin; i++) last = await chooseSite(stuck, state, async (g, at) => ({ x: Math.floor(at.x), y: 120, z: Math.floor(at.z) }))
  assert.equal(state.basePlan.givenUp, true)
  assert.equal(last.code, 'WATERGUARD_SITE_SELECTED')
  assert.ok(stuck.trips.length <= 7)
})

test('with no seed the base is looked for where the Bot stands, as before', async () => {
  const ctx = fakeCtx({ x: 230, y: 120, z: 137 }, null), state = {}
  const r = await chooseSite(ctx, state, async () => ({ x: 230, y: 120, z: 137 }))
  assert.equal(r.code, 'WATERGUARD_SITE_SELECTED')
  assert.equal(ctx.trips.length, 0)
})
