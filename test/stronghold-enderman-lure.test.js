'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { lureEnderman } = require('../src/modes/stronghold/enderman-lure')

const rock = { known: true, name: 'minecraft:netherrack', boundingBox: 'block', extra: [] }
const air = { known: true, name: 'minecraft:air', boundingBox: 'empty', extra: [] }
const enderman = (id, x, z) => ({ runtimeId: id, entityType: 'minecraft:enderman', alive: true, dimension: 'nether', position: { x, y: 60, z } })

function scene (mobs, getBlock) {
  const looks = []
  const input = { stats: () => ({ target: null, running: true }), lookAt: p => looks.push(p), start () {}, stop () {} }
  const ctx = {
    getFeet: () => ({ x: 0.5, y: 60, z: 0.5 }), getBlock,
    hands: { walk: async () => true },
    runtime: { host: () => ({ entities: { snapshot: () => mobs } }), dragonItems: { input: () => input }, expeditionStrike: async () => ({}) }
  }
  return { ctx, looks }
}

test('in the open only an enderman whose head is in clear sight is looked at', async () => {
  // A wall at x = 5..6 between the Bot and the nearest; the farther one, along z, is in sight.
  const getBlock = (x, y, z) => y < 60 ? rock : (x >= 5 && x <= 6 && z >= -3 && z <= 3) ? rock : air
  const hidden = enderman('a', 12.5, 0.5), seen = enderman('b', 0.5, 20.5)
  const one = scene([hidden, seen], getBlock)
  const out = await lureEnderman(one.ctx, { dimension: 'nether', working: t => ({ reason: t }), openField: true })
  assert.equal(out.mob.runtimeId, 'b')
  assert.equal(one.looks.length, 1)
  assert.equal(one.looks[0].z, 20.5)
  // With only the hidden one, no look and no step.
  const two = scene([hidden], getBlock)
  const none = await lureEnderman(two.ctx, { dimension: 'nether', working: t => ({ reason: t }), openField: true })
  assert.equal(none.result, null)
  assert.equal(two.looks.length, 0)
})

// f5d71880 read `mob` before its declaration on the roofed path (two roofed stands, or one away from the feet):
// 「Cannot access 'mob' before initialization」. Live the roofed walk runs (2026-12-11 14:44:14 JST,
// 「エンダーマンから身を守れる高さ2の通路へ移動します。」).
test('a roof two high nearby is walked to under the nearest enderman', async () => {
  // A roof at y 62 over x = 2..3, z = 0; open sky elsewhere; the enderman 10 m off along x.
  const getBlock = (x, y, z) => y < 60 ? rock : (y === 62 && x >= 2 && x <= 3 && z === 0) ? rock : air
  const mob = enderman('a', 10.5, 0.5)
  const one = scene([mob], getBlock)
  const walks = []
  one.ctx.hands.walk = async to => { walks.push(to); return true }
  const out = await lureEnderman(one.ctx, { dimension: 'nether', working: t => ({ reason: t }), openField: true })
  assert.equal(out.mob.runtimeId, 'a')
  assert.equal(out.result?.reason, 'エンダーマンから身を守れる高さ2の通路へ移動します。')
  assert.equal(walks.length, 1)
  assert.equal(Math.floor(walks[0].x), 3, 'the roofed cell nearer the enderman')
})
