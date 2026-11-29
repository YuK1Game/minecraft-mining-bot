'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { earlyKitchen, noteKitchen, kitchenKeeps, NEAR_M, MISSES, REST_MS } = require('../src/modes/early-kitchen')
const { keeping } = require('../src/modes/raw-meat-keep')
const starter = require('../src/modes/house/waterguard-starter-blueprint')
const model = require('../src/modes/house/waterguard-blueprint')

const origin = { x: 100, y: 64, z: 100, blueprint: model.ID, rotation: 0, constructionStage: 'starter' }
const furnaces = starter.plan(origin).placements.filter(step => /furnace$/.test(step.nativeItem)).map(step => step.position)
function scene ({ standing = 1, house = null } = {}) {
  let clock = 1000, feet = { x: 108.5, y: 64, z: 108.5 }
  const up = new Set(furnaces.slice(0, standing).map(p => `${p.x},${p.y},${p.z}`))
  const ctx = { shared: { playerWanted: true, botMode: 'player', dragonOwnsWork: () => true, playerHouse: house }, memory: { early: { waterguard: { origin } } },
    getBlock: (x, y, z) => ({ known: true, name: up.has(`${x},${y},${z}`) ? 'minecraft:furnace' : 'minecraft:air' }), getFeet: () => feet, now: () => clock }
  return { ctx, at: p => { feet = p }, pass: ms => { clock += ms }, now: () => clock }
}

// Live 2026-11-30 06:39-07:09 JST; user: 「かまどは拠点内のを使えば良いのでは？」
test('the base being built is a kitchen as soon as one of its planned furnaces stands', () => {
  assert.ok(furnaces.length >= 1)
  assert.equal(earlyKitchen(scene({ standing: 0 }).ctx), null, 'no furnace yet')
  const k = earlyKitchen(scene({ standing: 1 }).ctx)
  assert.deepEqual(k.furnaces, [furnaces[0]])
  assert.equal(earlyKitchen(scene({ standing: 1, house: { origin } }).ctx), null, 'a registered house has its own kitchen')
})

test('near that kitchen raw meat is kept for it even when the Bot is hurt, but not when it starves or is far away', () => {
  const s = scene()
  assert.equal(keeping(s.ctx.shared, { hunger: 15, health: 10.9 }), false, 'with no kitchen noted, a hurt Bot eats it raw as before')
  assert.equal(noteKitchen(s.ctx, earlyKitchen(s.ctx)), true)
  assert.equal(kitchenKeeps(s.ctx.shared, s.now), true)
  const keep = v => { const real = Date.now; Date.now = s.now; try { return keeping(s.ctx.shared, v) } finally { Date.now = real } }
  assert.equal(keep({ hunger: 15, health: 10.9 }), true)
  assert.equal(keep({ hunger: 6, health: 10.9 }), false, 'starving comes first')
  s.at({ x: 108.5 + NEAR_M + 10, y: 64, z: 108.5 })
  assert.equal(noteKitchen(s.ctx, earlyKitchen(s.ctx)), false)
  assert.equal(keep({ hunger: 15, health: 10.9 }), false)
})

test('a kitchen the Bot could not get into three times is left for five minutes', () => {
  const s = scene()
  s.ctx.shared.earlyKitchenMiss = { count: MISSES, at: s.now() }
  assert.equal(noteKitchen(s.ctx, earlyKitchen(s.ctx)), false)
  s.pass(REST_MS + 1)
  assert.equal(noteKitchen(s.ctx, earlyKitchen(s.ctx)), true)
})
