'use strict'
// From the porch between the iron doors, the way home goes through the inner door into the room first, with the final
// layout, even while the home is still routed as the starter (src/modes/house/waterguard-home-route.js).
//
// Live 2026-12-02 14:17 JST: feet (15338.5, 79, 11518.4) in the porch, raw meat to cook at the furnace in the room,
// the outer door's porch button not yet placed; 「集めた材料を本拠点で調理します」 with NO_BUILD_ROUTE (18 cells) every 2 s.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const access = require('../src/modes/house/waterguard-access')

const ORIGIN = { x: 15325, y: 78, z: 11505, blueprint: 'waterguard-storage-rooftop', rotation: 0, constructionStage: 'starter' }
const ROOM = { x: 15338.5, y: 79, z: 11515.5 }

test('in the porch: the inner door first, then the furnace in the room', async () => {
  const crossings = []
  const original = access.crossWaterguard
  let feet = { x: 15338.5, y: 79, z: 11518.4 }
  access.crossWaterguard = async options => {
    crossings.push({ direction: options.direction, stage: options.origin.constructionStage ?? null })
    if (access.waterguardRoom(options.origin, feet)) return true
    feet = { ...ROOM }
    return true
  }
  delete require.cache[require.resolve('../src/modes/house/waterguard-home-route')]
  delete require.cache[require.resolve('../src/modes/house/house-door')]
  try {
    const { approachWaterguardHome } = require('../src/modes/house/waterguard-home-route')
    const furnace = { x: 15330, y: 79, z: 11513 }
    const approached = []
    const ctx = {
      shared: { playerHouse: { origin: ORIGIN } }, getBlock: () => null, getFeet: () => feet, cancelled: () => false, log () {},
      hands: { walk: async () => true, approach: async at => { approached.push(at); feet = { x: 15331.5, y: 79, z: 11514.5 }; return true } },
      operations: { quarry: { travelStatus: () => ({ busy: false }) }, interactions: {} }, runtime: {}
    }
    const arrived = await approachWaterguardHome(ctx, furnace)
    assert.equal(crossings[0].direction, 'enter')
    assert.equal(crossings[0].stage, null)
    assert.deepEqual(approached, [furnace])
    assert.equal(arrived, true)
  } finally {
    access.crossWaterguard = original
    delete require.cache[require.resolve('../src/modes/house/waterguard-home-route')]
    delete require.cache[require.resolve('../src/modes/house/house-door')]
  }
})
