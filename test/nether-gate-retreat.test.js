'use strict'
// Hurt in the Nether near the gate, the walk back asks the fight to give way (dragon-nether-route.js
// `returnAlongRoute` → combat-coordinator.js `yieldToGate`). Live 2026-12-07 18:34:57-18:35:42 JST: by the gate's
// magma cubes 「記録済みの退路をゲートまで戻ります」 waited for each fight and the Bot died 20 m from the portal.
const test = require('node:test')
const assert = require('node:assert/strict')
const { returnAlongRoute } = require('../src/modes/dragon-nether-route')

function ctx (health, feet) {
  const air = { known: true, name: 'minecraft:air', boundingBox: 'empty', extra: [] }
  return { shared: {}, getFeet: () => feet, where: () => feet, getBlock: () => air, hands: { walk: async () => false }, cancelled: () => false,
    runtime: { raw: () => ({ health, dimension: 'nether' }), host: () => ({ world: { revision: () => 1 } }) } }
}

test('hurt on the way back, the fight gives way for a few seconds, near the gate or far; healthy, it does not', async () => {
  const nether = { gate: { x: 1966, y: 75, z: 1440 }, route: [] }
  const hurt = ctx(10.2, { x: 1967.5, y: 75, z: 1455.5 })
  await returnAlongRoute(hurt, nether).catch(() => null)
  assert.ok(hurt.shared.gateRetreat?.until > Date.now())
  const well = ctx(18, { x: 1967.5, y: 75, z: 1455.5 })
  await returnAlongRoute(well, nether).catch(() => null)
  assert.equal(well.shared.gateRetreat, undefined)
  const far = ctx(8, { x: 2013.5, y: 90, z: 1495.5 })
  await returnAlongRoute(far, nether).catch(() => null)
  assert.ok(far.shared.gateRetreat?.until > Date.now(), '100 m out too (19:02 JST)')
})
