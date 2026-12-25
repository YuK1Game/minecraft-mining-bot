'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { createPlayerShelter } = require('../src/modes/player-shelter')

function scene (issue) {
  const cover = { x: 13, y: 94, z: -28 }
  const shared = { playerWanted: true, travelNight: { cover, reason: 'night' } }
  const bag = { oak_log: 3, oak_planks: 4, stick: 3, white_wool: 2 }
  const changed = new Map(), key = p => [p.x, p.y, p.z].join(',')
  const getBlock = (x, y, z) => {
    if (issue === 'unknown' && y === 94 && (x !== 13 || z !== -28)) return { known: false }
    const name = changed.get([x, y, z].join(',')) ?? (x === 13 && z === -28 && [92, 93].includes(y) ? 'air' : 'dirt')
    return { name: 'minecraft:' + name, known: true, boundingBox: name === 'air' ? 'empty' : 'block' }
  }
  const inventory = () => ({ known: true, items: Object.entries(bag).filter(([, n]) => n > 0).map(([name, count]) => ({ name: 'minecraft:' + name, count })) })
  const calls = []
  const tools = {
    getBlock, inventory, feet: () => ({ x: 13.5, y: 92, z: -27.5 }), cancelled: () => false, log () {},
    mine: async p => { calls.push('mine'); assert.equal(p.y, 93); changed.set(key(p), 'air'); return true },
    place: async p => { calls.push('place'); if (issue !== 'no-consumption') bag.crafting_table--; changed.set(key(p), 'crafting_table'); return true },
    craft: async (name, times, table) => {
      const item = name.slice(10)
      calls.push(item)
      if (item === 'oak_planks') { bag.oak_log--; bag.oak_planks += 4 }
      if (item === 'crafting_table') { bag.oak_planks -= 4; bag.crafting_table = 1 }
      if (item.startsWith('wooden_')) {
        assert.equal(changed.get(key(table)), 'crafting_table')
        bag.oak_planks -= item === 'wooden_sword' ? 2 : 3
        bag.stick -= item === 'wooden_sword' ? 1 : 2
        bag[item] = 1
      }
      return true
    },
    recover: async p => { calls.push('recover'); changed.set(key(p), 'air'); bag.crafting_table++ }
  }
  const shelter = createPlayerShelter({ getMode: () => 'player', shared, getClock: () => ({ time: 16000, source: 'server_set_time' }),
    getVitals: () => ({ health: 3, hunger: 16 }), agent: { running: () => false }, prepare: pit => require('../src/modes/pit-tools').prepareTools(pit, tools) })
  return { shelter, bag, calls, getBlock }
}

test('the covered starter makes both wooden tools in a sealed wall pocket without walking outside', async () => {
  const f = scene()
  await f.shelter.tick()
  assert.equal(f.bag.wooden_sword, 1)
  assert.equal(f.bag.wooden_pickaxe, 1)
  assert.equal(f.bag.crafting_table, 1)
  assert.equal(f.getBlock(13, 94, -28).name, 'minecraft:dirt')
  assert.equal(f.bag.white_wool, 2)
  assert.ok(f.shelter.status().active)
})

test('the shelter never digs an unknown wall or uses a table without consumption', async () => {
  const unknown = scene('unknown')
  await unknown.shelter.tick()
  assert.deepEqual(unknown.calls, [])
  const stale = scene('no-consumption')
  await stale.shelter.tick()
  assert.ok(stale.calls.includes('place'))
  assert.equal(stale.bag.wooden_sword, undefined)
  assert.equal(stale.bag.wooden_pickaxe, undefined)
})

test('the morning climbs only through received air inside the original hole and stops on a refused pillar', async () => {
  const { refillPit } = require('../src/modes/pit-tools')
  for (const stop of ['clear', 'closed', 'refused', 'outside']) {
    const cover = { x: 13, y: 94, z: -28 }
    let y = 92, tries = 0
    await refillPit(cover, {
      feet: () => ({ x: stop === 'outside' ? 15.5 : 13.5, y, z: -27.5 }),
      block: (x, height) => ({ known: stop !== 'closed' || height !== 94, name: 'minecraft:air' }),
      pillar: async (at, height) => {
        tries++
        assert.equal(height, y)
        if (stop === 'refused') return { ok: false }
        y++
        return { ok: true }
      }
    }, () => false)
    assert.equal(tries, stop === 'clear' ? 3 : stop === 'refused' ? 1 : 0)
    assert.equal(y, stop === 'clear' ? 95 : 92)
  }
})
