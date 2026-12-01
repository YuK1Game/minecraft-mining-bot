'use strict'

// More buckets for the watering from iron already carried (src/modes/house/waterguard-buckets.js).
// Live 2026-12-02 04:26-04:30 JST: one bucket, a walk to the pool for every cell, three iron ingots in the bag.
const test = require('node:test')
const assert = require('node:assert/strict')
const { bucketWanted, moreBuckets, WANT, LOOKS } = require('../src/modes/house/waterguard-buckets')

const bag = rows => ({ known: true, items: Object.entries(rows).map(([name, count], slot) => ({ slot, name: `minecraft:${name}`, count })) })
const started = () => ({ starter: { upgrade: { started: true } } })

test('one more bucket is wanted while the build waters, a bucket is carried and three ingots are in the bag', () => {
  assert.deepEqual(bucketWanted(bag({ water_bucket: 1, iron_ingot: 3 }), started()), { empty: 0, total: 1 })
  assert.deepEqual(bucketWanted(bag({ water_bucket: 1, bucket: 1, iron_ingot: 5 }), started()), { empty: 1, total: 2 })
  assert.equal(bucketWanted(bag({ water_bucket: 1, iron_ingot: 2 }), started()), null, 'no iron is fetched for it')
  assert.equal(bucketWanted(bag({ iron_ingot: 9 }), started()), null, 'the first bucket is the plan\'s own')
  assert.equal(bucketWanted(bag({ water_bucket: 2, bucket: WANT - 2, iron_ingot: 9 }), started()), null, 'enough')
  assert.equal(bucketWanted(bag({ water_bucket: 1, iron_ingot: 3 }), { starter: { upgrade: { started: false } } }), null, 'before the build nothing')
  assert.equal(bucketWanted({ known: false, items: [] }, started()), null)
})

test('the material step makes it without gathering; the making is said once and given up after its looks', async () => {
  const rows = { water_bucket: 1, iron_ingot: 3 }, calls = [], logs = []
  let makes = false
  const ctx = { getInventory: () => bag(rows), log: line => logs.push(line) }
  const material = async (_, step, options) => { calls.push([step.item, options.minimum, options.allowGather]); if (makes) { rows.bucket = 1; rows.iron_ingot = 0 } return { ready: makes } }
  const state = started()
  for (let look = 0; look < LOOKS; look++) assert.deepEqual(await moreBuckets(ctx, state, material), { made: false })
  assert.equal(await moreBuckets(ctx, state, material), null, 'the watering goes on with one bucket')
  assert.equal(calls.length, LOOKS)
  assert.deepEqual(calls[0], ['bucket', 1, false])
  assert.equal(logs.length, 1)
  // A new count starts the looks again (an ingot came, a bucket was taken from a chest).
  delete state.bucketWork
  makes = true
  assert.deepEqual(await moreBuckets(ctx, state, material), { made: true })
  assert.equal(state.bucketWork, undefined)
  assert.equal(await moreBuckets(ctx, state, material), null, 'no iron left: nothing more')
  assert.match(logs.at(-1), /バケツを 2 個にしました/)
})
