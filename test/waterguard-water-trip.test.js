'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { bucketTrip } = require('../src/modes/house/waterguard-water-trip')

// Live 2026-12-25 JST: the base on a hill at y 117, the sea at y 62 23-41 m from the plot.
const origin = { x: 220, y: 117, z: 120, rotation: 0, blueprint: 'waterguard-storage-rooftop', constructionStage: 'starter' }
const sea = { x: 207, y: 62, z: 116 }
const pit = { x: 216, y: 116, z: 110 }

test('the water far under the hill is travelled to at its height, and the pit far over the water too', () => {
  const down = bucketTrip({ action: 'refill', here: { x: 216.5, y: 117, z: 111.5 }, position: sea, known: true, origin })
  assert.deepEqual(down.destination, { x: 207, y: 63, z: 116 })
  assert.match(down.line, /補水する水場 \(207, 62, 116\)/)
  const up = bucketTrip({ action: 'pour', here: { x: 208.5, y: 63, z: 117.5 }, position: pit, known: true, origin })
  assert.deepEqual(up.destination, { x: 216, y: 117, z: 110 })
  assert.match(up.line, /その高さまで戻ります/)
})

test('water near and level with the Bot is walked to, and on the plot only far or unreceived water is a trip', () => {
  assert.equal(bucketTrip({ action: 'refill', here: { x: 214.5, y: 117, z: 111.5 }, position: pit, known: true, origin }), null)
  assert.equal(bucketTrip({ action: 'pour', here: { x: 214.5, y: 117, z: 111.5 }, position: pit, known: true, origin }), null)
  // On the roof of the plot, ten over the pit: the ladders and the walk, as before.
  assert.equal(bucketTrip({ action: 'refill', here: { x: 228.5, y: 127, z: 128.5 }, position: pit, known: true, origin }), null)
  assert.equal(bucketTrip({ action: 'waterlog', here: { x: 228.5, y: 117, z: 128.5 }, position: { x: 230, y: 127, z: 130 }, known: true, origin }), null)
  // From the plot to the sea under the hill: farther down than any height of the build.
  assert.deepEqual(bucketTrip({ action: 'refill', here: { x: 228.5, y: 117, z: 128.5 }, position: sea, known: true, origin }).destination, { x: 207, y: 63, z: 116 })
  // Water not received, or farther than 36 m along: a trip from anywhere, as before (now to its height).
  assert.deepEqual(bucketTrip({ action: 'refill', here: { x: 228.5, y: 117, z: 128.5 }, position: sea, known: false, origin }).destination, { x: 207, y: 63, z: 116 })
  assert.ok(bucketTrip({ action: 'refill', here: { x: 228.5, y: 117, z: 128.5 }, position: { x: 290, y: 116, z: 128 }, known: true, origin }))
  assert.equal(bucketTrip({ action: 'refill', here: null, position: sea, known: true, origin }), null)
})
