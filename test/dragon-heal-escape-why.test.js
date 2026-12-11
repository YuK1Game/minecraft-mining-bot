'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { escapeHazard } = require('../src/modes/dragon-heal-escape')

// Live 2026-12-10 00:56 JST: three refused escape walks left no reason in the log.
test('a refused escape walk names each refusal', async () => {
  const getBlock = (x, y, z) => y === 70 ? { known: true, name: 'minecraft:netherrack', boundingBox: 'block' } : { known: true, name: 'minecraft:air', boundingBox: 'empty' }
  const lines = []
  const ctx = { getBlock, log: line => lines.push(line), hands: { walk: async () => false, why: () => 'Lava prediction unsupported' } }
  const out = await escapeHazard({ ctx, shared: {}, feet: { x: 0.5, y: 71, z: 0.5 }, inFire: true, onFire: false, losingHealth: false })
  assert.equal(out, null)
  assert.equal(lines.length, 1)
  assert.match(lines[0], /近い 3 マスへ歩けませんでした \[.+:Lava prediction unsupported \/ .+ \/ .+\]/)
})

// Live 2026-12-11 15:37:41-50 JST: 11 burns, each ending the step out of the fire.
test('the walk out of fire asks the movement to go on through the burns', async () => {
  const getBlock = (x, y, z) => y === 70 ? { known: true, name: 'minecraft:netherrack', boundingBox: 'block' } : { known: true, name: 'minecraft:air', boundingBox: 'empty' }
  const asked = []
  const ctx = { getBlock, log: () => {}, hands: { walk: async (to, how) => { asked.push(how); return true } } }
  const out = await escapeHazard({ ctx, shared: {}, feet: { x: 0.5, y: 71, z: 0.5 }, inFire: true, onFire: false, losingHealth: false })
  assert.equal(out.phase, 'recovering')
  assert.deepEqual(asked, [{ throughDamage: true }])
})

test('the scaffold walk hands throughDamage to the movement, and only when asked', async () => {
  const { createScaffoldPorts } = require('../src/modes/player-scaffold-ports')
  const starts = []
  let feet = { x: 0.5, y: 71, z: 0.5 }
  const air = { known: true, name: 'minecraft:air', boundingBox: 'empty' }, rock = { known: true, name: 'minecraft:netherrack', boundingBox: 'block' }
  const ports = createScaffoldPorts({
    operations: { movement: { start: (target, options) => { starts.push(options); feet = { ...target }; return { phase: 'moving' } }, stop () {}, snapshot: () => ({ phase: 'arrived' }) } },
    disposed: () => false, log () {}, getBlock: (x, y, z) => y < 71 ? rock : air, getInventory: () => null,
    getMotion: () => ({ phase: 'arrived', serverConfirmed: true }), getHealth: () => 20, getHeld: () => null, getFeet: () => feet
  })
  await ports.walk({ x: 2.5, y: 71, z: 0.5 }, { throughDamage: true })
  await ports.walk({ x: 4.5, y: 71, z: 0.5 })
  assert.equal(starts.length >= 2, true)
  assert.equal(starts[0].throughDamage, true)
  assert.equal(starts.at(-1).throughDamage, undefined)
})
