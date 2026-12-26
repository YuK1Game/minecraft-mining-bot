'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { createPlayerShelter } = require('../src/modes/player-shelter')

function scene (issue) {
  const shared = { playerWanted: true, travelNight: { reason: 'night', cover: { x: 21, y: 89, z: 53 } } }
  const bag = { crafting_table: 1, cobblestone: 75, oak_log: 8, beef: 4, chicken: 1, diamond_pickaxe: 1 }
  const cells = new Map(), key = p => [p.x, p.y, p.z].join(), calls = [], logs = []
  const inventory = () => ({ known: true, items: Object.entries(bag).filter(([, n]) => n > 0).map(([name, count]) => ({ name: 'minecraft:' + name, count })) })
  const tools = {
    inventory, log: line => logs.push(line), feet: () => ({ x: 21.5, y: 87, z: 53.5 }), cancelled: () => false,
    getBlock: (x, y, z) => {
      if (issue === 'unknown' && y === 89 && x !== 21 || issue === 'unknown' && z !== 53) return { known: false }
      const name = cells.get([x, y, z].join()) ?? (x === 21 && z === 53 && y < 89 && y > 86 ? 'air' : 'dirt')
      return { name: 'minecraft:' + name, known: true, boundingBox: name === 'air' ? 'empty' : 'block' }
    },
    mine: async p => { calls.push('dig'); assert.equal(p.y, 88); cells.set(key(p), 'air'); return true },
    place: async (p, name) => {
      const item = name.slice(10)
      calls.push('place ' + item)
      cells.set(key(p), item)
      if (issue !== 'no-spend') bag[item]--
      return true
    },
    craft: async (name, _, at) => {
      if (name === 'minecraft:oak_planks') { bag.oak_log--; bag.oak_planks = 4; return true }
      assert.equal(name, 'minecraft:furnace')
      assert.equal(cells.get(key(at)), 'crafting_table')
      bag.cobblestone -= 8
      bag.furnace = 1
      return true
    },
    recover: async p => {
      const item = cells.get(key(p))
      calls.push('recover ' + item)
      if (issue === 'no-pickup') return
      cells.set(key(p), 'air')
      bag[item]++
    },
    smelt: async (at, raw, n, fuel, amount, output) => {
      assert.equal(cells.get(key(at)), 'furnace')
      calls.push('cook ' + raw)
      if (issue === 'no-output') return n
      bag[raw.slice(10)] -= n
      bag[fuel.slice(10)] -= amount
      bag[output.slice(10)] = n
      return n
    }
  }
  const origin = { x: 14, y: 95, z: issue === 'home' ? 20 : -20 }
  const time = issue === 'late' ? 23600 : 16500
  const shelter = createPlayerShelter({ getMode: () => 'player', shared, getClock: () => ({ time, source: 'server_set_time' }),
    getVitals: () => ({ health: 19, hunger: 20 }), agent: { running: () => false },
    prepare: pit => require('../src/modes/pit-meals').prepareMeals(pit, { ...tools, origin, time }) })
  return { shared, bag, calls, logs, tools, cells, origin, time, run: () => shelter.tick() }
}

test('a long trip hands a sealed stop to the shelter only for actionable night cooking', async () => {
  const { expeditionTrip } = require('../src/modes/dragon-trip')
  const { mealStop } = require('../src/modes/pit-meals')
  for (const issue of ['unknown', 'home', 'late', 'fresh', 'no-meat']) {
    const f = scene(issue)
    if (issue === 'no-meat') f.bag.beef = f.bag.chicken = 0
    let busy = false, ticks = 0, cancels = 0
    const status = () => ({ busy, operationId: 4, phase: ticks ? 'night' : 'moving' })
    const trip = await expeditionTrip({
      status, start: () => { busy = true; return status() }, cancel: () => { cancels++; busy = false },
      cancelled: () => mealStop(status(), f.shared.travelNight, { ...f.tools, origin: f.origin, time: f.time }),
      sleep: () => { if (++ticks >= 3) busy = false }
    })
    assert.equal(trip.ended, issue === 'fresh' ? 'cancelled' : 'finished', issue)
    assert.equal(cancels, issue === 'fresh' ? 1 : 0)
    assert.deepEqual(f.calls, [])
    if (cancels) {
      assert.equal(ticks, 1)
      await f.run()
      assert.equal(f.bag.cooked_beef, 4)
    }
  }
})

test('a sealed night stop far from home cooks the meat in a recess without opening the lid', async () => {
  const f = scene()
  await f.run()
  assert.equal(f.bag.cooked_beef, 4)
  assert.equal(f.bag.cooked_chicken, 1)
  assert.equal(f.bag.crafting_table, 1)
  assert.equal(f.bag.furnace, 1)
  assert.equal(f.bag.cobblestone, 67)
  assert.equal(f.tools.getBlock(21, 89, 53).name, 'minecraft:dirt')
  assert.ok(f.shared.travelNight.cover)
  await f.run()
  assert.equal(f.calls.filter(v => v === 'dig').length, 1)
})

test('the field kitchen leaves unknown walls, home grounds and a near dawn untouched', async () => {
  for (const issue of ['unknown', 'home', 'late']) {
    const f = scene(issue)
    await f.run()
    assert.deepEqual(f.calls, [], issue)
  }
})

test('the sealed kitchen only asks the workstation owner to collect its furnace when cold', async () => {
  const f = scene()
  f.shared.travelNight.mealsAt = f.shared.travelNight.cover
  f.cells.set('22,88,53', 'lit_furnace')
  await f.run()
  assert.deepEqual(f.calls, [])
  f.cells.set('22,88,53', 'furnace')
  await f.run()
  assert.deepEqual(f.calls, ['recover furnace'])
})

test('a missing consumption, pickup or food receipt cannot advance the sealed kitchen', async () => {
  for (const issue of ['no-spend', 'no-pickup', 'no-output']) {
    const f = scene(issue)
    await f.run()
    if (issue !== 'no-output') assert.equal(f.calls.includes('place furnace'), false)
    assert.equal(f.logs.some(s => s.includes('受け取りました')), false)
    assert.ok(f.shared.travelNight.cover)
  }
})

test('an active shelter shows cooking and then the night wait over a pending expedition', async () => {
  const shared = { playerWanted: true, travelNight: { reason: 'night', cover: { x: 21, y: 89, z: 53 } } }
  let observed
  const shelter = createPlayerShelter({ getMode: () => 'player', shared, getClock: () => ({ time: 17000, source: 'server_set_time' }),
    getVitals: () => ({ health: 19, hunger: 20 }), agent: { running: () => false }, prepare: async (_, report) => {
      report('避難穴で牛肉を焼いています。')
      observed = player.status()
    } })
  const player = require('../src/modes/player-mode').createPlayerMode({
    shared, getMode: () => 'player', agent: {}, shelter,
    expedition: { owns: () => true, record: () => null, status: () => ({ phase: 'waiting', reason: '待っています' }) }
  })
  await shelter.tick()
  assert.equal(observed?.phase, 'sheltering')
  assert.match(observed.reason, /牛肉/)
  assert.match(player.status().reason, /ふた/)
  shared.travelNight.cover = null
  assert.equal(player.status().phase, 'waiting')
})
