'use strict'

// 2026-12-31 19:59 JST: at night, from the tunnels and without armour, the Bot set out over the surface for 4 raw_iron
// in an old mine's room. An ore it can dig where it is waits for the day.
const test = require('node:test')
const assert = require('node:assert/strict')
const { fetchMine, nightKeepsIn } = require('../src/modes/mining/mine-fetch')

function fixture (time) {
  const old = {
    shaft: {}, storage: { pairs: { p: true } },
    plan: { id: 'old', shaft: { approach: { x: -83, y: 100, z: 75 } }, storage: [{ layer: 'lower', pairs: [{ id: 'p', positions: [{ x: -83, y: -55, z: 77 }] }] }] }
  }
  const logs = []
  return { logs,
    memory: { early: { mine: { sites: [old] } } },
    shared: {
      worldTime: { source: 'server_set_time', ticks: time },
      playerChestMemory: { seen: new Map([['-83,-55,77', [{ name: 'minecraft:raw_iron', count: 4 }]]]) }
    },
    getFeet: () => ({ x: 43.5, y: 31, z: -22.5 }),
    minePorts: { storage: { withdraw () {} } },
    log: line => logs.push(line),
    runtime: { raw: () => ({ dimension: 'overworld' }), inventory: () => ({ items: [{ name: 'minecraft:raw_iron', count: 16 }] }) }
  }
}

test('no trip for an ore over the surface is begun at night', async () => {
  const ctx = fixture(19500)
  assert.equal(await fetchMine(ctx, { name: 'raw_iron', target: 24, stockFirst: true }), null)
  assert.equal(ctx.shared.mineFetch, undefined)
  assert.deepEqual(ctx.logs, [])
})

test('by day, in the same mine, and with no clock received, nothing changes', () => {
  assert.equal(nightKeepsIn(fixture(5000), { inside: false }), false)
  assert.equal(nightKeepsIn(fixture(19500), { inside: true }), false)
  assert.equal(nightKeepsIn(fixture(undefined), { inside: false }), false)
  assert.equal(nightKeepsIn(fixture(19500), { inside: false }), true)
})
