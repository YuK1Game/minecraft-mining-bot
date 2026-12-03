'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { builderWorld } = require('./helpers/waterguard-builder-world')
const model = require('../src/modes/house/waterguard-blueprint')
const site = require('../src/modes/house/waterguard-site')
const { runWaterguard, progressOf, near, returnOnFoot } = require('../src/modes/house/waterguard-runtime')
const { accessLayout } = require('../src/modes/house/waterguard-access')
const { createWaterguardApproach } = require('../src/modes/house/waterguard-approach')
const { mineWorldScope } = require('../src/modes/mining/mine-state')

// Live 2026-12-04 04:51 JST (.local/incidents/20261204-045119-standstill-STANDSTILL.json):
// After restarting underground and returning to the surface west of the plot
// (feet ~(-8, -7, -10) from origin), WATERGUARD_SITE_UNKNOWN kept returning
// WATERGUARD_SITE_LOOK without moving because mid was unreceived/behind doors
// and waterguard-approach refused feet.y < origin.y - 5.
function setupWestLowSite (t) {
  const w = builderWorld(t)
  const origin = { x: w.origin.x, y: w.origin.y, z: w.origin.z, rotation: 0, blueprint: model.ID }
  const state = progressOf(w.ctx)
  state.origin = { ...origin }
  state.operational = true
  state.adopted = true
  w.ctx.shared.playerHouse = { origin: { ...origin }, operational: true, spawn: true }
  const read = w.ctx.getBlock
  let received = false
  w.ctx.getBlock = (x, y, z) => !received && x >= origin.x + 4 ? { known: false } : read(x, y, z)
  const westLow = { x: origin.x - 8 + 0.5, y: origin.y - 7, z: origin.z - 10 + 0.5 }
  w.setFeet(westLow)
  assert.equal(near(w.feet(), origin), true)
  const point = accessLayout(origin).approach
  assert.equal(returnOnFoot(w.feet(), point), false)
  return { w, origin, point, westLow, markReceived: () => { received = true } }
}

test('WATERGUARD_SITE_UNKNOWN from lower west ground travels to the approach when mid is unreceived', async t => {
  const { w, origin, point, markReceived } = setupWestLowSite(t)
  const trips = []
  w.ctx.travelTo = async req => {
    trips.push(req)
    w.setFeet({ ...point })
    markReceived()
  }
  const out = await runWaterguard(w.ctx)
  assert.equal(trips.length, 1)
  assert.equal(trips[0].destination.x, point.x)
  assert.equal(trips[0].destination.z, point.z)
  assert.equal(out.phase, 'working')
  assert.equal(out.code, 'WATERGUARD_SITE_LOOK')
  assert.equal(site.preparationSteps(origin, w.ctx.getBlock).blocked, null)
})

test('WATERGUARD_SITE_UNKNOWN falls back to walking to the nearest plot edge when travelTo is unavailable', async t => {
  const { w, origin } = setupWestLowSite(t)
  w.ctx.travelTo = undefined
  const approached = []
  w.ctx.hands.approach = async target => {
    approached.push(target)
    w.setFeet({ x: target.x, y: target.y, z: target.z })
    return true
  }
  const out = await runWaterguard(w.ctx)
  assert.equal(approached.length, 1)
  assert.equal(Math.floor(approached[0].x), origin.x - 1)
  assert.equal(approached[0].y, origin.y)
  assert.equal(Math.floor(approached[0].z), origin.z - 1)
  assert.equal(out.phase, 'working')
  assert.equal(out.code, 'WATERGUARD_SITE_LOOK')
})

test('WATERGUARD_SITE_UNKNOWN reports waiting when no route moves closer to the plot', async t => {
  const { w } = setupWestLowSite(t)
  w.ctx.travelTo = async () => {}
  w.ctx.hands.approach = async () => false
  w.ctx.hands.walk = async () => false
  w.ctx.hands.block = undefined
  const out = await runWaterguard(w.ctx)
  assert.equal(out.phase, 'waiting')
  assert.equal(out.code, 'WATERGUARD_SITE_LOOK_UNREACHED')
})

test('waterguard-approach walks from lower outdoor ground below origin.y - 5 but refuses while inside the mine', async t => {
  const w = builderWorld(t)
  const origin = { x: w.origin.x, y: w.origin.y, z: w.origin.z, rotation: 0, blueprint: model.ID }
  const target = { x: origin.x - 2 + 0.5, y: origin.y, z: origin.z + 0.5 }
  w.put({ x: origin.x - 2, y: origin.y - 1, z: origin.z }, 'stone')
  w.put({ x: origin.x - 2, y: origin.y, z: origin.z }, 'air')
  w.put({ x: origin.x - 2, y: origin.y + 1, z: origin.z }, 'air')
  const lowOutdoor = { x: origin.x - 4 + 0.5, y: origin.y - 7, z: origin.z + 0.5 }
  w.setFeet(lowOutdoor)
  let walks = 0
  w.ctx.hands.walk = async to => { walks++; w.setFeet({ ...to }); return true }

  const approach = createWaterguardApproach(w.ctx, origin)
  assert.equal(await approach.go(target), true)
  assert.equal(walks, 1)

  // Inside the mine shaft at the same low Y: mining return owns the way up.
  w.setFeet(lowOutdoor)
  walks = 0
  w.ctx.memory.early.mine = {
    branch: {
      shaft: { built: true },
      plan: {
        id: 'test-mine',
        scope: mineWorldScope(w.ctx.runtime.raw()),
        site: { anchor: { x: origin.x - 4, z: origin.z }, direction: 'east', length: 20, width: 10 },
        shaft: { bottomY: origin.y - 20, topY: origin.y, columns: [{ x: origin.x - 4, z: origin.z }] },
        layers: []
      }
    }
  }
  const inMineApproach = createWaterguardApproach(w.ctx, origin)
  assert.equal(await inMineApproach.go(target), false)
  assert.equal(walks, 0)
})
